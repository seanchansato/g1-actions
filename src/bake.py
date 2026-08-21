"""
Shared keyframe → recording baking logic.

Both src/export_action.py (CLI, scripted ACTIONS) and the /api/bake
endpoint in src/web/server.py sample a timed pose sequence through this
module, so the studio and the command line always emit the same
recording JSON.

A *timeline* here is a list of keyframe tuples in ascending time order:

    [(t, pose), ...]            easing defaults to cosine_ease
    [(t, pose, easing), ...]    easing is a name from src/easing.py

The easing on entry i governs the transition *into* it, i.e. the segment
from entry i-1 to entry i — the same convention the v2 keyframe schema
uses for per-frame "duration_s"/"easing".
"""
import os
import json
import math

from easing import get_easing
from poses import HOME, STANDING_BASE

_HERE = os.path.dirname(os.path.abspath(__file__))
KEYFRAMES_DIR = os.path.join(_HERE, "..", "keyframes")
HOME_JSON = os.path.join(KEYFRAMES_DIR, "home.json")

# Arm joints written to a recording, in motor-index order.
JOINT_NAMES = [
    "left_shoulder_pitch",
    "left_shoulder_roll",
    "left_shoulder_yaw",
    "left_elbow",
    "left_wrist_roll",
    "left_wrist_pitch",
    "left_wrist_yaw",
    "right_shoulder_pitch",
    "right_shoulder_roll",
    "right_shoulder_yaw",
    "right_elbow",
    "right_wrist_roll",
    "right_wrist_pitch",
    "right_wrist_yaw",
]

MOTOR_INDICES = [15, 16, 17, 18, 19, 20, 21, 22, 23, 24, 25, 26, 27, 28]

# The seven right-arm joints stored in keyframes/home.json.
_RIGHT_ARM = [
    "right_shoulder_pitch", "right_shoulder_roll", "right_shoulder_yaw",
    "right_elbow", "right_wrist_roll", "right_wrist_pitch", "right_wrist_yaw",
]

DEFAULT_RATE_HZ = 20.0
# A v1 keyframe file has no timing: every transition took 200 steps of
# 10 x 1 ms physics, i.e. 2 seconds.
DEFAULT_DURATION_S = 2.0
# Easing assumed for keyframe files that don't name one.
FILE_DEFAULT_EASING = "smoothstep"


# ── Interpolation helpers ──────────────────────────────────────────────────
def cosine_ease(t):
    return (1 - math.cos(t * math.pi)) / 2


def lerp(a, b, t):
    return a + (b - a) * t


def _easing_of(keyframe):
    """Easing function for the transition into this keyframe tuple."""
    if len(keyframe) >= 3 and keyframe[2] is not None:
        return get_easing(keyframe[2])
    return cosine_ease


def sample_pose_action(keyframes, t):
    """Sample a pose timeline at time t.

    Segments ease with the destination keyframe's easing, defaulting to
    cosine easing so scripted actions keep their original motion.
    """
    if t <= keyframes[0][0]:
        return dict(keyframes[0][1])
    if t >= keyframes[-1][0]:
        return dict(keyframes[-1][1])

    for i in range(len(keyframes) - 1):
        t0, pose0 = keyframes[i][0], keyframes[i][1]
        t1, pose1 = keyframes[i + 1][0], keyframes[i + 1][1]
        if t0 <= t <= t1:
            if t1 == t0:
                return dict(pose1)
            alpha = _easing_of(keyframes[i + 1])((t - t0) / (t1 - t0))
            keys = set(pose0) | set(pose1)
            return {k: lerp(pose0.get(k, 0.0), pose1.get(k, 0.0), alpha) for k in keys}

    return {}


# ── Home pose ──────────────────────────────────────────────────────────────
def load_home_pose():
    """The pose playback starts from: STANDING_BASE, then poses.HOME, then
    the right-arm override recorded in keyframes/home.json."""
    pose = dict(STANDING_BASE)
    pose.update(HOME)
    if os.path.exists(HOME_JSON):
        with open(HOME_JSON) as f:
            data = json.load(f)
        for name, val in zip(_RIGHT_ARM, data.get("home_position", [])):
            pose[name] = val
    return pose


