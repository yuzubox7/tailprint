/**
 * Tailprint — Worker
 *
 * Serves the static app and proxies the two data sources so that
 *   - the browser never talks to a third party directly (no CORS, no key in the client), and
 *   - CoinGecko calls are cached, batched and de-duplicated across visitors.
 *
 * Routes
 *   GET /                      the app
 *   GET /app.js, /styles.css   static assets (inlined at build time)
 *   GET /data/solana-token-map.json
 *   GET /api/health            build + config check
 *   GET /api/wallet?address=…  SOL + SPL balances via public Solana RPC
 *   GET /api/prices?ids=…      CoinGecko /coins/markets, compacted for the client
 *
 * Env (optional): COINGECKO_API_KEY — a Demo key ("CG-…") or Pro key. Without it the
 * public endpoint is used, which allows only a few calls a minute; cached responses and
 * stale-if-error keep the demo usable.
 */

const ASSETS = __ASSETS_JSON__;
const BUILD_ID = __BUILD_ID__;

const SOLANA_RPCS = [
  "https://solana-rpc.publicnode.com"
];
const TOKEN_PROGRAMS = [
  "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA",
  "TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb"
];
const RATE_LIMITED = "CoinGecko is rate limiting the public endpoint";

/* ---------- tiny cache: memory (fast, per isolate) + Cache API (shared) ---------- */

const mem = new Map();

function memGet(key) {
  const hit = mem.get(key);
  if (!hit) return null;
  return hit;
}
function memSet(key, value, ttlMs) {
  if (mem.size > 400) mem.clear();
  mem.set(key, { value, at: Date.now(), expires: Date.now() + ttlMs });
}

async function edgeGet(key) {
  try {
    const res = await caches.default.match(new Request(`https://tailprint.internal/${key}`));
    if (!res) return null;
    return await res.json();
  } catch {
    return null;
  }
}
async function edgePut(key, value, ttlSeconds) {
  try {
    await caches.default.put(new Request(`https://tailprint.internal/${key}`), new Response(JSON.stringify(value), {
      headers: { "content-type": "application/json", "cache-control": `max-age=${ttlSeconds}` }
    }));
  } catch { /* cache is best effort */ }
}

async function cachedJson(key, { freshSeconds, staleSeconds }, produce) {
  const hit = memGet(key);
  const now = Date.now();
  if (hit && hit.expires > now) {
    return { body: { ...hit.value, ageSeconds: Math.round((now - hit.at) / 1000) }, stale: false };
  }
  const edge = await edgeGet(key);
  if (edge) {
    memSet(key, edge, freshSeconds * 1000);
    return { body: { ...edge, ageSeconds: 0 }, stale: false };
  }
  try {
    const value = await produce();
    memSet(key, value, freshSeconds * 1000);
    edgePut(key, value, Math.max(staleSeconds, freshSeconds));
    memSet(`${key}:last`, value, staleSeconds * 1000);
    edgePut(`${key}:last`, value, staleSeconds);
    return { body: { ...value, ageSeconds: 0 }, stale: false };
  } catch (err) {
    if (hit && Date.now() - hit.at < staleSeconds * 1000) {
      return { body: { ...hit.value, ageSeconds: Math.round((Date.now() - hit.at) / 1000) }, stale: true, error: err };
    }
    const lastMem = memGet(`${key}:last`);
    if (lastMem && Date.now() - lastMem.at < staleSeconds * 1000) {
      return { body: { ...lastMem.value, ageSeconds: Math.round((Date.now() - lastMem.at) / 1000) }, stale: true, error: err };
    }
    const staleEdge = await edgeGet(`${key}:last`);
    if (staleEdge) return { body: { ...staleEdge, ageSeconds: -1 }, stale: true, error: err };
    throw err;
  }
}

/* ---------- CoinGecko ----------------------------------------------------------- */

