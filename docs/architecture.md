# Architecture

Tailprint is three small pieces and no framework: a static client, one Worker, and a handful of
Python scripts. That is deliberate — the interesting part of the product is the computation, not
the plumbing, and a judge should be able to read the whole thing in one sitting.

```
┌──────────────────────────────────────────────────────────────────────────┐
│ browser                                                                  │
│                                                                          │
│  index.html + styles.css + app.js                                        │
│    │                                                                     │
│    ├─ loadMap()        GET /data/solana-token-map.json   (mint → cg id)   │
│    ├─ readWalletAny()  RPC getBalance / getTokenAccountsByOwner           │
│    │                    1) direct to a public Solana RPC (no key)        │
│    │                    2) Worker /api/wallet (proxy, cached)            │
│    │                    3) bundled snapshot for the demo wallet only     │
│    ├─ /api/prices      CoinGecko /coins/markets (via Worker, key hidden)  │
│    └─ buildReport()    all metrics, digest, card — in the browser         │
└──────────────────────────────────────────────────────────────────────────┘
                                  │
┌─────────────────────────────────▼────────────────────────────────────────┐
│ Cloudflare Worker (worker/src/worker.js)                                  │
│                                                                           │
│  GET /                     static app, inlined by scripts/build.py        │
│  GET /data/*.json          token registry + demo snapshot                 │
│  GET /api/health           build id, whether a CoinGecko key is attached   │
│  GET /api/wallet           Solana RPC proxy, 120 s cache / 1 h stale      │
│  GET /api/prices           CoinGecko proxy, 90 s cache / 24 h stale       │
│                                                                           │
│  caches: memory (per isolate) + Cache API (per colo)                      │
│  CoinGecko: 3 attempts with backoff, stale-if-error, Demo or Pro key      │
└──────────────────────────────────────────────────────────────────────────┘
```

## Why the split is where it is

**Balances from the browser first.** Reading a wallet in the visitor's browser means the wallet
address does not pass through our server at all, and there is no shared egress IP to rate-limit.
The Worker proxy exists because some networks (datacenter and cloud egress, notably) are refused
by the public RPC endpoints for `getTokenAccountsByOwner`; when that happens the request is
retried server-side with a different cache and retry policy.

**Prices from the Worker only.** A CoinGecko key in a static bundle is a public key. The Worker
holds it as an encrypted secret, batches every token in a wallet into one `/coins/markets` call,
and caches the response at the edge, so one judge's visit usually costs zero upstream calls.

**Computation in the browser.** Everything after the two fetches — valuation, 7-day curve,
contribution ranking, long-tail bands, concentration, digest text — is pure functions over the
two JSON payloads. That keeps the Worker thin, makes the numbers inspectable in devtools, and
means a forked deployment needs no backend beyond a proxy.

## Data model

`/api/prices` returns a compacted form of CoinGecko's market object:

```json
{ "markets": { "solana": { "id": "solana", "symbol": "SOL", "name": "Solana",
                           "price": 57.67, "rank": 7, "volume": 1683292974,
                           "change24h": -0.94, "change7d": -3.25, "change30d": -28.16,
                           "spark": [59.85, 59.96, … 168 hourly points] } },
  "fetchedAt": "2026-12-13T11:28:04.441Z", "stale": false }
```

`/api/wallet` returns balances only:

```json
{ "address": "…", "sol": 1.0013, "slot": 480988606,
  "tokens": [ { "mint": "EPjFW…", "amount": 8115863.94 } ], "fetchedAt": "…" }
```

The client joins them through `app/data/solana-token-map.json`: `{ "<mint>": ["<cg id>", "SYM", "Name"] }`.

## Metrics

| Metric | Definition |
| --- | --- |
| Net worth | Σ amount × CoinGecko spot price, for positions that have a price. |
| 7-day change | Σ amount × (spark[last] − spark[0]); constant holdings, price effect only. |
| Contribution | Per position: amount × (price now − price 7d ago), ranked by absolute size. |
| Long-tail share | Value in positions ranked > 1,000, plus positions CoinGecko lists without a rank. |
| Concentration | Herfindahl index over priced positions; plus top-1 and top-5 shares. |
| Thin markets | Positions with 24h volume < $100K. |
| Dust | Priced positions under $1. |
| Monotonicity | “Unpriced” tokens are counted and excluded from the total; the statement is a floor. |

## Failure behaviour

| Failure | What the user sees |
| --- | --- |
| CoinGecko 429 | Cached prices with the fetch time, plus a note that a Demo key raises the limit. |
| RPC refuses token accounts | Retry server-side; for the demo wallet, the labelled snapshot. |
| No price for a token | Row kept, marked “no market”, excluded from the total, counted in “Not priced”. |
| Empty wallet | A one-line statement saying there is nothing priced to report. |

## Security

* No account, no cookies, no database, no analytics.
* CSP `default-src 'self'`, no third-party scripts; the only external links are attribution links.
* The API key never reaches the browser; `.env` and `worker/dist/` are git-ignored.
* The app cannot sign, transfer, or approve anything: it only reads public chain state.
