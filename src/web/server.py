#!/usr/bin/env python3
"""
Backend for OpenMind Actions.

  python src/web/server.py [--port 8410]

Serves joint metadata pulled straight out of the MuJoCo model, the named
poses from src/poses.py, and read/write access to keyframes/ and
recordings/.  Binds 127.0.0.1 only — no auth, no telemetry.

If src/web/frontend/dist exists it is served at /, otherwise / returns a
plain-text note that the API is up but the frontend has not been built.
"""
import os
import sys
import json
import math
import tempfile
import argparse

import mujoco
from flask import Flask, jsonify, request, send_from_directory, Response

_HERE = os.path.dirname(os.path.abspath(__file__))
_SRC = os.path.dirname(_HERE)
MODEL_PATH = os.path.join(_SRC, "..", "models", "g1_29dof.xml")
KEYFRAMES_DIR = os.path.join(_SRC, "..", "keyframes")
RECORDINGS_DIR = os.path.join(_SRC, "..", "recordings")
FRONTEND_DIR = os.path.join(_HERE, "frontend", "dist")

# home.json is a one-off schema ({"home_position": [7 floats]}), not a
# keyframe sequence — the listing skips it.
_SKIP_KEYFRAMES = {"home"}

_LEG_PARTS = ("hip", "knee", "ankle")
_ARM_PARTS = ("shoulder", "elbow", "wrist")

# A bake is refused past these: the server is single-process, so a huge
# rate or duration would wedge it (or exhaust memory) for every client.
MAX_RATE_HZ = 1000.0
MAX_BAKE_FRAMES = 200_000

# Basenames Windows resolves to a device rather than a file — creating
# them raises or, worse, silently writes to the device.
_RESERVED_BASENAMES = (
    {"CON", "PRN", "AUX", "NUL"}
    | {f"COM{i}" for i in range(1, 10)}
    | {f"LPT{i}" for i in range(1, 10)}
)

sys.path.insert(0, _SRC)
import bake  # noqa: E402
import easing as easing_module  # noqa: E402
import poses as poses_module  # noqa: E402

# Accepted "easing" values, taken from the single Python source of truth
# rather than hand-copied.
EASINGS = tuple(easing_module.EASINGS)


def _group_for(act_name):
    """Bucket an actuator name into one of the five kinematic groups."""
    if act_name.startswith("waist_"):
        return "waist"
    for side in ("left", "right"):
        if not act_name.startswith(side + "_"):
            continue
        if any(part in act_name for part in _LEG_PARTS):
            return side + "_leg"
        if any(part in act_name for part in _ARM_PARTS):
            return side + "_arm"
    return "other"


def load_joint_metadata(model_path):
    """Load the MJCF and describe every actuated joint.

    Returns {"timestep": float, "joints": [ ... ]} where each joint entry
    carries its actuator name, joint name, index, range, axis, parent body
    and group.  Everything comes from the model — nothing is hardcoded.
    """
    model = mujoco.MjModel.from_xml_path(model_path)
    joints = []
    for i in range(model.nu):
        act_name = mujoco.mj_id2name(model, mujoco.mjtObj.mjOBJ_ACTUATOR, i)
        joint_id = int(model.actuator_trnid[i, 0])
        if act_name is None or joint_id < 0:
            continue
        joint_name = mujoco.mj_id2name(model, mujoco.mjtObj.mjOBJ_JOINT, joint_id)
        body_id = int(model.jnt_bodyid[joint_id])
        body_name = mujoco.mj_id2name(model, mujoco.mjtObj.mjOBJ_BODY, body_id)
        lo, hi = model.jnt_range[joint_id]
        joints.append({
            "name": act_name,
            "joint_name": joint_name,
            "index": i,
            "range": [float(lo), float(hi)],
            "axis": [float(v) for v in model.jnt_axis[joint_id]],
            "body": body_name,
            "group": _group_for(act_name),
        })
    return {"timestep": float(model.opt.timestep), "joints": joints}


def safe_path(directory, name):
    """Resolve <name>.json inside directory, or return None if unsafe.

    Spaces and backticks are fine (existing files have them); path
    separators, traversal, leading dots and drive colons are not.
    """
    if not name or name.startswith("."):
        return None
    if "/" in name or "\\" in name or ".." in name or ":" in name:
        return None
    if "\x00" in name:
        return None
    if name.split(".")[0].strip().upper() in _RESERVED_BASENAMES:
        return None
    root = os.path.realpath(directory)
    path = os.path.realpath(os.path.join(root, name + ".json"))
    if path != root and not path.startswith(root + os.sep):
        return None
    return path