async function coingecko(path, params, env) {
  const key = (env.COINGECKO_API_KEY || "").trim();
  const isDemo = !key || key.startsWith("CG-");
  const base = isDemo ? "https://api.coingecko.com/api/v3" : "https://pro-api.coingecko.com/api/v3";
  const headers = { accept: "application/json", "user-agent": "tailprint/1.0 (+https://github.com/yuzubox7/tailprint)" };
  if (key) headers[isDemo ? "x-cg-demo-api-key" : "x-cg-pro-api-key"] = key;

  const url = `${base}${path}?${new URLSearchParams(params)}`;
  let lastErr;
  for (let attempt = 0; attempt < 3; attempt++) {
    if (attempt) await sleep(attempt === 1 ? 900 : 2200);
    let res;
    try {
      res = await fetch(url, { headers, cf: { cacheTtl: 0 } });
    } catch (e) {
      lastErr = Object.assign(new Error(`CoinGecko unreachable: ${e.message}`), { status: 503 });
      continue;
    }
    if (res.ok) return await res.json();
    if (res.status === 429) {
      lastErr = Object.assign(new Error(RATE_LIMITED), { status: 429, body: { error: "rate_limited" } });
      continue;
    }
    if (res.status >= 500) {
      lastErr = Object.assign(new Error(`CoinGecko responded ${res.status}`), { status: 502 });
      continue;
    }
    const text = await res.text().catch(() => "");
    throw Object.assign(new Error(`CoinGecko rejected the request (${res.status}): ${text.slice(0, 180)}`), { status: 502 });
  }
  throw lastErr;
}

function compactMarket(m) {
  return {
    id: m.id,
    symbol: (m.symbol || "").toUpperCase(),
    name: m.name,
    price: m.current_price,
    rank: m.market_cap_rank,
    volume: m.total_volume,
    change24h: m.price_change_percentage_24h_in_currency ?? m.price_change_percentage_24h ?? null,
    change7d: m.price_change_percentage_7d_in_currency ?? null,
    change30d: m.price_change_percentage_30d_in_currency ?? null,
    spark: m.sparkline_in_7d?.price?.length ? m.sparkline_in_7d.price.map((v) => (typeof v === "number" ? Math.round(v * 1e8) / 1e8 : null)) : null
  };
}

async function pricesFor(ids, env) {
  const unique = [...new Set(ids.filter(Boolean))].slice(0, 250);
  if (!unique.length) return { markets: {}, fetchedAt: new Date().toISOString() };
  const cacheKey = `prices:${hash(unique.join(","))}`;
  const { body, stale, error } = await cachedJson(cacheKey, { freshSeconds: 90, staleSeconds: 86400 }, async () => {
    const data = await coingecko("/coins/markets", {
      vs_currency: "usd",
      ids: unique.join(","),
      sparkline: "true",
      price_change_percentage: "24h,7d,30d"
    }, env);
    const markets = {};
    for (const m of data) markets[m.id] = compactMarket(m);
    return { markets, fetchedAt: new Date().toISOString(), requested: unique.length };
  });
  return { ...body, stale, rateLimited: Boolean(error && error.status === 429) };
}

/* ---------- Solana RPC ---------------------------------------------------------- */

function sleep(ms) { return new Promise((r) => setTimeout(r, ms)); }

async function rpc(method, params) {
  let lastErr;
  for (let attempt = 0; attempt < 5; attempt++) {
    if (attempt) await sleep(400 * attempt);
    for (const url of SOLANA_RPCS) {
      try {
        const res = await fetch(url, {
          method: "POST",
          headers: { "content-type": "application/json", "user-agent": "tailprint/1.0" },
          body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params })
        });
        if (!res.ok) {
          lastErr = Object.assign(new Error(`RPC ${res.status}`), { status: 502 });
          continue;
        }
        const data = await res.json();
        if (data.error) {
          throw Object.assign(new Error(data.error.message || "RPC error"), { status: 502 });
        }
        return data.result;
      } catch (e) {
        lastErr = e.status ? e : Object.assign(new Error(`RPC unreachable: ${e.message}`), { status: 502 });
      }
    }
  }
  throw lastErr;
}

