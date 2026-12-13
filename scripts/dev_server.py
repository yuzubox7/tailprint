#!/usr/bin/env python3
"""Local dev server for Tailprint — no Node, no build step.

    COINGECKO_API_KEY=CG-your-demo-key python3 scripts/dev_server.py
    open http://localhost:8787

Serves app/ as static files and implements the same two API routes as the Worker:
  /api/prices?ids=…
  /api/wallet?address=…

Use it to run the app without Cloudflare. For production, deploy worker/ instead
(scripts/deploy_worker.py or `wrangler deploy`).
"""
import json
import os
import pathlib
import urllib.error
import urllib.parse
import urllib.request
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer

ROOT = pathlib.Path(__file__).resolve().parent.parent
APP = ROOT / "app"
PORT = int(os.environ.get("PORT", "8787"))
KEY = os.environ.get("COINGECKO_API_KEY", "").strip()
RPCS = ["https://api.mainnet-beta.solana.com", "https://solana-rpc.publicnode.com"]
PROGRAMS = [
    "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA",
    "TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb",
]


def cg_get(path, params):
    host = "https://pro-api.coingecko.com/api/v3" if KEY and not KEY.startswith("CG-") else "https://api.coingecko.com/api/v3"
    headers = {"accept": "application/json", "user-agent": "tailprint-dev/1.0"}
    if KEY:
        headers["x-cg-demo-api-key" if KEY.startswith("CG-") else "x-cg-pro-api-key"] = KEY
    url = f"{host}{path}?{urllib.parse.urlencode(params)}"
    req = urllib.request.Request(url, headers=headers)
    with urllib.request.urlopen(req, timeout=45) as r:
        return json.load(r)


def compact(m):
    return {
        "id": m.get("id"),
        "symbol": (m.get("symbol") or "").upper(),
        "name": m.get("name"),
        "price": m.get("current_price"),
        "rank": m.get("market_cap_rank"),
        "volume": m.get("total_volume"),
        "change24h": m.get("price_change_percentage_24h_in_currency", m.get("price_change_percentage_24h")),
        "change7d": m.get("price_change_percentage_7d_in_currency"),
        "change30d": m.get("price_change_percentage_30d_in_currency"),
        "spark": (m.get("sparkline_in_7d") or {}).get("price"),
    }


def rpc(method, params):
    body = json.dumps({"jsonrpc": "2.0", "id": 1, "method": method, "params": params}).encode()
    last = None
    for url in RPCS:
        try:
            req = urllib.request.Request(url, data=body, headers={
                "Content-Type": "application/json", "User-Agent": "tailprint-dev/1.0"})
            with urllib.request.urlopen(req, timeout=30) as r:
                data = json.load(r)
            if "error" in data:
                raise RuntimeError(data["error"])
            return data["result"]
        except Exception as e:  # try the next endpoint
            last = e
    raise last


class Handler(SimpleHTTPRequestHandler):
    def __init__(self, *args, **kwargs):
        super().__init__(*args, directory=str(APP), **kwargs)

    def log_message(self, fmt, *args):
        print(f"{self.address_string()} {fmt % args}")

    def _json(self, body, status=200):
        raw = json.dumps(body).encode()
        self.send_response(status)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Cache-Control", "no-store")
        self.send_header("Content-Length", str(len(raw)))
        self.end_headers()
        self.wfile.write(raw)

    def do_GET(self):
        parsed = urllib.parse.urlparse(self.path)
        if parsed.path == "/api/prices":
            ids = [x for x in (urllib.parse.parse_qs(parsed.query).get("ids", [""])[0]).split(",") if x][:250]
            if not ids:
                return self._json({"error": "missing_ids"}, 400)
            try:
                data = cg_get("/coins/markets", {
                    "vs_currency": "usd", "ids": ",".join(ids), "sparkline": "true",
                    "price_change_percentage": "24h,7d,30d"})
                markets = {m["id"]: compact(m) for m in data}
                return self._json({"markets": markets, "fetchedAt": __import__("datetime").datetime.utcnow().isoformat() + "Z"})
            except urllib.error.HTTPError as e:
                return self._json({"error": "rate_limited" if e.code == 429 else "upstream_error",
                                   "message": f"CoinGecko {e.code}"}, e.code if e.code in (429,) else 502)
            except Exception as e:
                return self._json({"error": "upstream_error", "message": str(e)}, 502)

        if parsed.path == "/api/wallet":
            address = urllib.parse.parse_qs(parsed.query).get("address", [""])[0].strip()
            if not address:
                return self._json({"error": "bad_address"}, 400)
            try:
                bal = rpc("getBalance", [address])
                tokens = []
                for program in PROGRAMS:
                    res = rpc("getTokenAccountsByOwner", [address, {"programId": program}, {"encoding": "jsonParsed"}])
                    for acc in res.get("value", []):
                        info = acc["account"]["data"]["parsed"]["info"]
                        amt = info["tokenAmount"]["uiAmount"]
                        if info["mint"] and amt and amt > 0:
                            tokens.append({"mint": info["mint"], "amount": amt})
                return self._json({"address": address, "sol": bal["value"] / 1e9,
                                   "slot": bal.get("context", {}).get("slot"), "tokens": tokens,
                                   "fetchedAt": __import__("datetime").datetime.utcnow().isoformat() + "Z"})
            except Exception as e:
                return self._json({"error": "rpc_unavailable", "message": str(e)}, 502)

        return super().do_GET()


if __name__ == "__main__":
    key_state = "Demo/Pro key from environment" if KEY else "no key (public endpoint, heavily rate limited)"
    print(f"Tailprint dev server on http://localhost:{PORT}  ·  CoinGecko: {key_state}")
    ThreadingHTTPServer(("127.0.0.1", PORT), Handler).serve_forever()