def _bad_name():
    return jsonify({"error": "invalid name"}), 400


def _read_json(path):
    with open(path, encoding="utf-8") as f:
        return json.load(f)


def _write_json(path, data, overwrite):
    """Write data to path as JSON, atomically.

    A new file is created with mode "x" so two concurrent requests can't
    both believe they were the creator — FileExistsError means we lost
    that race.  Replacing an existing file goes through a sibling temp
    file and os.replace(), so a concurrent reader never sees a half
    written document and a failed write leaves the old one intact.
    """
    if not overwrite:
        with open(path, "x", encoding="utf-8") as f:
            json.dump(data, f, indent=2)
        return

    tmp = tempfile.NamedTemporaryFile(
        mode="w", encoding="utf-8", dir=os.path.dirname(path) or ".",
        prefix=".tmp-", suffix=".json", delete=False,
    )
    try:
        with tmp as f:
            json.dump(data, f, indent=2)
        os.replace(tmp.name, path)
    except BaseException:
        try:
            os.unlink(tmp.name)
        except OSError:
            pass
        raise


def _write_error(name, exc):
    # exc.strerror rather than str(exc): the latter carries the absolute
    # path, which has no business in an HTTP response body.
    reason = exc.strerror or exc.__class__.__name__
    return jsonify({"error": f"could not write '{name}.json': {reason}",
                    "name": name}), 400


def _exists_error(name, hint):
    return jsonify({"error": f"file exists; {hint} to replace",
                    "name": name}), 409


def _is_number(v):
    """True for a real, finite JSON number.

    Python's json accepts the bare NaN/Infinity literals, which are not
    legal JSON for anyone else and blow up downstream (an infinite
    duration overflows in bake, a NaN rate produces an empty recording),
    so they are rejected here.
    """
    return (isinstance(v, (int, float)) and not isinstance(v, bool)
            and math.isfinite(v))


def _truthy(v):
    """Interpret a flag from a JSON body or a query string.

    Accepts True, 1 and "true" (any case) uniformly, so the body and the
    ?overwrite= query parameter behave the same way.
    """
    if isinstance(v, bool):
        return v
    if isinstance(v, str):
        return v.strip().lower() == "true"
    return v == 1 and not isinstance(v, bool)


def validate_keyframes(body):
    """Return an error string for an invalid keyframe document, else None."""
    if not isinstance(body, dict):
        return "body must be a JSON object"

    names = body.get("joint_names")
    if not isinstance(names, list) or not names:
        return "joint_names must be a non-empty list"
    if not all(isinstance(n, str) for n in names):
        return "joint_names must contain only strings"

    frames = body.get("frames")
    if not isinstance(frames, list):
        return "frames must be a list"

    for i, frame in enumerate(frames):
        if not isinstance(frame, dict):
            return f"frames[{i}] must be an object"
        ctrl = frame.get("ctrl")
        if not isinstance(ctrl, list):
            return f"frames[{i}].ctrl must be a list"
        if len(ctrl) != len(names):
            return (f"frames[{i}].ctrl has {len(ctrl)} values, "
                    f"expected {len(names)}")
        if not all(_is_number(v) for v in ctrl):
            return f"frames[{i}].ctrl must contain only numbers"
        if "label" in frame and not isinstance(frame["label"], str):
            return f"frames[{i}].label must be a string"
        if "duration_s" in frame:
            d = frame["duration_s"]
            if not _is_number(d) or d <= 0:
                return f"frames[{i}].duration_s must be a positive number"
        if "easing" in frame and frame["easing"] not in EASINGS:
            return (f"frames[{i}].easing must be one of "
                    f"{', '.join(EASINGS)}")

    if "version" in body and not _is_number(body["version"]):
        return "version must be a number"
    return None


