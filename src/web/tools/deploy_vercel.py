#!/usr/bin/env python3
"""
Build and deploy the web viewer to Vercel as a static site.

  python src/web/tools/deploy_vercel.py

Steps:
  1. export_static_api.py — snapshot the read-only API into public/api/
  2. convert_meshes.py    — make sure public/meshes/ matches the model
  3. npm run build        — Vite build into dist/
  4. assemble .vercel/output/ (Build Output API v3: static site + the
     /api rewrite routes) and `vercel deploy --prebuilt --prod`

The routes live in this file, not in a vercel.json: prebuilt deploys
take their routing from .vercel/output/config.json, and a plain static
deploy of this app was observed to ignore vercel.json rewrites.

Requires the Vercel CLI (npm i -g vercel) and a logged-in account with
the project linked (src/web/frontend/.vercel/project.json).  The
studio's recording download is sampled in the browser (frontend
src/lib/bake.ts, a port of src/bake.py) so it works on the deployed
site; only the server-side writes (PUT keyframes, POST bake with
"write") have no static equivalent.
"""
import json
import os
import shutil
import subprocess
import sys

_HERE = os.path.dirname(os.path.abspath(__file__))
_WEB = os.path.dirname(_HERE)
_FRONTEND = os.path.join(_WEB, "frontend")
_OUTPUT = os.path.join(_FRONTEND, ".vercel", "output")

ROUTES = [
    {"src": "^/api/joints$", "dest": "/api/joints.json"},
    {"src": "^/api/poses$", "dest": "/api/poses.json"},
    {"src": "^/api/keyframes$", "dest": "/api/keyframes.json"},
    {"src": "^/api/keyframes/(?<name>[^/]+)$", "dest": "/api/kf/$name.json"},
    {"src": "^/api/recordings$", "dest": "/api/recordings.json"},
    {"src": "^/api/recordings/(?<name>[^/]+)$", "dest": "/api/rec/$name.json"},
    {"handle": "filesystem"},
]


def run(cmd, cwd):
    print(f"\n> {' '.join(cmd)}")
    subprocess.run(cmd, cwd=cwd, check=True, shell=(os.name == "nt"))


def main():
    run([sys.executable, os.path.join(_HERE, "export_static_api.py")], _WEB)
    run([sys.executable, os.path.join(_HERE, "convert_meshes.py")], _WEB)
    run(["npm", "run", "build"], _FRONTEND)

    static = os.path.join(_OUTPUT, "static")
    if os.path.isdir(_OUTPUT):
        shutil.rmtree(_OUTPUT)
    shutil.copytree(os.path.join(_FRONTEND, "dist"), static)
    with open(os.path.join(_OUTPUT, "config.json"), "w", encoding="utf-8") as f:
        json.dump({"version": 3, "routes": ROUTES}, f, indent=2)

    run(["vercel", "deploy", "--prebuilt", "--prod", "--yes"], _FRONTEND)


if __name__ == "__main__":
    main()
