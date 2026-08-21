"""Gesture-predicate checks on synthetic hands.  Run from src/:

    python -m perception.test_gestures

Builds MediaPipe-shaped landmark lists from a canonical hand model posed at
known orientations, then asserts which gesture each one should trigger.  This
does not validate the thresholds against real camera data — only that the
predicates respond to hand *geometry* the way they claim to, that they stay
mutually exclusive, and that curled or lowered hands trigger nothing.

Real-camera checking is `python -m perception.visualize`.
"""

import sys

import numpy as np

from perception.hand_detector import (_is_handshake_pose, _is_high_five_pose,
                                      hand_axes)

# ── Canonical hand ────────────────────────────────────────────────────────────
# Hand-local frame: +X toward the pinky, +Y toward the fingertips, +Z out of the
# palm.  Units are fractions of hand length.  Landmarks sit progressively out of
# the palm plane along each finger, because real fingers curl forward even when
# the hand is held "flat" — that curl is what the palm-facing test keys on.
_HAND = {
    0:  (0.00, 0.00, 0.00),                                   # wrist
    1:  (-0.20, 0.12, 0.04), 2: (-0.34, 0.26, 0.09),          # thumb
    3:  (-0.44, 0.40, 0.14), 4: (-0.52, 0.52, 0.18),
    5:  (-0.15, 0.50, 0.04), 6: (-0.17, 0.72, 0.09),          # index
    7:  (-0.18, 0.85, 0.14), 8: (-0.19, 0.97, 0.18),
    9:  (0.02, 0.52, 0.04), 10: (0.02, 0.76, 0.09),           # middle
    11: (0.02, 0.90, 0.14), 12: (0.02, 1.03, 0.18),
    13: (0.18, 0.50, 0.04), 14: (0.20, 0.72, 0.09),           # ring
    15: (0.21, 0.85, 0.14), 16: (0.22, 0.96, 0.18),
    17: (0.32, 0.44, 0.04), 18: (0.36, 0.62, 0.09),           # pinky
    19: (0.38, 0.73, 0.14), 20: (0.40, 0.83, 0.18),
}

# The other hand: same model mirrored across the palm's long axis.  Needed
# because thumb-up is what a handshake fixes, and thumb-up puts a right palm to
# the person's left and a left palm to their right — the two cannot be produced
# by rotating a single chirality.
_MIRRORED = {i: (-p[0], p[1], p[2]) for i, p in _HAND.items()}

# Same hand with the fingers curled into the palm — tips fall back inside the
# PIP radius, so nothing should fire.
_CURLED = dict(_HAND)
for _tip, _pip in ((8, 6), (12, 10), (16, 14), (20, 18)):
    _CURLED[_tip] = tuple(np.array(_HAND[_pip]) * 0.75 + np.array([0, 0, 0.25]))


class _Landmark:
    def __init__(self, x, y, z):
        self.x, self.y, self.z = float(x), float(y), float(z)


class _LandmarkList:
    def __init__(self, points):
        self.landmark = [_Landmark(*points[i]) for i in range(21)]


def _pose(hand, fingers_dir, palm_dir, scale=0.35, centre=(0.5, 0.5, 0.0)):
    """
    Project the canonical hand into MediaPipe's coordinates.

    fingers_dir : where hand-local +Y points, in camera axes (X right, Y down,
                  Z away from the camera).
    palm_dir    : where hand-local +Z (the palm normal) points.

    Returns a _LandmarkList that quacks like MediaPipe's NormalizedLandmarkList.
    """
    f = np.asarray(fingers_dir, dtype=float)
    f /= np.linalg.norm(f)
    n = np.asarray(palm_dir, dtype=float)
    n = n - (n @ f) * f
    n /= np.linalg.norm(n)
    x = np.cross(f, n)
    basis = np.column_stack([x, f, n])          # hand-local → camera
    origin = np.asarray(centre, dtype=float)
    return _LandmarkList({i: origin + scale * (basis @ np.asarray(p))
                          for i, p in hand.items()})


# Camera-frame shorthands: Y grows downward, Z grows away from the camera.
_UP, _DOWN = (0.0, -1.0, 0.0), (0.0, 1.0, 0.0)
_TOWARD_CAM = (0.0, 0.0, -1.0)
_RIGHT, _LEFT = (1.0, 0.0, 0.0), (-1.0, 0.0, 0.0)

# (name, landmarks, expected high_five, expected handshake)
_CASES = [
    # Palm to the camera, fingers up, hand flat — the high five.
    ("high five, palm to camera",
     _pose(_HAND, _UP, _TOWARD_CAM), True, False),

    # Fingers at the camera, palm across the view, thumb up — offered hand.
    # Both hands are tried: the predicate must be handedness-agnostic.
    ("handshake, offered hand (palm left)",
     _pose(_HAND, _TOWARD_CAM, _LEFT), False, True),
    ("handshake, other hand (palm right)",
     _pose(_MIRRORED, _TOWARD_CAM, _RIGHT), False, True),
    ("high five, other hand",
     _pose(_MIRRORED, _UP, _TOWARD_CAM), True, False),

    # Slightly angled offer — still a handshake.
    ("handshake, angled 20 deg down",
     _pose(_HAND, (0.0, 0.34, -0.94), _LEFT), False, True),

    # Fingers up but palm edge-on: a raised hand, not a high five.
    ("raised hand, palm edge-on",
     _pose(_HAND, _UP, _RIGHT), False, False),

    # Hand hanging at rest: fingers down.
    ("hand at rest, fingers down",
     _pose(_HAND, _DOWN, _LEFT), False, False),

    # Fingers curled — nothing should fire whatever the orientation.
    ("curled hand facing camera",
     _pose(_CURLED, _UP, _TOWARD_CAM), False, False),
    ("curled hand offered",
     _pose(_CURLED, _TOWARD_CAM, _LEFT), False, False),
]


def main():
    failures = []
    print("Gesture predicates on synthetic hands\n")
    for name, lm, want_hf, want_hs in _CASES:
        got_hf = _is_high_five_pose(lm)
        got_hs = _is_handshake_pose(lm)
        ok = (got_hf == want_hf) and (got_hs == want_hs)
        fingers, normal = hand_axes(lm)
        print(f"  {'PASS' if ok else 'FAIL'}  {name:<38} "
              f"high_five={int(got_hf)} handshake={int(got_hs)}   "
              f"fingers_y={fingers[1]:+.2f} normal_y={normal[1]:+.2f}")
        if not ok:
            failures.append(f"{name}: wanted ({want_hf}, {want_hs}), "
                            f"got ({got_hf}, {got_hs})")

    # Mutual exclusivity is a property of the thresholds, not of these cases.
    both = [n for n, lm, _, _ in _CASES
            if _is_high_five_pose(lm) and _is_handshake_pose(lm)]
    print(f"\n  {'PASS' if not both else 'FAIL'}  gestures are mutually exclusive")
    if both:
        failures.append(f"both gestures fired for: {both}")

    print()
    if failures:
        for f in failures:
            print(f"  {f}")
        print(f"{len(failures)} failure(s)")
        return 1
    print("All checks passed.")
    return 0


if __name__ == "__main__":
    sys.exit(main())
