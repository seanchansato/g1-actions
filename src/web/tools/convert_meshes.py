#!/usr/bin/env python3
"""
Copy the STL meshes the G1 model actually draws into the frontend.

  python src/web/tools/convert_meshes.py

Parses models/g1_29dof.xml, collects the mesh names referenced by visual
<geom type="mesh"> elements, resolves them through the <asset> table and
the compiler meshdir, and copies the files to
src/web/frontend/public/meshes/ along with a manifest.json.

The STLs are binary even though their 80-byte header happens to start with
the ASCII word "solid" — there is no conversion here, three.js's STLLoader
reads them as-is.  Re-running skips files that are already there at the
same size.
"""
import os
import json
import shutil
import xml.etree.ElementTree as ET

_HERE = os.path.dirname(os.path.abspath(__file__))
_WEB = os.path.dirname(_HERE)
_REPO = os.path.join(_WEB, "..", "..")
MODEL_PATH = os.path.join(_REPO, "models", "g1_29dof.xml")
OUT_DIR = os.path.join(_WEB, "frontend", "public", "meshes")


def collect_meshes(model_path):
    """Return (sorted list of mesh filenames, meshdir absolute path)."""
    root = ET.parse(model_path).getroot()

    meshdir = ""
    compiler = root.find("compiler")
    if compiler is not None:
        meshdir = compiler.get("meshdir", "")
    mesh_root = os.path.normpath(
        os.path.join(os.path.dirname(model_path), meshdir))

    # asset mesh name -> file
    assets = {}
    for mesh in root.iter("mesh"):
        name = mesh.get("name")
        file = mesh.get("file")
        if name and file:
            assets[name] = file

    # Visual geoms are the ones in group 1; group-less mesh geoms are the
    # collision copies and reference the same files anyway.
    wanted = set()
    for geom in root.iter("geom"):
        if geom.get("type") != "mesh":
            continue
        if geom.get("group") != "1":
            continue
        name = geom.get("mesh")
        if name in assets:
            wanted.add(assets[name])

    return sorted(wanted), mesh_root


def main():
    files, mesh_root = collect_meshes(MODEL_PATH)
    os.makedirs(OUT_DIR, exist_ok=True)

    manifest = []
    total = 0
    copied = 0
    skipped = 0
    missing = []

    for fname in files:
        src = os.path.join(mesh_root, fname)
        dst = os.path.join(OUT_DIR, fname)
        if not os.path.exists(src):
            missing.append(fname)
            continue
        size = os.path.getsize(src)
        if os.path.exists(dst) and os.path.getsize(dst) == size:
            skipped += 1
        else:
            shutil.copyfile(src, dst)
            copied += 1
        manifest.append({"file": fname, "bytes": size})
        total += size

    manifest_path = os.path.join(OUT_DIR, "manifest.json")
    with open(manifest_path, "w", encoding="utf-8") as f:
        json.dump({
            "meshes": manifest,
            "count": len(manifest),
            "total_bytes": total,
        }, f, indent=2)

    print(f"meshes referenced : {len(files)}")
    print(f"copied            : {copied}")
    print(f"already current   : {skipped}")
    print(f"total size        : {total / 1e6:.1f} MB")
    print(f"output            : {os.path.normpath(OUT_DIR)}")
    if missing:
        print(f"MISSING ({len(missing)}): {', '.join(missing)}")


if __name__ == "__main__":
    main()
