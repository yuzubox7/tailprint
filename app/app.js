/* Tailprint — reads a Solana wallet, prices it with CoinGecko, writes a statement.
   No framework, no build step: one module, one fetch layer, one renderer. */

const DEMO_WALLET = "CPZmKkAhD2wv1Z21EUZvdH8ZeSD13geAnSfyVBwcW8XK"; // Jupiter DAO treasury (public multisig)
const DEMO_LABEL = "Jupiter DAO treasury";
const SOL_MINT = "So11111111111111111111111111111111111111112";
const TOKEN_PROGRAMS = ["TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA", "TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb"];
const SOLANA_RPCS = ["https://solana-rpc.publicnode.com", "https://api.mainnet-beta.solana.com"];
const STABLES = new Set(["USDC", "USDT", "JUPUSD", "PYUSD", "USDS", "DAI", "FDUSD", "USDG", "USDE", "EURC"]);
const TOP_N_ROWS = 12;

const $ = (id) => document.getElementById(id);
const state = { address: null, map: null, report: null, showAll: false, loading: false };

/* ---------- formatting ---------------------------------------------------------- */

const usd = (n, opts = {}) => {
  if (n == null || !isFinite(n)) return "—";
  const abs = Math.abs(n);
  const digits = opts.digits != null ? opts.digits : abs >= 1000 ? 0 : abs >= 1 ? 2 : abs >= 0.01 ? 4 : 6;
  return n.toLocaleString("en-US", { style: "currency", currency: "USD", minimumFractionDigits: digits, maximumFractionDigits: digits });
};
const usdCompact = (n) => {
  if (n == null || !isFinite(n)) return "—";
  const abs = Math.abs(n);
  if (abs >= 1e9) return `$${(n / 1e9).toFixed(2)}B`;
  if (abs >= 1e6) return `$${(n / 1e6).toFixed(2)}M`;
  if (abs >= 1e4) return `$${(n / 1e3).toFixed(1)}K`;
  return usd(n, { digits: abs >= 1 ? 2 : 4 });
};
const pct = (n, digits = 2) => (n == null || !isFinite(n) ? "—" : `${n >= 0 ? "+" : ""}${n.toFixed(digits)}%`);
const amount = (n) => {
  if (n == null || !isFinite(n)) return "—";
  if (n >= 1e9) return n.toLocaleString("en-US", { maximumFractionDigits: 0 });
  if (n >= 1e3) return n.toLocaleString("en-US", { maximumFractionDigits: 2 });
  if (n >= 1) return n.toLocaleString("en-US", { maximumFractionDigits: 4 });
  return n.toLocaleString("en-US", { maximumFractionDigits: 6 });
};
const short = (a) => (a ? `${a.slice(0, 4)}…${a.slice(-4)}` : "");
const time = (iso) => {
  const d = iso ? new Date(iso) : new Date();
  return d.toLocaleString(undefined, { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" });
};
const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const sum = (arr) => arr.reduce((a, b) => a + b, 0);
const isBase58 = (s) => /^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(s || "");

/* ---------- fetch layer --------------------------------------------------------- */

async function jsonFetch(url) {
  const res = await fetch(url, { headers: { accept: "application/json" } });
  let body = null;
  try { body = await res.json(); } catch { /* non-JSON */ }
  if (!res.ok) {
    const err = new Error((body && (body.message || body.error)) || `Request failed (${res.status})`);
    err.status = res.status;
    err.body = body;
    throw err;
  }
  return body;
}

async function loadMap() {
  if (state.map) return state.map;
  const map = await jsonFetch("/data/solana-token-map.json");
  state.map = map;
  return map;
}

function getProvider() {
  if (window.phantom?.solana?.isPhantom) return window.phantom.solana;  if (window.solflare?.isSolflare) return window.solflare;
  if (window.solana?.isPhantom) return window.solana;
  if (window.solana?.connect) return window.solana;
  return null;
}

/* Balances are read straight from a public Solana RPC in the visitor's browser: no
   account, no key, and wallet data never passes through our server. If every public
   endpoint refuses this browser, the Worker's /api/wallet is the fallback. */
async function rpcFetch(method, params) {
  const body = JSON.stringify({ jsonrpc: "2.0", id: 1, method, params });
  let lastErr = null;
  for (let attempt = 0; attempt < 2; attempt++) {
    for (const url of SOLANA_RPCS) {
      try {
        const res = await fetch(url, { method: "POST", headers: { "content-type": "application/json" }, body });
        if (!res.ok) { lastErr = new Error(`RPC ${res.status}`); continue; }
        const data = await res.json();
        if (data.error) { lastErr = new Error(data.error.message || "RPC error"); continue; }
        return data.result;
      } catch (e) { lastErr = e; }
    }
    if (attempt === 0) await new Promise((r) => setTimeout(r, 500));
  }
  throw lastErr || new Error("No Solana RPC answered");
}

async function readWalletClient(address) {
  const bal = await rpcFetch("getBalance", [address]);
  const tokens = [];
  for (const programId of TOKEN_PROGRAMS) {
    const res = await rpcFetch("getTokenAccountsByOwner", [address, { programId }, { encoding: "jsonParsed" }]);
    for (const acc of res?.value || []) {
      const info = acc?.account?.data?.parsed?.info;
      const amt = info?.tokenAmount?.uiAmount;
      if (info?.mint && amt > 0) tokens.push({ mint: info.mint, amount: amt });
    }
  }
  return {
    address,
    sol: (bal?.value || 0) / 1e9,
    slot: bal?.context?.slot ?? null,
    tokens,
    fetchedAt: new Date().toISOString(),
    source: "rpc-direct"
  };
}

async function readWalletAny(address) {
  let lastErr = null;
  const trail = [];
  try {
    const w = await readWalletClient(address);
    w.trail = "direct";
    return w;
  } catch (err) {
    lastErr = err;
    trail.push(`direct:${err && err.message}`);
    console.warn("direct RPC failed, trying the Worker", err);
  }
  try {
    const w = await jsonFetch(`/api/wallet?address=${encodeURIComponent(address)}`);
    w.trail = "worker";
    return w;
  } catch (err) {
    lastErr = err;
    trail.push(`worker:${err && err.message}`);
    console.warn("Worker RPC failed, trying the bundled snapshot", err);
  }
  try {
    const snap = await jsonFetch("/data/demo-wallet.json");
    trail.push(`snapshot:${snap && snap.address ? "ok" : "empty"}`);
    if (snap && snap.address === address) {
      return { ...snap, fetchedAt: snap.generatedAt, snapshot: true, source: "snapshot", trail: "snapshot" };
    }
    trail.push("snapshot:mismatch");
  } catch (err) {
    trail.push(`snapshot:${err && err.message}`);
  }
  const e = lastErr || new Error("No Solana data source answered");
  e.trail = trail.join(" | ");
  throw e;
}

/* ---------- report model -------------------------------------------------------- */

function mergeHoldings(wallet) {
  const byMint = new Map();
  const add = (mint, amt) => {
    if (!mint || !amt || amt <= 0) return;
    byMint.set(mint, (byMint.get(mint) || 0) + amt);
  };
  add(SOL_MINT, wallet.sol || 0);
  for (const t of wallet.tokens || []) add(t.mint, t.amount);
  return byMint;
}

function buildReport(address, wallet, prices, map) {
  const holdings = [];
  for (const [mint, amt] of mergeHoldings(wallet)) {
    const meta = map[mint];
    const cgId = mint === SOL_MINT ? "solana" : meta ? meta[0] : null;
    const market = cgId ? prices.markets[cgId] : null;
    holdings.push({
      mint,
      amount: amt,
      cgId,
      symbol: mint === SOL_MINT ? "SOL" : meta ? meta[1] : `${mint.slice(0, 4)}…`,
      name: mint === SOL_MINT ? "Solana" : meta ? meta[2] : "Unlisted token",
      listed: Boolean(meta) || mint === SOL_MINT,
      price: market?.price ?? null,
      change24h: market?.change24h ?? null,
      change7d: market?.change7d ?? null,
      change30d: market?.change30d ?? null,
      rank: market?.rank ?? null,
      volume: market?.volume ?? null,
      spark: market?.spark ?? null
    });
    holdings[holdings.length - 1].value = holdings[holdings.length - 1].price != null
      ? holdings[holdings.length - 1].price * amt : null;
  }

  holdings.sort((a, b) => (b.value || 0) - (a.value || 0) || b.amount - a.amount);

  const priced = holdings.filter((h) => h.value != null);
  const total = sum(priced.map((h) => h.value));
  const unpriced = holdings.filter((h) => h.value == null);
  const positions = holdings.filter((h) => (h.value || 0) >= 0.01).length;

  for (const h of holdings) h.share = h.value != null && total > 0 ? h.value / total : 0;

  // Seven-day portfolio curve: today's amounts held constant, CoinGecko hourly sparklines.
  const series = buildSeries(holdings);
  const delta7 = series.length > 1 ? series[series.length - 1] - series[0] : null;
  const pct7 = series.length > 1 && series[0] > 0 ? (delta7 / series[0]) * 100 : null;
  const dayAgo = series.length > 25 ? series[series.length - 25] : null;
  const delta24 = dayAgo != null ? series[series.length - 1] - dayAgo : null;
  const pct24 = dayAgo ? (delta24 / dayAgo) * 100 : null;

  // Contribution of each position to the 7-day move, in dollars.
  const movers = priced.map((h) => {
    let c = null;
    if (h.spark && h.spark.length > 1) c = (h.spark[h.spark.length - 1] - h.spark[0]) * h.amount;
    else if (h.change7d != null && h.price != null) {
      const old = h.price / (1 + h.change7d / 100);
      c = (h.price - old) * h.amount;
    }
    return { symbol: h.symbol, name: h.name, contribution: c, share: h.share };
  }).filter((m) => m.contribution != null && Math.abs(m.contribution) >= 0.01)
    .sort((a, b) => Math.abs(b.contribution) - Math.abs(a.contribution));

  const band = (h) => {
    if (h.value == null) return "none";
    if (h.rank == null) return "unranked";
    if (h.rank <= 100) return "top100";
    if (h.rank <= 1000) return "mid";
    return "tail";
  };
  const bands = { top100: { value: 0, n: 0 }, mid: { value: 0, n: 0 }, tail: { value: 0, n: 0 }, unranked: { value: 0, n: 0 }, none: { value: 0, n: 0 } };
  for (const h of holdings) {
    const b = band(h);
    bands[b].n += 1;
    if (h.value != null) bands[b].value += h.value;
  }
  const tailShare = total > 0 ? (bands.tail.value + bands.unranked.value) / total : 0;

  const stableValue = sum(priced.filter((h) => STABLES.has(h.symbol)).map((h) => h.value));
  const stableShare = total > 0 ? stableValue / total : 0;
  const top1 = priced.length ? priced[0].share : 0;
  const top5 = sum(priced.slice(0, 5).map((h) => h.share));
  const hhi = sum(priced.map((h) => h.share * h.share));
  const dust = priced.filter((h) => h.value < 1);
  const dustValue = sum(dust.map((h) => h.value));
  const illiquid = priced.filter((h) => h.volume != null && h.volume < 100_000);
  const illiquidValue = sum(illiquid.map((h) => h.value));
  const bigMovers = movers.filter((m) => Math.abs(m.contribution) > 0 && Math.abs(m.contribution) > total * 0.001);

  const report = {
    address,
    wallet,
    ownerLabel: address === DEMO_WALLET ? DEMO_LABEL : null,
    prices,
    holdings,
    priced,
    total,
    positions,
    unpriced,
    series,
    delta7,
    pct7,
    delta24,
    pct24,
    movers,
    bands,
    tailShare,
    stableValue,
    stableShare,
    top1,
    top5,
    hhi,
    dust,
    dustValue,
    illiquid,
    illiquidValue,
    bigMovers,
    fetchedAt: prices.fetchedAt,
    stale: Boolean(wallet.stale || prices.stale),
    dataAge: prices.ageSeconds
  };
  report.risks = buildRisks(report);
  report.digest = buildDigest(report);
  return report;
}

function buildSeries(holdings) {
  const withSpark = holdings.filter((h) => h.spark && h.spark.length > 1 && h.value != null);
  if (!withSpark.length || sum(holdings.map((h) => h.value || 0)) <= 0) return [];
  const len = Math.min(...withSpark.map((h) => h.spark.length));
  const constant = sum(holdings.filter((h) => (!h.spark || h.spark.length <= 1) && h.value != null).map((h) => h.value));
  const series = [];
  for (let i = 0; i < len; i++) {
    let v = constant;
    for (const h of withSpark) {
      const p = h.spark[h.spark.length - len + i];
      if (p != null) v += p * h.amount;
    }
    series.push(v);
  }
  return series;
}

/* ---------- words --------------------------------------------------------------- */

function buildRisks(r) {
  const out = [];
  const p = (v) => `${(v * 100).toFixed(1)}%`;

  if (r.total === 0) return ["<b>Nothing priced yet.</b> This wallet holds no tokens with a CoinGecko market, so there is no statement to write."];

  if (r.top1 >= 0.7) {
    out.push({ hot: true, text: `<b>One position is the portfolio.</b> ${esc(r.priced[0].symbol)} is ${p(r.top1)} of the value (${usdCompact(r.priced[0].value)}). A 20% move in it moves the whole wallet by about ${usdCompact(r.total * 0.2 * r.priced[0].share)}.` });
  } else if (r.top1 >= 0.4) {
    out.push({ hot: false, text: `<b>${esc(r.priced[0].symbol)} dominates.</b> It is ${p(r.top1)} of the value; the next four positions together are ${p(r.top5 - r.top1)}.` });
  }
  if (r.top5 >= 0.9 && r.priced.length > 6 && r.top5 < 0.999) {
    out.push({ hot: false, text: `<b>Five positions carry ${p(r.top5)}.</b> The other ${r.priced.length - 5} priced positions combine for ${(Math.max(0, 1 - r.top5) * 100).toFixed(1)}%.` });
  }
  if (r.bands.tail.n + r.bands.unranked.n > 0) {
    const n = r.bands.tail.n + r.bands.unranked.n;
    const v = r.bands.tail.value + r.bands.unranked.value;
    out.push({
      hot: false,
      text: `<b>${n} long-tail position${n === 1 ? "" : "s"} hold ${usdCompact(v)}</b> — ${p(r.total > 0 ? v / r.total : 0)} of the wallet. ${r.bands.unranked.n ? `${r.bands.unranked.n} of them are outside CoinGecko's ranked market entirely, so they are listed but not priced here.` : "All of them are priced, but past rank 1,000."}`
    });
  }
  if (r.unpriced.length) {
    out.push({ hot: false, text: `<b>${r.unpriced.length} token${r.unpriced.length === 1 ? "" : "s"} could not be priced.</b> They are included in the position count and excluded from the total, so the statement is a floor, not a ceiling.` });
  }
  if (r.stableShare >= 0.05) {
    out.push({ hot: false, text: `<b>${p(r.stableShare)} sits in stablecoins</b> (${usdCompact(r.stableValue)}). That is the part of the wallet a market-wide drop should not touch.` });
  } else if (r.stableShare < 0.02 && r.total > 100) {
    out.push({ hot: false, text: `<b>Almost nothing is in stablecoins</b> (${p(r.stableShare)}). Every dollar here moves with the market.` });
  }
  if (r.illiquid.length && r.illiquidValue > Math.max(100, r.total * 0.001)) {
    out.push({ hot: r.illiquidValue / r.total > 0.05, text: `<b>${usdCompact(r.illiquidValue)} is in thin markets.</b> ${r.illiquid.length} position${r.illiquid.length === 1 ? "" : "s"} trade under $100K a day, so the quoted price is not a price you could exit at.` });
  }
  if (r.dust.length >= 3) {
    out.push({ hot: false, text: `<b>${r.dust.length} positions are dust</b> — under $1 each, ${usdCompact(r.dustValue)} together. Mostly airdrops and leftovers; they cost more in attention than they add in value.` });
  }
  if (r.hhi > 0.5 && r.priced.length > 3) {
    out.push({ hot: false, text: `<b>The wallet is concentrated</b> (Herfindahl index ${r.hhi.toFixed(2)}). Diversification here is nominal: one or two assets decide the result.` });
  }
  if (r.delta7 != null && Math.abs(r.pct7) >= 15) {
    out.push({ hot: false, text: `<b>A ${Math.abs(r.pct7).toFixed(0)}% week.</b> The value moved ${usdCompact(Math.abs(r.delta7))} in seven days, which is large enough that position sizes have changed on their own.` });
  }
  if (!out.length) out.push({ hot: false, text: "<b>Nothing stands out.</b> No single position dominates, the long tail is small, and the priced assets are liquid." });
  return out.slice(0, 6);
}

function buildDigest(r) {
  if (!r.total) {
    return `This wallet holds ${r.holdings.length} token${r.holdings.length === 1 ? "" : "s"}, but none of them have a market CoinGecko can price, so there is no dollar figure to report this week.`;
  }
  const n = r.priced.length;
  const parts = [];
  const money = (v) => usdCompact(v);
  parts.push(`Your wallet is worth ${usd(r.total, { digits: 0 })} across ${n} priced position${n === 1 ? "" : "s"}${r.unpriced.length ? ` and ${r.unpriced.length} unpriced one${r.unpriced.length === 1 ? "" : "s"}` : ""}.`);
  if (r.delta7 != null) {
    const dir = r.delta7 >= 0 ? "up" : "down";
    parts.push(`Over the past 7 days it is ${dir} ${money(Math.abs(r.delta7))}, or ${pct(r.pct7, 1)}.`);
  }
  if (r.movers.length) {
    const up = r.movers.filter((m) => m.contribution > 0).slice(0, 2);
    const down = r.movers.filter((m) => m.contribution < 0).slice(0, 2);
    const bits = [];
    if (up.length) bits.push(`${up.map((m) => `${m.symbol} (+${money(m.contribution)})`).join(" and ")} did the most to lift it`);
    if (down.length) bits.push(`${down.map((m) => `${m.symbol} (−${money(Math.abs(m.contribution))})`).join(" and ")} pulled the other way`);
    if (bits.length) parts.push(`${bits.join(", while ")}.`);
  }
  const tailPct = (r.tailShare * 100).toFixed(1);
  const tailN = r.bands.tail.n + r.bands.unranked.n;
  parts.push(`${tailPct}% of the value — ${money(r.bands.tail.value + r.bands.unranked.value)} across ${tailN} position${tailN === 1 ? "" : "s"} — sits in the long tail, past market-cap rank 1,000 or off CoinGecko's ranked market entirely.`);
  if (r.priced[0]) parts.push(`${r.priced[0].symbol} alone is ${(r.priced[0].share * 100).toFixed(1)}% of the wallet.`);
  if (r.stableShare >= 0.03) parts.push(`Stablecoins are ${(r.stableShare * 100).toFixed(1)}% of it, so a 20% market drop would cost about ${money(r.total * 0.2 * (1 - r.stableShare))}.`);
  else parts.push(`There is almost no stablecoin buffer, so a 20% market drop would cost about ${money(r.total * 0.2)}.`);
  if (r.illiquid.length && r.illiquidValue > Math.max(100, r.total * 0.001)) parts.push(`${r.illiquid.length} position${r.illiquid.length === 1 ? "" : "s"} worth ${money(r.illiquidValue)} trade under $100K a day.`);
  return parts.join(" ");
}

/* ---------- render -------------------------------------------------------------- */

function render(report) {
  state.report = report;
  $("landing").hidden = true;
  $("report").hidden = false;

  $("st-title").textContent = report.ownerLabel || report.wallet.label || `Wallet ${short(report.address)}`;
  $("st-addr").textContent = report.address;
  const start = report.series.length ? new Date(Date.now() - 7 * 864e5) : null;
  $("st-period").textContent = `${start ? start.toLocaleDateString(undefined, { month: "short", day: "numeric" }) : "—"} — ${new Date().toLocaleDateString(undefined, { month: "short", day: "numeric", year: "numeric" })}`;
  $("st-updated").textContent = `${time(report.fetchedAt)}${report.stale ? " · cached" : ""}`;
  if (report.wallet.snapshot) {
    $("st-period").textContent = `snapshot of ${time(report.wallet.generatedAt)}`;
  }

  $("st-total").textContent = usd(report.total, { digits: 0 });
  const d7 = $("st-delta7");
  d7.textContent = report.delta7 == null ? "—" : `${report.delta7 >= 0 ? "+" : "−"}${usdCompact(Math.abs(report.delta7))} (${pct(report.pct7, 1)})`;
  d7.className = `delta ${report.delta7 == null ? "" : report.delta7 >= 0 ? "up" : "down"}`;
  const d24 = $("st-delta24");
  d24.textContent = report.delta24 == null ? "—" : `${report.delta24 >= 0 ? "+" : "−"}${usdCompact(Math.abs(report.delta24))} (${pct(report.pct24, 1)})`;
  d24.className = report.delta24 == null ? "" : report.delta24 >= 0 ? "up-t" : "down-t";
  $("st-positions").innerHTML = `${report.positions}<small>${report.holdings.length - report.positions} dust / unpriced</small>`;
  $("st-longtail").innerHTML = `${(report.tailShare * 100).toFixed(1)}%<small>${report.bands.tail.n + report.bands.unranked.n} positions past rank 1,000</small>`;
  $("st-topshare").innerHTML = `${(report.top1 * 100).toFixed(1)}%<small>${report.priced[0] ? esc(report.priced[0].symbol) : "—"}</small>`;
  $("st-unpriced").innerHTML = `${report.unpriced.length}<small>no CoinGecko market</small>`;

  drawSpark(report.series);
  renderMovers(report);
  renderTail(report);
  renderPositions(report);
  renderRisks(report);
  $("digest-text").textContent = report.digest;
  $("method-note").textContent =
    `Prices: CoinGecko /coins/markets (USD, spot, 24h/7d/30d change, 7-day hourly sparkline), fetched ${time(report.fetchedAt)}. ` +
    (report.wallet.snapshot
      ? `Balances: bundled snapshot from ${time(report.wallet.generatedAt)} (slot ${report.wallet.slot ?? "—"}) — the public Solana RPC endpoints refuse token-account queries from this network, so the demo wallet falls back to the snapshot while prices stay live. `
      : `Balances: public Solana RPC, live, slot ${report.wallet.slot ?? "—"}. `) +
    `The 7-day curve holds today's token amounts constant, so it measures price effect only. ` +
    `${report.unpriced.length ? `${report.unpriced.length} token${report.unpriced.length === 1 ? " was" : "s were"} left out of the total for lack of a market price. ` : ""}` +
    `Not financial advice.`;

  window.scrollTo({ top: 0, behavior: "instant" in window ? "auto" : "auto" });
}

function drawSpark(series) {
  const svg = $("spark");
  svg.innerHTML = "";
  if (!series.length) { $("spark-start").textContent = ""; $("spark-end").textContent = ""; return; }
  const W = 520, H = 140, pad = 6;
  const min = Math.min(...series), max = Math.max(...series);
  const span = max - min || max || 1;
  const x = (i) => (i / (series.length - 1)) * W;
  const y = (v) => H - pad - ((v - min) / span) * (H - pad * 2);
  const pts = series.map((v, i) => `${x(i).toFixed(1)},${y(v).toFixed(1)}`);
  const path = `M${pts.join(" L")}`;
  const area = `${path} L${W},${H} L0,${H} Z`;
  const up = series[series.length - 1] >= series[0];
  const color = up ? "var(--up)" : "var(--down)";

  svg.innerHTML = `
    <defs>
      <linearGradient id="sparkfill" x1="0" x2="0" y1="0" y2="1">
        <stop offset="0%" stop-color="${up ? "#1c6b45" : "#a83c26"}" stop-opacity=".16"/>
        <stop offset="100%" stop-color="${up ? "#1c6b45" : "#a83c26"}" stop-opacity="0"/>
      </linearGradient>
    </defs>
    <line x1="0" y1="${H - pad}" x2="${W}" y2="${H - pad}" stroke="var(--rule)" stroke-width="1"/>
    <path d="${area}" fill="url(#sparkfill)"/>
    <path d="${path}" fill="none" stroke="${color}" stroke-width="2.2" stroke-linejoin="round" stroke-linecap="round"/>
    <circle cx="${x(series.length - 1)}" cy="${y(series[series.length - 1])}" r="4" fill="${color}"/>`;

  $("spark-start").textContent = usdCompact(series[0]);
  $("spark-end").textContent = usdCompact(series[series.length - 1]);
}

function renderMovers(r) {
  const box = $("movers-list");
  box.innerHTML = "";
  if (!r.movers.length) {
    box.innerHTML = `<p class="mover-empty">No position moved more than a cent this week.</p>`;
    return;
  }
  const max = Math.max(...r.movers.map((m) => Math.abs(m.contribution)));
  for (const m of r.movers.slice(0, 7)) {
    const w = max > 0 ? (Math.abs(m.contribution) / max) * 50 : 0;
    const up = m.contribution >= 0;
    const row = document.createElement("div");
    row.className = "mover";
    row.innerHTML = `
      <span class="mover-name" title="${esc(m.name)}">${esc(m.symbol)}</span>
      <span class="mover-track"><span class="mover-fill ${up ? "up" : "down"}" style="${up ? "left:50%" : `right:50%`};width:${w}%"></span></span>
      <span class="mover-val ${up ? "up" : "down"}">${up ? "+" : "−"}${usdCompact(Math.abs(m.contribution))}</span>`;
    box.appendChild(row);
  }
}

function renderTail(r) {
  const segs = [
    { key: "top100", label: "Top 100", color: "var(--tail-1)", note: "market-cap rank 1–100" },
    { key: "mid", label: "Rank 101–1,000", color: "var(--tail-2)", note: "the middle of the market" },
    { key: "tail", label: "Rank 1,000+", color: "var(--tail-3)", note: "the long tail" },
    { key: "unranked", label: "Unranked", color: "var(--tail-4)", note: "listed on CoinGecko, no market-cap rank" }
  ];
  const bar = $("tail-bar");
  bar.innerHTML = "";
  const total = r.total || 1;
  for (const s of segs) {
    const share = r.bands[s.key].value / total;
    const el = document.createElement("span");
    el.className = "tail-seg";
    el.style.width = `${(share * 100).toFixed(3)}%`;
    el.style.background = s.color;
    el.title = `${s.label}: ${usdCompact(r.bands[s.key].value)} (${(share * 100).toFixed(2)}%)`;
    bar.appendChild(el);
  }
  $("tail-legend").innerHTML = segs.map((s) => {
    const b = r.bands[s.key];
    return `<span class="tail-item"><span class="swatch" style="background:${s.color}"></span><b>${s.label}</b> <span>${usdCompact(b.value)} · ${(b.value / total * 100).toFixed(1)}% · ${b.n} pos.</span></span>`;
  }).join("");

  const tailN = r.bands.tail.n + r.bands.unranked.n;
  const tailV = r.bands.tail.value + r.bands.unranked.value;
  $("tail-note").innerHTML = tailN
    ? `The long tail is <b>${tailN} position${tailN === 1 ? "" : "s"}</b> worth <b>${usdCompact(tailV)}</b> (${(tailV / total * 100).toFixed(2)}% of the wallet). ${r.unpriced.length ? `${r.unpriced.length} of these have no CoinGecko market at all and cannot be valued.` : "Every one of them is priced, but ranked past 1,000."}`
    : `There is no long tail in this wallet: every priced position is inside the top 1,000 by market cap.`;
}

function renderPositions(r) {
  const body = $("pos-body");
  body.innerHTML = "";
  const rows = state.showAll ? r.holdings : r.holdings.slice(0, TOP_N_ROWS);
  for (const h of rows) {
    const tr = document.createElement("tr");
    const rank = h.rank != null
      ? `<span class="rank ${h.rank > 1000 ? "tail" : ""}">#${h.rank}</span>`
      : h.value == null ? `<span class="rank none">—</span>` : `<span class="rank none">n/r</span>`;
    tr.innerHTML = `
      <td><span class="asset">${rank}<span><span class="asset-sym">${esc(h.symbol)}</span><br><span class="asset-name">${esc(h.name)}</span></span></span></td>
      <td class="num">${amount(h.amount)}</td>
      <td class="num" title="CoinGecko /coins/markets">${h.price != null ? usd(h.price, { digits: h.price >= 1 ? 2 : h.price >= 0.01 ? 4 : 8 }) : `<span class="muted">no market</span>`}</td>
      <td class="num ${h.change7d == null ? "" : h.change7d >= 0 ? "up-t" : "down-t"}">${h.change7d != null ? pct(h.change7d, 1) : "—"}</td>
      <td class="num">${h.value != null ? usd(h.value, { digits: h.value >= 1000 ? 0 : 2 }) : `<span class="muted">—</span>`}</td>
      <td class="num">${h.value != null ? (h.share * 100).toFixed(h.share < 0.001 ? 3 : 1) + "%" : "—"}</td>`;
    body.appendChild(tr);
  }
  const more = $("btn-more");
  more.hidden = r.holdings.length <= TOP_N_ROWS;
  more.textContent = state.showAll ? "Show fewer" : `Show all ${r.holdings.length} positions`;
}

function renderRisks(r) {
  $("risk-list").innerHTML = r.risks.map((x) => {
    const o = typeof x === "string" ? { hot: false, text: x } : x;
    return `<li class="${o.hot ? "hot" : ""}"><span>${o.text}</span></li>`;
  }).join("");
}

/* ---------- status + loading ---------------------------------------------------- */

function setStatus(text, kind = "info", retry = false) {
  const card = $("status");
  if (!text) { card.hidden = true; return; }
  card.hidden = false;
  card.dataset.kind = kind;
  $("status-text").innerHTML = text;
  $("btn-retry").hidden = !retry;
}
function clearStatus() { $("status").hidden = true; }

function toast(msg) {
  const t = $("toast");
  t.textContent = msg;
  t.classList.add("show");
  clearTimeout(toast._t);
  toast._t = setTimeout(() => t.classList.remove("show"), 2200);
}

async function copy(text, label) {
  try {
    await navigator.clipboard.writeText(text);
    toast(`${label} copied`);
  } catch {
    toast("Copy failed — select the text instead");
  }
}

/* ---------- main flow ----------------------------------------------------------- */

async function readWallet(address) {
  address = (address || "").trim();
  if (!isBase58(address)) {
    setStatus("That does not look like a Solana address. Paste the whole public key (32–44 base58 characters).", "warn");
    return;
  }
  if (state.loading) return;
  state.loading = true;
  state.address = address;
  state.showAll = false;
  const btn = $("btn-connect");
  btn.disabled = true;
  history.replaceState(null, "", `/?w=${encodeURIComponent(address)}`);
  setStatus(`<b>Reading ${short(address)} on Solana…</b> balances come from a public RPC endpoint.`);

  try {
    const [wallet, map] = await Promise.all([
      readWalletAny(address),
      loadMap()
    ]);
    const ids = new Set();
    for (const [mint] of mergeHoldings(wallet)) {
      if (mint === SOL_MINT) ids.add("solana");
      else if (map[mint]) ids.add(map[mint][0]);
    }
    if (wallet.sol > 0) ids.add("solana");
    setStatus(`<b>Pricing ${ids.size} assets with CoinGecko…</b> spot prices, 7-day change and a 7-day sparkline.`);
    const prices = await jsonFetch(`/api/prices?ids=${encodeURIComponent([...ids].join(","))}&sparkline=1`);
    const report = buildReport(address, wallet, prices, map);
    clearStatus();
    render(report);
    if (prices.stale) setStatus(`CoinGecko is rate limiting the public endpoint, so these prices are from cache (${time(prices.fetchedAt)}). Add a Demo API key in the Worker for live data.`, "warn");
  } catch (err) {
    const body = err.body || {};
    if (err.status === 429 || body.error === "rate_limited") {
      setStatus(`<b>CoinGecko is rate limiting this endpoint right now.</b> Public access allows a handful of calls per minute; wait a few seconds and try again, or run the app with a Demo API key (<span class="mono">COINGECKO_API_KEY</span>) as described in the README.`, "warn", true);
    } else if (err.status === 502 || err.status === 504) {
      setStatus(`<b>The Solana RPC endpoint did not answer.</b> ${esc(err.message)} Try again in a moment.`, "warn", true);
    } else {
      setStatus(`<b>Could not read that wallet.</b> ${esc(err.message)}${err.trail ? ` <span class="mono" style="font-size:11px;opacity:.7">[${esc(err.trail)}]</span>` : ""}`, "warn", true);
    }
    console.error(err);
  } finally {
    state.loading = false;
    btn.disabled = false;
  }
}

async function connect() {
  const provider = getProvider();
  if (!provider) {
    setStatus(`<b>No Solana wallet found in this browser.</b> Install Phantom or Solflare, or paste an address in the box on the home screen.`, "warn");
    $("landing").hidden = false;
    return;
  }
  try {
    setStatus("<b>Waiting for your wallet…</b> approve the connection request.");
    const res = await provider.connect();
    const address = (res?.publicKey || provider.publicKey)?.toString();
    if (!address) throw new Error("The wallet did not return a public key.");
    setStatus("");
    await readWallet(address);
  } catch (err) {
    setStatus(`<b>The wallet did not connect.</b> ${esc(err.message || "Request rejected.")} You can paste the address instead.`, "warn");
  }
}

/* ---------- share card ---------------------------------------------------------- */

function downloadCard() {
  const r = state.report;
  if (!r) return;
  const W = 1080, H = 1350;
  const c = document.createElement("canvas");
  c.width = W; c.height = H;
  const g = c.getContext("2d");
  const paper = "#f7f3e8", ink = "#15150f", ink2 = "#4c4b3e", ink3 = "#777664", rule = "#d8d0bd";
  const up = "#1c6b45", down = "#a83c26";

  g.fillStyle = paper; g.fillRect(0, 0, W, H);
  g.fillStyle = "#1e4b3f"; g.fillRect(0, 0, W, 10);

  g.fillStyle = ink3; g.font = "600 22px ui-monospace, Menlo, monospace";
  g.fillText("TAILPRINT", 72, 92);
  g.textAlign = "right";
  g.fillText("7-DAY STATEMENT", W - 72, 92);
  g.textAlign = "left";

  g.fillStyle = ink; g.font = "400 30px Georgia, serif";
  g.fillText(r.wallet.ownerLabel || `Wallet ${short(r.address)}`, 72, 150);
  g.fillStyle = ink3; g.font = "20px ui-monospace, Menlo, monospace";
  g.fillText(time(r.fetchedAt), 72, 184);

  g.fillStyle = ink3; g.font = "600 20px ui-monospace, Menlo, monospace";
  g.fillText("NET WORTH, PRICED IN USD", 72, 268);
  g.fillStyle = ink; g.font = "400 104px Georgia, serif";
  g.fillText(usd(r.total, { digits: 0 }), 66, 372);

  const positive = (r.delta7 ?? 0) >= 0;
  g.fillStyle = positive ? up : down;
  g.font = "600 34px ui-monospace, Menlo, monospace";
  g.fillText(`${r.delta7 >= 0 ? "+" : "−"}${usdCompact(Math.abs(r.delta7 || 0))}  (${pct(r.pct7, 1)})`, 72, 428);
  g.fillStyle = ink3; g.font = "22px ui-monospace, Menlo, monospace";
  g.fillText("LAST 7 DAYS", 72, 462);

  // sparkline
  if (r.series.length > 2) {
    const x0 = 72, x1 = W - 72, y0 = 520, y1 = 700;
    const min = Math.min(...r.series), max = Math.max(...r.series), span = max - min || 1;
    g.beginPath();
    r.series.forEach((v, i) => {
      const x = x0 + (i / (r.series.length - 1)) * (x1 - x0);
      const y = y1 - ((v - min) / span) * (y1 - y0);
      i ? g.lineTo(x, y) : g.moveTo(x, y);
    });
    g.strokeStyle = positive ? up : down; g.lineWidth = 4; g.stroke();
    g.lineTo(x1, y1 + 40); g.lineTo(x0, y1 + 40); g.closePath();
    g.fillStyle = positive ? "rgba(28,107,69,.10)" : "rgba(168,60,38,.10)"; g.fill();
  }

  g.strokeStyle = rule; g.lineWidth = 2;
  g.beginPath(); g.moveTo(72, 790); g.lineTo(W - 72, 790); g.stroke();

  g.fillStyle = ink3; g.font = "600 20px ui-monospace, Menlo, monospace";
  g.fillText("WHAT MOVED IT", 72, 838);
  let y = 890;
  for (const m of r.movers.slice(0, 4)) {
    const pos = m.contribution >= 0;
    g.fillStyle = ink; g.font = "600 30px ui-monospace, Menlo, monospace";
    g.fillText(m.symbol, 72, y);
    g.textAlign = "right";
    g.fillStyle = pos ? up : down; g.font = "600 30px ui-monospace, Menlo, monospace";
    g.fillText(`${pos ? "+" : "−"}${usdCompact(Math.abs(m.contribution))}`, W - 72, y);
    g.textAlign = "left";
    y += 52;
  }

  g.fillStyle = ink3; g.font = "600 20px ui-monospace, Menlo, monospace";
  g.fillText("THE LONG TAIL", 72, 1140);
  g.fillStyle = ink; g.font = "400 66px Georgia, serif";
  g.fillText(`${(r.tailShare * 100).toFixed(1)}%`, 72, 1214);
  g.fillStyle = ink2; g.font = "24px ui-monospace, Menlo, monospace";
  g.fillText(`${r.bands.tail.n + r.bands.unranked.n} positions past rank 1,000`, 250, 1200);
  g.fillStyle = ink3;
  g.fillText(`${r.priced[0] ? r.priced[0].symbol + " is " + (r.priced[0].share * 100).toFixed(1) + "% of the wallet" : ""}`, 250, 1236);

  g.fillStyle = ink3; g.font = "20px ui-monospace, Menlo, monospace";
  g.fillText("Market data by CoinGecko  ·  Balances via public Solana RPC  ·  Not financial advice", 72, 1300);

  const a = document.createElement("a");
  a.download = `tailprint-${short(r.address).replace("…", "-")}.png`;
  a.href = c.toDataURL("image/png");
  a.click();
  toast("Card downloaded");
}

/* ---------- wiring -------------------------------------------------------------- */

function boot() {
  $("addr-form").addEventListener("submit", (e) => {
    e.preventDefault();
    readWallet($("addr-input").value);
  });
  $("btn-connect").addEventListener("click", connect);
  const demo = () => { $("landing").hidden = true; readWallet(DEMO_WALLET); };
  $("btn-demo").addEventListener("click", demo);
  $("btn-demo-2").addEventListener("click", demo);
  $("btn-retry").addEventListener("click", () => state.address && readWallet(state.address));
  $("btn-refresh").addEventListener("click", () => state.address && readWallet(state.address));
  $("btn-copy-addr").addEventListener("click", () => state.address && copy(state.address, "Address"));
  $("btn-copy-digest").addEventListener("click", () => state.report && copy(state.report.digest, "Digest"));
  $("btn-card").addEventListener("click", downloadCard);
  $("btn-more").addEventListener("click", () => {
    state.showAll = !state.showAll;
    renderPositions(state.report);
    if (!state.showAll) $("positions").scrollIntoView({ behavior: "smooth", block: "start" });
  });

  const params = new URLSearchParams(location.search);
  const w = params.get("w");
  if (w && isBase58(w)) readWallet(w);
}

boot();
