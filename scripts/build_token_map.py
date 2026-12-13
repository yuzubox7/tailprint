#!/usr/bin/env python3
"""Build the Solana mint -> CoinGecko coin registry used by Tailprint.

Source: CoinGecko /coins/list?include_platform=true (public, no key).
The result is a static snapshot so the app does not need to download a
multi-megabyte payload in the browser, and so token names work even when
the public API is rate limited. Refresh with:

    python3 scripts/build_token_map.py app/data/solana-token-map.json

Run it with a Demo/Pro key for higher limits:  COINGECKO_API_KEY=... python3 ...
"""
import json
import os
import sys
import urllib.request

OUT = sys.argv[1] if len(sys.argv) > 1 else "app/data/solana-token-map.json"
KEY = os.environ.get("COINGECKO_API_KEY", "").strip()

host = "https://api.coingecko.com/api/v3"
headers = {"User-Agent": "tailprint-registry/1.0"}
if KEY:
    if KEY.startswith("CG-"):
        headers["x-cg-demo-api-key"] = KEY
    else:
        host = "https://pro-api.coingecko.com/api/v3"
        headers["x-cg-pro-api-key"] = KEY

req = urllib.request.Request(f"{host}/coins/list?include_platform=true", headers=headers)
with urllib.request.urlopen(req, timeout=90) as r:
    coins = json.load(r)

out = {}
for c in coins:
    mint = (c.get("platforms") or {}).get("solana")
    if not mint:
        continue
    # Keep the first CoinGecko id per mint; ids are unique per coin.
    out[mint] = [c["id"], (c.get("symbol") or "").upper(), c.get("name") or ""]

os.makedirs(os.path.dirname(OUT) or ".", exist_ok=True)
with open(OUT, "w", encoding="utf-8") as f:
    json.dump(out, f, ensure_ascii=False, separators=(",", ":"))
print(f"{len(out)} solana mints -> {OUT} ({os.path.getsize(OUT)/1024:.0f} KB)")
