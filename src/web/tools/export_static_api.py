#!/usr/bin/env python3
"""
Snapshot the read-only API into static files for a static-host deploy.

  python src/web/tools/export_static_api.py

Every GET endpoint the frontend calls is rendered through the real Flask
app (test client), so the static responses are byte-identical to what
server.py would serve, and written to src/web/frontend/public/api/:

  model.xml            <- /api/model.xml   (real path, no rewrite needed)
  joints.json          <- /api/joints
  poses.json           <- /api/poses
  keyframes.json       <- /api/keyframes
  kf/<name>.json       <- /api/keyframes/<name>
  recordings.json      <- /api/recordings
  rec/<name>.json      <- /api/recordings/<name>

The frontend fetches extensionless paths (/api/joints, /api/keyframes/x);
src/web/tools/deploy_vercel.py rewrites those onto the files above.  The
write endpoints (PUT keyframes, POST bake) have no static equivalent;
the studio does not need them — its recording download bakes in the
browser (frontend src/lib/bake.ts).

Vite copies public/ verbatim into dist/, so run this before `npm run
build`.  In dev the /api proxy to Flask still wins over these files
because the fetch paths carry no .json extension.
"""
import os
import sys
import json
import shutil

_HERE = os.path.dirname(os.path.abspath(__file__))
_WEB = os.path.dirname(_HERE)
sys.path.insert(0, _WEB)

from server import create_app  # noqa: E402

OUT_DIR = os.path.join(_WEB, "frontend", "public", "api")


def main():
    app = create_app()
    client = app.test_client()

    def snap(url, out_rel):
        res = client.get(url)
        if res.status_code != 200:
            raise SystemExit(f"{url} -> HTTP {res.status_code}: {res.data[:200]!r}")
        path = os.path.join(OUT_DIR, out_rel)
        os.makedirs(os.path.dirname(path), exist_ok=True)
        with open(path, "wb") as f:
            f.write(res.data)
        return res

    if os.path.isdir(OUT_DIR):
        shutil.rmtree(OUT_DIR)

    snap("/api/model.xml", "model.xml")
    snap("/api/joints", "joints.json")
    snap("/api/poses", "poses.json")

    kf = json.loads(snap("/api/keyframes", "keyframes.json").data)
    for entry in kf:
        name = entry["name"]
        snap(f"/api/keyframes/{name}", os.path.join("kf", f"{name}.json"))

    rec = json.loads(snap("/api/recordings", "recordings.json").data)
    for entry in rec:
        name = entry["name"]
        snap(f"/api/recordings/{name}", os.path.join("rec", f"{name}.json"))

    print(f"exported {3 + 2 + len(kf) + len(rec)} files "
          f"({len(kf)} keyframe docs, {len(rec)} recordings)")
    print(f"output: {os.path.normpath(OUT_DIR)}")


if __name__ == "__main__":
    main()
