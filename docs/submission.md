# Submission sheet — Long Tail, Consumer Apps

Everything below is ready except the two items that need Joey's own accounts (marked **needs you**).

## The submission needs these

| Field | What to paste |
| --- | --- |
| Project name | `Tailprint` |
| Tagline | A weekly statement for a Solana wallet — net worth, what moved it, and how much sits in the long tail. |
| Track | Consumer Apps |
| Live demo | https://tailprint.yuzubox.workers.dev |
| Code | https://github.com/yuzubox7/tailprint (public, MIT) |
| Video (≤3 min) | https://yuzubox7.github.io/tailprint/ — 1:49, MP4 at `/tailprint-demo.mp4`. **If the form only accepts YouTube / Loom / X**, upload `docs/tailprint-demo.mp4` to one of those and paste that link. |
| X / socials | **needs you**: the Superteam profile requires at least one social, X is the default field |

## Description (paste as-is)

> **Tailprint turns a Solana wallet into a weekly statement.**
>
> Connect Phantom or Solflare, or paste any address. Tailprint reads the wallet's SOL and SPL
> token accounts from a public Solana RPC, prices every token with the CoinGecko API, and writes
> the week up the way a bank statement would:
>
> - net worth in USD with 7-day and 24h change, and a 7-day value curve built from CoinGecko's hourly sparklines;
> - **what moved it** — each position's dollar contribution to the 7-day move, ranked;
> - **the long tail** — how the value splits across CoinGecko market-cap bands (top 100 / 101–1,000 / 1,000+ / unranked), including the tokens CoinGecko lists but cannot price;
> - concentration, stablecoin buffer, thin-market and dust exposure, read off the same numbers;
> - one paragraph digest, copyable, plus a shareable PNG card.
>
> It runs on one Cloudflare Worker that serves the app and proxies CoinGecko (`/coins/markets` with
> sparkline and 24h/7d/30d change, batched to one request per view, cached at the edge). The API key
> stays server-side; the browser only receives prices. Wallet reads are public data only — no
> signature, no private key, nothing can move funds.

## Checklist from the official rules

- [x] Public GitHub repository — https://github.com/yuzubox7/tailprint
- [x] Live app — https://tailprint.yuzubox.workers.dev
- [x] Demo video under 3 minutes — 1:49
- [x] README with setup steps and `.env.example`
- [x] README section “How the CoinGecko API is used”
- [x] README section “How Solana is used”
- [x] 4 screenshots in the README (`docs/screenshots/`)
- [x] CoinGecko attribution (“Market data by CoinGecko”) in the app footer, README and share card
- [x] No API keys, emails or credentials in the repository
- [ ] **Superteam profile** — first name, last name, username, location, skills, one social (X) — needs you
- [ ] Final submission form — submit on Earn before **15 Dec 2026, 23:59 UTC** (16 Dec 07:59 Shanghai)

## Optional: making the demo video a YouTube/Loom/X link

```bash
# the file is in the repo
open docs/tailprint-demo.mp4      # or drag it into YouTube Studio / X compose / Loom
```

Length 1:49, 1920×1080, H.264 + AAC — accepted as-is by all three.