def create_app():
    meta = load_joint_metadata(MODEL_PATH)
    app = Flask(__name__, static_folder=None)

    @app.get("/api/joints")
    def api_joints():
        return jsonify(meta)

    @app.get("/api/model.xml")
    def api_model_xml():
        with open(MODEL_PATH, encoding="utf-8") as f:
            return Response(f.read(), mimetype="text/xml")

    @app.get("/api/poses")
    def api_poses():
        # PLAYBACK_HOME is the pose playback and baking actually start
        # from (STANDING_BASE + HOME + the right-arm override recorded in
        # keyframes/home.json), so the studio's t = 0 matches the robot's.
        # Resolved per request: re-recording home.json takes effect
        # without restarting the server.
        return jsonify({
            "HOME": poses_module.HOME,
            "STANDING_BASE": poses_module.STANDING_BASE,
            "NEUTRAL": poses_module.NEUTRAL,
            "SALUTE": poses_module.SALUTE,
            "PLAYBACK_HOME": bake.load_home_pose(),
        })

    @app.get("/api/keyframes")
    def api_keyframes():
        out = []
        for fname in sorted(os.listdir(KEYFRAMES_DIR)):
            if not fname.endswith(".json") or fname.startswith("."):
                continue
            name = fname[:-len(".json")]
            if name in _SKIP_KEYFRAMES:
                continue
            entry = {"name": name}
            try:
                data = _read_json(os.path.join(KEYFRAMES_DIR, fname))
                entry["num_frames"] = len(data.get("frames", []))
                entry["version"] = data.get("version", 1)
            except Exception as exc:
                entry["num_frames"] = 0
                entry["version"] = None
                entry["warning"] = f"could not parse: {exc}"
            out.append(entry)
        return jsonify(out)

    @app.get("/api/keyframes/<name>")
    def api_keyframe(name):
        path = safe_path(KEYFRAMES_DIR, name)
        if path is None:
            return _bad_name()
        if not os.path.exists(path):
            return jsonify({"error": "not found"}), 404
        try:
            return jsonify(_read_json(path))
        except Exception as exc:
            return jsonify({"error": f"could not parse: {exc}"}), 500

    @app.put("/api/keyframes/<name>")
    def api_put_keyframe(name):
        path = safe_path(KEYFRAMES_DIR, name)
        if path is None:
            return _bad_name()
        if name in _SKIP_KEYFRAMES:
            # home.json holds the recorded right-arm calibration, not a
            # keyframe sequence; overwriting it with one would silently
            # drop that calibration out of every future playback.
            return jsonify({
                "error": f"'{name}' is the calibration file "
                         f"(keyframes/{name}.json), not a keyframe "
                         f"sequence; it cannot be written here",
                "name": name,
            }), 400

        body = request.get_json(silent=True)
        if body is None:
            return jsonify({"error": "body must be valid JSON"}), 400
        err = validate_keyframes(body)
        if err:
            return jsonify({"error": err}), 400

        overwrite = _truthy(request.args.get("overwrite", ""))
        existed = os.path.exists(path)
        if existed and not overwrite:
            return _exists_error(name, "pass ?overwrite=true")

        try:
            _write_json(path, body, overwrite)
        except FileExistsError:
            return _exists_error(name, "pass ?overwrite=true")
        except OSError as exc:
            return _write_error(name, exc)
        return jsonify({
            "name": name,
            "num_frames": len(body.get("frames", [])),
            "overwritten": existed,
        }), (200 if existed else 201)

    @app.post("/api/bake")
    def api_bake():
        """Sample a keyframe document into recordings/<name>.json.

        Body: {"name", "keyframes": <v1/v2 doc>, "rate_hz"?, "overwrite"?,
        "write"?}.  The timeline starts from the playback home pose at
        t = 0 and each frame is reached after its duration_s (2.0 s when
        absent), eased by its "easing" (smoothstep when absent).  Only
        the 14 arm joints end up in the recording — waist and leg
        channels are dropped.

        "write": false skips the recordings/<name>.json write entirely
        and just returns the sampled recording.  The studio no longer
        calls this — its download button bakes in the browser via
        frontend src/lib/bake.ts, a port of src/bake.py — but the
        endpoint stays for scripts and older clients.
        """
        body = request.get_json(silent=True)
        if not isinstance(body, dict):
            return jsonify({"error": "body must be a JSON object"}), 400

        name = body.get("name")
        if not isinstance(name, str):
            return _bad_name()
        path = safe_path(RECORDINGS_DIR, name)
        if path is None:
            return _bad_name()

        doc = body.get("keyframes")
        err = validate_keyframes(doc)
        if err:
            return jsonify({"error": f"keyframes: {err}"}), 400
        if not doc.get("frames"):
            return jsonify({"error": "keyframes.frames must not be empty"}), 400

        rate_hz = body.get("rate_hz", bake.DEFAULT_RATE_HZ)
        if not _is_number(rate_hz) or not 0 < rate_hz <= MAX_RATE_HZ:
            return jsonify({
                "error": f"rate_hz must be a number in (0, {MAX_RATE_HZ:g}]",
            }), 400
        rate_hz = float(rate_hz)

        # The timeline runs from the home pose through every frame's own
        # duration, so this is exactly the duration bake will sample.
        duration = sum(bake.frame_duration(fr) for fr in doc["frames"])
        if duration * rate_hz > MAX_BAKE_FRAMES:
            return jsonify({
                "error": f"too many frames: {duration:g}s at {rate_hz:g} Hz "
                         f"exceeds the {MAX_BAKE_FRAMES} frame limit",
            }), 400

        write = _truthy(body.get("write", True))
        existed = os.path.exists(path)

        if write:
            overwrite = (_truthy(body.get("overwrite"))
                         or _truthy(request.args.get("overwrite", "")))
            if existed and not overwrite:
                return _exists_error(name, "pass overwrite (or ?overwrite=true)")

        recording = bake.bake_keyframes(doc, rate_hz=rate_hz)

        if write:
            try:
                _write_json(path, recording, overwrite)
            except FileExistsError:
                return _exists_error(name, "pass overwrite (or ?overwrite=true)")
            except OSError as exc:
                return _write_error(name, exc)

        return jsonify({
            "name": name,
            "num_frames": recording["num_frames"],
            "duration_s": recording["duration_s"],
            "record_rate_hz": recording["record_rate_hz"],
            "num_keyframes": len(doc["frames"]),
            "written": write,
            "overwritten": write and existed,
            "recording": recording,
        }), (200 if (existed and write) else 201 if write else 200)

    @app.get("/api/recordings")
    def api_recordings():
        out = []
        for fname in sorted(os.listdir(RECORDINGS_DIR)):
            # Leading dot: a ".tmp-*.json" from an in-flight atomic write.
            if not fname.endswith(".json") or fname.startswith("."):
                continue
            entry = {"name": fname[:-len(".json")]}
            try:
                data = _read_json(os.path.join(RECORDINGS_DIR, fname))
                entry["num_frames"] = data.get("num_frames",
                                               len(data.get("frames", [])))
                entry["duration_s"] = data.get("duration_s")
                entry["record_rate_hz"] = data.get("record_rate_hz")
                entry["joint_names_count"] = len(data.get("joint_names", []))
            except Exception as exc:
                entry["warning"] = f"could not parse: {exc}"
            out.append(entry)
        return jsonify(out)

    @app.get("/api/recordings/<name>")
    def api_recording(name):
        path = safe_path(RECORDINGS_DIR, name)
        if path is None:
            return _bad_name()
        if not os.path.exists(path):
            return jsonify({"error": "not found"}), 404
        try:
            return jsonify(_read_json(path))
        except Exception as exc:
            return jsonify({"error": f"could not parse: {exc}"}), 500

    @app.get("/")
    def index():
        if os.path.isdir(FRONTEND_DIR):
            return send_from_directory(FRONTEND_DIR, "index.html")
        return Response(
            "OpenMind Actions API is live.\n"
            "The frontend has not been built yet "
            "(src/web/frontend/dist is missing).\n"
            "Try /api/joints, /api/poses, /api/keyframes, /api/recordings.\n",
            mimetype="text/plain",
        )

    @app.get("/<path:filename>")
    def static_files(filename):
        # Never let the index.html fallback swallow a mistyped API path.
        if filename.startswith("api/") or not os.path.isdir(FRONTEND_DIR):
            return jsonify({"error": "not found"}), 404
        target = os.path.join(FRONTEND_DIR, filename)
        if os.path.isfile(target):
            return send_from_directory(FRONTEND_DIR, filename)
        return send_from_directory(FRONTEND_DIR, "index.html")

    return app


def main():
    parser = argparse.ArgumentParser(description="OpenMind Actions backend")
    parser.add_argument("--port", type=int, default=8410)
    args = parser.parse_args()

    app = create_app()
    print(f"OpenMind Actions API on http://127.0.0.1:{args.port}")
    if not os.path.isdir(FRONTEND_DIR):
        print("(frontend/dist not found — serving API only)")
    app.run(host="127.0.0.1", port=args.port, debug=False)


if __name__ == "__main__":
    main()
