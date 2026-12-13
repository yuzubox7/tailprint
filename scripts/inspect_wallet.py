#!/usr/bin/env python3
"""Dev helper: print a wallet's portfolio with CoinGecko pricing.

    python3 scripts/inspect_wallet.py <address>

Mirrors what the Worker + client do, so the numbers can be cross-checked
against the live app.
"""
import json
import sys
import urllib.parse
import urllib.request

MAP_PATH = "app/data/solana-token-map.json"
RPCS = ["https://solana-rpc.publicnode.com", "https://api.mainnet-beta.solana.com"]
CG = "https://api.coingecko.com/api/v3"
TOKEN_PROGRAMS = [
    "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA",
    "TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb",
]


def rpc(method, params):
    body = json.dumps({"jsonrpc": "2.0", "id": 1, "method": method, "params": params}).encode()
    last = None
    for url in RPCS:
        try:
            req = urllib.request.Request(url, data=body, headers={
                "Content-Type": "application/json", "User-Agent": "tailprint-dev"})
            with urllib.request.urlopen(req, timeout=30) as r:
                return json.load(r)
        except Exception as e:  # try the next endpoint
            last = e
    raise last


def get(url):
    req = urllib.request.Request(url, headers={"User-Agent": "tailprint-dev", "Accept": "application/json"})
    with urllib.request.urlopen(req, timeout=60) as r:
        return json.load(r)


def main():
    address = sys.argv[1]
    mapping = json.load(open(MAP_PATH))
    lamports = rpc("getBalance", [address])["result"]["value"]
    holdings = [{"mint": "So11111111111111111111111111111111111111112", "amount": lamports / 1e9}]
    for prog in TOKEN_PROGRAMS:
        res = rpc("getTokenAccountsByOwner", [address, {"programId": prog}, {"encoding": "jsonParsed"}])
        for acc in res.get("result", {}).get("value", []):
            info = acc["account"]["data"]["parsed"]["info"]
            amt = info["tokenAmount"]["uiAmount"] or 0
            if amt > 0:
                holdings.append({"mint": info["mint"], "amount": amt})

    ids, unmapped = [], []
    for h in holdings:
        row = mapping.get(h["mint"])
        if row:
            h["cg"], h["symbol"], h["name"] = row
            ids.append(row[0])
        else:
            h["cg"], h["symbol"], h["name"] = None, h["mint"][:6], "Unknown token"
            unmapped.append(h["mint"])
    ids = sorted(set(ids))

    markets = {}
    for i in range(0, len(ids), 200):
        chunk = ids[i:i + 200]
        q = urllib.parse.urlencode({
            "vs_currency": "usd", "ids": ",".join(chunk), "sparkline": "false",
            "price_change_percentage": "24h,7d,30d"})
        for m in get(f"{CG}/coins/markets?{q}"):
            markets[m["id"]] = m

    prices = {}
    if unmapped:
        q = urllib.parse.urlencode({
            "contract_addresses": ",".join(unmapped[:100]), "vs_currencies": "usd",
            "include_24hr_change": "true", "include_market_cap": "true", "include_24hr_vol": "true"})
        prices = get(f"{CG}/simple/token_price/solana?{q}")

    total = 0.0
    rows = []
    for h in holdings:
        m = markets.get(h["cg"]) if h["cg"] else None
        p = m["current_price"] if m else (prices.get(h["mint"], {}) or {}).get("usd")
        val = (p * h["amount"]) if p else None
        if val:
            total += val
        rows.append((val or 0, h["symbol"], h["amount"], p, m and m.get("market_cap_rank"), h["name"]))
    rows.sort(reverse=True)
    print(f"address {address}\nSOL {lamports/1e9:.4f}  tokens {len(holdings)-1}  total ${total:,.2f}")
    for val, sym, amt, p, rank, name in rows[:25]:
        print(f"  {sym:<12} {amt:>18,.4f}  ${(p or 0):<12,.6f} ${val:>14,.2f}  rank {rank}  {name}")


if __name__ == "__main__":
    main()