async function walletFor(address) {
  const cacheKey = `wallet:${address}`;
  const { body, stale, error } = await cachedJson(cacheKey, { freshSeconds: 120, staleSeconds: 3600 }, async () => {
    // Sequential, not parallel: the public RPC endpoint treats bursts as abuse.
    const bal = await rpc("getBalance", [address]);
    await sleep(500);
    const t1 = await rpc("getTokenAccountsByOwner", [address, { programId: TOKEN_PROGRAMS[0] }, { encoding: "jsonParsed" }]);
    await sleep(500);
    const t2 = await rpc("getTokenAccountsByOwner", [address, { programId: TOKEN_PROGRAMS[1] }, { encoding: "jsonParsed" }]);
    const tokens = [];
    for (const set of [t1, t2]) {
      for (const acc of set?.value || []) {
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
      fetchedAt: new Date().toISOString()
    };
  });
  return { ...body, stale, rpcError: error ? String(error.message || error) : null };
}

/* ---------- static assets ------------------------------------------------------- */

const TYPES = {
  html: "text/html; charset=utf-8",
  js: "text/javascript; charset=utf-8",
  css: "text/css; charset=utf-8",
  json: "application/json; charset=utf-8",
  svg: "image/svg+xml",
  txt: "text/plain; charset=utf-8"
};

function contentType(path) {
  const ext = path.split(".").pop();
  return TYPES[ext] || "application/octet-stream";
}

function hash(str) {
  let h = 5381;
  for (let i = 0; i < str.length; i++) h = ((h << 5) + h + str.charCodeAt(i)) | 0;
  return (h >>> 0).toString(36);
}

async function serveAsset(request, path, env) {
  const asset = ASSETS[path];
  if (!asset) return null;
  const type = contentType(path);
  const etag = `W/"${BUILD_ID}-${hash(path + asset.length)}"`;
  if (request.headers.get("if-none-match") === etag) {
    return new Response(null, { status: 304, headers: { etag } });
  }
  const cacheControl = path.startsWith("/data/")
    ? "public, max-age=86400"
    : "no-cache";
  return new Response(asset, {
    headers: {
      "content-type": type,
      "cache-control": cacheControl,
      etag,
      ...securityHeaders()
    }
  });
}

function securityHeaders() {
  return {
    "x-content-type-options": "nosniff",
    "referrer-policy": "strict-origin-when-cross-origin",
    "x-frame-options": "DENY",
    "content-security-policy": "default-src 'self'; img-src 'self' data:; style-src 'self' 'unsafe-inline'; script-src 'self'; connect-src 'self'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'"
  };
}

/* ---------- router -------------------------------------------------------------- */

function json(body, status = 200, extra = {}) {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      "content-type": "application/json; charset=utf-8",
      "cache-control": "no-store",
      "access-control-allow-origin": "*",
      ...securityHeaders(),
      ...extra
    }
  });
}

const ADDRESS_RE = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    const path = url.pathname;

    if (request.method === "OPTIONS") {
      return new Response(null, { status: 204, headers: { "access-control-allow-origin": "*", "access-control-allow-headers": "*" } });
    }
    if (request.method !== "GET" && request.method !== "HEAD") {
      return json({ error: "method_not_allowed" }, 405);
    }

    try {
      if (path === "/api/health") {
        return json({
          ok: true,
          build: BUILD_ID,
          now: new Date().toISOString(),
          coingeckoKey: Boolean(env.COINGECKO_API_KEY),
          assets: Object.keys(ASSETS).length
        });
      }

      if (path === "/api/wallet") {
        const address = (url.searchParams.get("address") || "").trim();
        if (!ADDRESS_RE.test(address)) return json({ error: "bad_address", message: "Not a base58 Solana address." }, 400);
        const wallet = await walletFor(address);
        return json(wallet, 200, { "x-data-stale": wallet.stale ? "1" : "0" });
      }

      if (path === "/api/prices") {
        const ids = (url.searchParams.get("ids") || "").split(",").map((s) => s.trim()).filter(Boolean);
        if (!ids.length) return json({ error: "missing_ids" }, 400);
        if (ids.length > 250) return json({ error: "too_many_ids", message: "250 coin ids per request, as CoinGecko allows." }, 400);
        const prices = await pricesFor(ids, env);
        return json(prices, 200, { "x-data-stale": prices.stale ? "1" : "0" });
      }

      if (path === "/" || path === "") {
        return (await serveAsset(request, "/index.html", env)) || json({ error: "not_found" }, 404);
      }

      const asset = await serveAsset(request, path, env);
      if (asset) return asset;

      if (path === "/favicon.ico") {
        return new Response(null, { status: 204, headers: securityHeaders() });
      }

      return json({ error: "not_found", path }, 404);
    } catch (err) {
      const status = err.status && err.status >= 400 && err.status < 600 ? err.status : 500;
      return json({
        error: status === 429 ? "rate_limited" : "upstream_error",
        message: String(err.message || err)
      }, status, status === 429 ? { "retry-after": "20" } : {});
    }
  }
};
