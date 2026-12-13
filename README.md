# Tailprint

**A weekly statement for a Solana wallet — and a read on its long tail.**

Live demo: **https://tailprint.yuzubox.workers.dev**  
Demo video (1:49): **https://yuzubox7.github.io/tailprint/** · [direct MP4](https://yuzubox7.github.io/tailprint/tailprint-demo.mp4)  
Repo: **https://github.com/yuzubox7/tailprint**

Connect a Solana wallet (or paste an address) and Tailprint writes the week up the way a
bank statement would: one total, what moved it, what is risky, and how much of the money sits
in tokens most people never look at. Prices come from the CoinGecko API; balances come from a
public Solana RPC; every figure is computed in the browser.

Built for the **Coingecko × Superteam “Long Tail” hackathon**, Consumer Apps track. The 1:49
demo video is the [project page](https://yuzubox7.github.io/tailprint/) or
[tailprint-demo.mp4](https://yuzubox7.github.io/tailprint/tailprint-demo.mp4).

![Landing](docs/screenshots/01-landing.png)

---

## What it does

| Section | What the user gets |
| --- | --- |
| **Statement** | Net worth in USD, 7-day and 24h change, a 7-day value curve, position count. |
| **What moved it** | Every position's dollar contribution to the 7-day move, ranked — an answer, not a chart. |
| **The long tail** | Value split by CoinGecko market-cap band: top 100 / 101–1,000 / 1,000+ / unranked, with counts. |
| **Positions** | Amount, price, 7-day change, value, share, market-cap rank badge; unpriced tokens kept and labelled. |
| **Worth knowing** | Concentration (HHI), stablecoin buffer, thin-market exposure, dust, unpriced floor — read off the same data, no opinions. |
| **Your digest** | The whole statement as one paragraph, copyable, plus a 1080×1350 PNG card for sharing. |

![Statement](docs/screenshots/02-statement.png)
![Long tail and positions](docs/screenshots/03-long-tail-and-positions.png)
![Digest](docs/screenshots/04-digest.png)

Design notes: it is deliberately a *statement*, not a dashboard — serif headline, monospace
figures, hairline rules, one accent colour. Mobile-first afterwards: the same sections stack.

---

## How the CoinGecko API is used

Tailprint is priced entirely by CoinGecko. One request per view, cached:

```
GET https://api.coingecko.com/api/v3/coins/markets
    ?vs_currency=usd
    &ids=solana,jupiter-exchange-solana,jupusd,…     ← up to 250 ids, batched
    &sparkline=true                                  ← 7-day hourly price series
    &price_change_percentage=24h,7d,30d
```

* **Coin ids** come from a `mint → CoinGecko id` registry built from
  [`/coins/list?include_platform=true`](scripts/build_token_map.py) (6,896 Solana mints). It is a
  static snapshot so names resolve even when the API is busy, and refreshed with one script.
* **Prices, market caps, volumes, ranks and 24h/7d/30d changes** come from `/coins/markets`.
* **The 7-day portfolio curve** is built from each token's `sparkline_in_7d`, weighted by the
  wallet's balance — one CoinGecko call, no per-token history requests.
* **Unpriced tokens are not dropped.** If CoinGecko has no market for a mint, it is listed as
  unpriced and excluded from the total, so the statement is an honest floor.
* **The key stays server-side.** The Worker holds `COINGECKO_API_KEY` as an encrypted secret and
  proxies the call; the browser never sees it, and `/api/prices` is cached at the edge
  (90 s fresh, served stale up to 24 h if CoinGecko rate-limits).
* Works with a free **Demo key** (`CG-…`, 10k calls/month, 30/min) or a **Pro key** — the Worker
  switches host and header automatically. Without any key it falls back to the public endpoint.
* **Attribution**: “Market data by CoinGecko” in the footer, linking to CoinGecko’s API and
  attribution pages on every page and on the share card, per CoinGecko’s attribution guide.

## How Solana is used

* **Wallet connect**: Phantom and Solflare are detected through their injected providers
  (`window.phantom.solana` / `window.solflare`); no signature is requested, only the public key.
  Any address can also be pasted.
* **Balances**: `getBalance` for SOL and `getTokenAccountsByOwner` (jsonParsed) for both the SPL
  Token program and Token-2022, read from a public RPC endpoint — straight from the browser when
  it can reach one, otherwise through the Worker.
* **Real holdings, real amounts**: raw token amounts are used with `uiAmount`, so decimals and
  Token-2022 mints behave correctly.
* The app never asks for a private key, never signs, and cannot move funds. Wallet data is not
  stored server-side; there is no account and no database.

---

## Run it locally

Requires Python 3.10+ only (no Node, no bundler).

```bash
git clone https://github.com/yuzubox7/tailprint.git
cd tailprint

# optional but recommended: a free Demo key from https://www.coingecko.com/en/developers/dashboard
export COINGECKO_API_KEY=CG-your-demo-key

python3 scripts/dev_server.py
# → http://localhost:8787
```

`scripts/dev_server.py` serves `app/` and implements the same `/api/prices` and `/api/wallet`
routes as the Worker, so the UI behaves identically.

Other scripts:

```bash
python3 scripts/build_token_map.py        # refresh app/data/solana-token-map.json
python3 scripts/make_demo_snapshot.py     # refresh the demo wallet's balance snapshot
python3 scripts/build.py                  # inline app/ into worker/dist/worker.js
python3 scripts/inspect_wallet.py <addr>  # CLI: print a wallet's portfolio with CoinGecko prices
```

## Deploy (Cloudflare Workers)

```bash
export CF_ACCOUNT_ID=...
export CF_WORKERS_TOKEN=...            # a token with "Workers Scripts: Edit"
export COINGECKO_API_KEY=CG-...        # attached as an encrypted Worker secret

python3 scripts/build.py
COINGECKO_API_KEY="$COINGECKO_API_KEY" python3 scripts/deploy_worker.py --secret-name COINGECKO_API_KEY
```

Or with Wrangler, if you prefer the standard toolchain:

```bash
npx wrangler deploy worker/dist/worker.js --name tailprint --compatibility-date 2026-12-01
npx wrangler secret put COINGECKO_API_KEY
```

The Worker serves the app and the API from one URL, so there is no CORS setup and no
second deployment.

### Environment

Copy `.env.example` → `.env` (or export the variables):

| Variable | Required | What it is |
| --- | --- | --- |
| `COINGECKO_API_KEY` | recommended | Demo (`CG-…`) or Pro key. Without it the public endpoint is used and is heavily rate-limited. |
| `CF_ACCOUNT_ID` | deploy only | Cloudflare account id. |
| `CF_WORKERS_TOKEN` | deploy only | Cloudflare API token with Workers Scripts: Edit. |
| `PORT` | no | Dev server port (default 8787). |

---

## Architecture

```
browser ──► /                     Worker: static app (inlined at build time)
        ──► /data/*.json          Worker: token registry + demo snapshot
        ──► /api/prices           Worker ──► CoinGecko /coins/markets (edge cached)
        ──► RPC (direct)          browser ──► public Solana RPC  ─┐
        ──► /api/wallet           Worker ──► public Solana RPC  ──┴─► SOL + SPL balances
```

* `app/` — the whole client: `index.html`, `styles.css`, `app.js` (vanilla ES modules, no framework).
* `worker/src/worker.js` — router, CoinGecko proxy, RPC proxy, caching, security headers.
* `scripts/build.py` — inlines `app/` into one deployable ES module (`worker/dist/worker.js`).

More: [docs/architecture.md](docs/architecture.md) · [docs/demo-script.md](docs/demo-script.md)

## Honesty notes

* The 7-day curve holds **today's token amounts constant**, so it isolates price effect; it is not
  a trade log. The UI says so under the digest.
* When the public RPC endpoints refuse token-account queries from a datacenter network, the demo
  wallet falls back to a **bundled balance snapshot** that is labelled with its timestamp on the
  page; prices stay live. Any other wallet is read live.
* Ranks, volumes and changes are CoinGecko's; nothing is estimated or interpolated.
* Not financial advice.

## Stack

Vanilla JS · CSS · Python 3 (scripts and dev proxy) · Cloudflare Workers · CoinGecko API ·
Solana JSON-RPC.

## License

MIT — see [LICENSE](LICENSE). Market data by [CoinGecko](https://www.coingecko.com/en/api).
