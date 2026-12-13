# 3-minute demo script

Recording target: **2:50**, 1080p, screen recording of the live site with voice-over.
Keep the cursor moving slowly; do not scroll past a section before the narration names it.

| Time | On screen | Voice-over |
| --- | --- | --- |
| 0:00–0:15 | Landing page | “Every wallet is mostly a long tail that nobody reads. You know your top three coins. You do not know what the other forty did this week, or what they are worth.” |
| 0:15–0:35 | Click **Try the demo wallet** → statement appears | “So I built Tailprint: a weekly statement for a Solana wallet. Connect Phantom, or paste any address, and it writes the week up the way a bank statement would.” |
| 0:35–1:00 | Hover the total, the 7-day curve, the stat row | “One number first: thirty million dollars, up eight hundred seventy-four thousand, or three percent, in seven days. Thirteen real positions, eighty tokens CoinGecko cannot price, and three percent of the value sitting past market-cap rank one thousand.” |
| 1:00–1:25 | Scroll to **What moved it** | “Then the part most dashboards skip: what actually moved it. Each bar is a position's dollar contribution over seven days. JUP added four hundred thirty-nine thousand. JUPSOL took twenty-two thousand off. That is an answer, not a chart.” |
| 1:25–1:55 | Scroll to **The long tail** and the positions table | “The long tail is the point. This wallet is seventy percent one token, twenty-seven percent stablecoins, and then a tail of eighteen positions worth about nine hundred thousand dollars — plus eighty tokens with no market at all, kept in the table and labelled, so the total is a floor, not a guess.” |
| 1:55–2:20 | Scroll to **Worth knowing** and **Your digest** | “Read off the same numbers: concentration, stablecoin buffer, thin markets, dust. The whole thing collapses into one paragraph you could send to someone — copy it, or download it as a card.” |
| 2:20–2:45 | Scroll to **How it works**, then click **Connect wallet** and back | “Under the hood it is two calls. Balances come from a public Solana RPC — read-only, no signature, nothing can move. Prices come from CoinGecko's coins-markets endpoint: spot price, market cap rank, 24-hour, 7-day and 30-day change, and a seven-day hourly sparkline, batched into one request and cached at the edge. The API key never reaches the browser.” |
| 2:45–3:00 | Back at the statement | “Tailprint. A statement for a Solana wallet, with the long tail included. Live link and source in the submission.” |

## Recording checklist

1. `open https://tailprint.yuzubox.workers.dev/?w=CPZmKkAhD2wv1Z21EUZvdH8ZeSD13geAnSfyVBwcW8XK`
2. Wait for the statement to render fully (prices load before the sections appear).
3. Record at 1440×900 or 1920×1080; hide bookmarks bar.
4. Voice-over: calm, one idea per sentence, no filler.
5. Export MP4 (H.264, 1080p) and upload to Loom or YouTube; put the link in the submission.

## If asked “is this live?”

Every figure on screen is fetched at load time. The demo wallet's *balances* may come from the
labelled snapshot on networks that refuse RPC token-account queries; prices are always live, and
any wallet you connect is read live.
