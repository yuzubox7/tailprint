#!/usr/bin/env python3
"""Write a balance snapshot for the demo wallet into app/data/demo-wallet.json.

The app always tries a live RPC first. Some public RPC endpoints block
`getTokenAccountsByOwner` for datacenter IPs, so the demo wallet also ships a
snapshot: the page still renders real balances (clearly marked "snapshot") instead
of an error. Prices are always live from CoinGecko.

    python3 scripts/make_demo_snapshot.py
"""
import json
import pathlib
import sys
import time
import urllib.request

ADDRESS = "CPZmKkAhD2wv1Z21EUZvdH8ZeSD13geAnSfyVBwcW8XK"
LABEL = "Jupiter DAO treasury"
RPCS = ["https://api.mainnet-beta.solana.com", "https://solana-rpc.publicnode.com"]
PROGRAMS = [
    "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA",
    "TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb",
]
OUT = pathlib.Path(__file__).resolve().parent.parent / "app" / "data" / "demo-wallet.json"


def rpc(method, params):
    body = json.dumps({"jsonrpc": "2.0", "id": 1, "method": method, "params": params}).encode()
    last = None
    for attempt in range(4):
        for url in RPCS:
            try:
                req = urllib.request.Request(url, data=body, headers={
                    "Content-Type": "application/json", "User-Agent": "tailprint-snapshot/1.0"})
                with urllib.request.urlopen(req, timeout=30) as r:
                    data = json.load(r)
                if "error" in data:
                    raise RuntimeError(data["error"])
                return data["result"]
            except Exception as e:
                last = e
        time.sleep(2 * (attempt + 1))
    raise last


def main():
    bal = rpc("getBalance", [ADDRESS])
    tokens = []
    for program in PROGRAMS:
        res = rpc("getTokenAccountsByOwner", [ADDRESS, {"programId": program}, {"encoding": "jsonParsed"}])
        for acc in res.get("value", []):
            info = acc["account"]["data"]["parsed"]["info"]
            amt = info["tokenAmount"]["uiAmount"]
            if info["mint"] and amt and amt > 0:
                tokens.append({"mint": info["mint"], "amount": amt})

    snapshot = {
        "address": ADDRESS,
        "label": LABEL,
        "generatedAt": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime()),
        "slot": bal.get("context", {}).get("slot"),
        "sol": bal["value"] / 1e9,
        "tokens": tokens,
    }
    OUT.parent.mkdir(parents=True, exist_ok=True)
    OUT.write_text(json.dumps(snapshot, separators=(",", ":")), encoding="utf-8")
    print(f"{ADDRESS}: {len(tokens)} token accounts, {snapshot['sol']:.4f} SOL -> {OUT} ({OUT.stat().st_size/1024:.1f} KB)")


if __name__ == "__main__":
    main()
