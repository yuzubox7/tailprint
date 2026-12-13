#!/usr/bin/env python3
"""Deploy worker/dist/worker.js to Cloudflare Workers via the REST API.

    CF_WORKERS_TOKEN=... CF_ACCOUNT_ID=... python3 scripts/deploy_worker.py [--secret-name COINGECKO_API_KEY]

The token needs "Workers Scripts: Edit" on the account. The worker is uploaded as a
single ES module plus a metadata part; then a secret is attached if requested and the
workers.dev subdomain is enabled.
"""
import json
import os
import pathlib
import sys
import urllib.request
import uuid

ROOT = pathlib.Path(__file__).resolve().parent.parent
SCRIPT = ROOT / "worker" / "dist" / "worker.js"
API = "https://api.cloudflare.com/client/v4"
NAME = os.environ.get("WORKER_NAME", "tailprint")
TOKEN = os.environ.get("CF_WORKERS_TOKEN", "")
ACCOUNT = os.environ.get("CF_ACCOUNT_ID", "2b3a099c7743c0f90f4c2a947a6e6d9b")


def call(method, path, data=None, content_type="application/json", raw=False):
    url = API + path
    body = None
    headers = {"Authorization": f"Bearer {TOKEN}"}
    if data is not None:
        body = data if raw else json.dumps(data).encode()
        headers["Content-Type"] = content_type
    req = urllib.request.Request(url, data=body, headers=headers, method=method)
    try:
        with urllib.request.urlopen(req, timeout=120) as r:
            txt = r.read().decode()
    except urllib.error.HTTPError as e:
        txt = e.read().decode()
        print(f"HTTP {e.code} on {method} {path}\n{txt[:1500]}")
        sys.exit(1)
    try:
        return json.loads(txt)
    except json.JSONDecodeError:
        return {"raw": txt}


def main():
    if not TOKEN:
        sys.exit("CF_WORKERS_TOKEN is empty")
    if not SCRIPT.exists():
        sys.exit(f"{SCRIPT} missing — run scripts/build.py first")

    script = SCRIPT.read_bytes()
    print(f"uploading {SCRIPT.name} ({len(script)/1024:.1f} KB)")

    metadata = {
        "main_module": "worker.js",
        "compatibility_date": "2026-12-01",
        "observability": {"enabled": True},
    }

    boundary = "----tailprint" + uuid.uuid4().hex
    parts = []

    def add(name, value, filename=None, ctype="application/json"):
        head = f'--{boundary}\r\nContent-Disposition: form-data; name="{name}"'
        if filename:
            head += f'; filename="{filename}"'
        head += f"\r\nContent-Type: {ctype}\r\n\r\n"
        parts.append(head.encode() + (value if isinstance(value, bytes) else value.encode()) + b"\r\n")

    add("metadata", json.dumps(metadata))
    add("worker.js", script, filename="worker.js", ctype="application/javascript+module")
    body = b"".join(parts) + f"--{boundary}--\r\n".encode()

    res = call("PUT", f"/accounts/{ACCOUNT}/workers/scripts/{NAME}", body,
               content_type=f"multipart/form-data; boundary={boundary}", raw=True)
    print("script:", res.get("success"), res.get("errors") or "")

    secret_name = None
    if "--secret-name" in sys.argv:
        secret_name = sys.argv[sys.argv.index("--secret-name") + 1]
        value = os.environ.get(secret_name, "")
        if not value:
            print(f"warning: {secret_name} is empty, skipping secret upload")
        else:
            res = call("PUT", f"/accounts/{ACCOUNT}/workers/scripts/{NAME}/secrets", {
                "name": secret_name, "text": value, "type": "secret_text"})
            print(f"secret {secret_name}:", res.get("success"), res.get("errors") or "")

    res = call("POST", f"/accounts/{ACCOUNT}/workers/scripts/{NAME}/subdomain", {"enabled": True})
    print("workers.dev subdomain:", res.get("success"), res.get("errors") or "")

    sub = call("GET", f"/accounts/{ACCOUNT}/workers/subdomain")
    name = (sub.get("result") or {}).get("subdomain")
    url = f"https://{NAME}.{name}.workers.dev" if name else "(unknown subdomain)"
    print("live at:", url)


if __name__ == "__main__":
    main()
