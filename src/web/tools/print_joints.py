#!/usr/bin/env python3
"""
Print the joint metadata the API serves, as a table.

  python src/web/tools/print_joints.py

Uses server.load_joint_metadata so what you see here is exactly what
/api/joints returns.  Verification aid — nothing depends on it.
"""
import os
import sys

_HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, os.path.dirname(_HERE))

from server import MODEL_PATH, load_joint_metadata  # noqa: E402


def main():
    meta = load_joint_metadata(MODEL_PATH)
    joints = meta["joints"]

    print(f"timestep = {meta['timestep']}   joints = {len(joints)}")
    header = (f"{'idx':>3}  {'actuator':<22} {'joint':<28} "
              f"{'lo':>9} {'hi':>9}  {'axis':<9} {'body':<26} group")
    print(header)
    print("-" * len(header))
    for j in joints:
        lo, hi = j["range"]
        axis = " ".join(f"{int(v)}" for v in j["axis"])
        print(f"{j['index']:>3}  {j['name']:<22} {j['joint_name']:<28} "
              f"{lo:>9.4f} {hi:>9.4f}  {axis:<9} {j['body']:<26} {j['group']}")


if __name__ == "__main__":
    main()