# ── v1/v2 keyframe documents ───────────────────────────────────────────────
def frame_duration(frame, default=DEFAULT_DURATION_S):
    """Transition duration into frame, in seconds (v1 frames have none)."""
    value = frame.get("duration_s")
    if isinstance(value, bool) or not isinstance(value, (int, float)):
        return default
    value = float(value)
    return value if value > 0 else default


def frame_easing(frame, default=FILE_DEFAULT_EASING):
    """Easing name for the transition into frame."""
    name = frame.get("easing")
    return name if isinstance(name, str) and name else default


def keyframe_timeline(doc, home_pose=None, default_easing=FILE_DEFAULT_EASING,
                      default_duration=DEFAULT_DURATION_S):
    """Turn a v1/v2 keyframe document into a [(t, pose, easing), ...] timeline.

    With home_pose the timeline starts at t = 0 in that pose and frame 0 is
    reached after frame 0's own duration_s; without it frame 0 sits at t = 0
    and the remaining frames follow their own durations.
    """
    names = doc["joint_names"]
    frames = doc.get("frames") or []

    timeline = []
    t = 0.0
    if home_pose is not None:
        timeline.append((0.0, dict(home_pose), default_easing))

    for i, frame in enumerate(frames):
        pose = dict(zip(names, frame["ctrl"]))
        easing = frame_easing(frame, default_easing)
        if i == 0 and home_pose is None:
            timeline.append((0.0, pose, easing))
            continue
        t += frame_duration(frame, default_duration)
        timeline.append((t, pose, easing))

    return timeline


# ── Recording conversion ───────────────────────────────────────────────────
def convert(keyframes, rate_hz=DEFAULT_RATE_HZ, hold_on_complete=False,
            next_action=None):
    """Sample a pose timeline into the recording JSON schema (Variant A)."""
    duration = keyframes[-1][0]
    home_pose = keyframes[0][1]

    home_position = [home_pose.get(j, 0.0) for j in JOINT_NAMES]

    # Round rather than truncate: int() drops the final keyframe whenever
    # duration isn't an exact multiple of 1/rate_hz (0.33 s at 20 Hz would
    # end at 0.30 and never emit the target pose), and float accumulation
    # in the timeline (0.1 + 0.7 = 0.7999...) loses a frame the same way.
    # For durations that *are* exact multiples the two agree, so existing
    # recordings are unaffected.
    n_frames = int(round(duration * rate_hz)) + 1
    frames = []
    for i in range(n_frames):
        t = i / rate_hz
        if t > duration:
            t = duration
        pose = sample_pose_action(keyframes, t)
        q = [pose.get(j, home_pose.get(j, 0.0)) for j in JOINT_NAMES]
        frames.append({"t": round(t, 6), "q": [round(v, 6) for v in q]})

    return {
        "robot": "unitree_g1",
        "joint_names": JOINT_NAMES,
        "motor_indices": MOTOR_INDICES,
        "home_position": [round(v, 6) for v in home_position],
        "record_rate_hz": rate_hz,
        "num_frames": len(frames),
        "duration_s": round(duration, 4),
        "hold_on_complete": hold_on_complete,
        "next_action": next_action,
        "frames": frames,
    }


def bake_keyframes(doc, rate_hz=DEFAULT_RATE_HZ, home_pose=None,
                   hold_on_complete=False, next_action=None):
    """Bake a v1/v2 keyframe document straight into a recording.

    home_pose defaults to load_home_pose(), matching what playback.py does.
    Waist and leg channels present in the document are simply not sampled —
    a recording only carries the 14 arm joints.
    """
    if home_pose is None:
        home_pose = load_home_pose()
    timeline = keyframe_timeline(doc, home_pose=home_pose)
    return convert(timeline, rate_hz=rate_hz,
                   hold_on_complete=hold_on_complete,
                   next_action=next_action)
