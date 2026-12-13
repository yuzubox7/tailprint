#!/usr/bin/env python3
"""Inline the static app into worker/dist/worker.js.

    python3 scripts/build.py

The Worker serves the app itself, so there is one deployable artefact and one URL.
Assets are embedded as JSON strings; the source files stay readable in app/.
"""
import json
import os
import pathlib
import re

ROOT = pathlib.Path(__file__).resolve().parent.parent
APP = ROOT / "app"
SRC = ROOT / "worker" / "src" / "worker.js"
OUT = ROOT / "worker" / "dist" / "worker.js"

ASSET_FILES = {
    "/index.html": "index.html",
    "/app.js": "app.js",
    "/styles.css": "styles.css",
    "/icon.svg": "icon.svg",
    "/data/solana-token-map.json": "data/solana-token-map.json",
    "/data/demo-wallet.json": "data/demo-wallet.json",
}

raw = {}
for url_path, rel in ASSET_FILES.items():
    p = APP / rel
    raw[url_path] = p.read_text(encoding="utf-8")
    print(f"  {url_path:<32} {p.stat().st_size/1024:8.1f} KB")

source = SRC.read_text(encoding="utf-8")
build_id = os.environ.get("BUILD_ID") or __import__("hashlib").sha1(
    "".join(raw.values()).encode() + source.encode()
).hexdigest()[:10]

# Asset URLs carry the build id so a browser cannot keep an old app.js.
assets = {k: v.replace("{{BUILD}}", build_id) for k, v in raw.items()}

out = source.replace("__ASSETS_JSON__", json.dumps(assets, ensure_ascii=False))
out = out.replace("__BUILD_ID__", json.dumps(build_id))

# The placeholders must not survive; a silent miss would ship a broken Worker.
for token in ("__ASSETS_JSON__", "__BUILD_ID__"):
    if token in out:
        raise SystemExit(f"placeholder {token} still present")

OUT.parent.mkdir(parents=True, exist_ok=True)
OUT.write_text(out, encoding="utf-8")
print(f"built {OUT} ({OUT.stat().st_size/1024:.1f} KB, build {build_id})")

# Cheap syntax sanity check without node: balanced template placeholders are the main risk.
assert out.count("export default") == 1, "unexpected export count"
