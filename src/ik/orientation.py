"""Hand-frame conventions and named end-effector orientations.

Frame verification
------------------
`solver.fk_full()` returns the rotation of the `*_wrist_yaw_link` body.  Its
local axes were identified from `models/g1_29dof.xml`:

  * The `*_rubber_hand` mesh spans 0.00 → 0.13 m along local **X**  → fingers.
  * Across the palm the mesh is a thin slab: ~0.034 m thick along local **Y**,
    ~0.073 m wide along local **Z**  → local Y is the palm *normal*.
  * The finger region of the RIGHT hand bulges toward +Y (curled fingers sit on
    the palm side), so the right palm faces **+col1**.  The left mesh is
    mirrored, so the left palm faces **-col1**.
  * The thumb protrusion is at +Z on both meshes → thumb is **+col2** for both.

Cross-check at the HOME pose (arms hanging): `palm_normal` comes out ≈ +Y for
the right hand and ≈ -Y for the left (both palms facing inward, toward the
body) and `thumb_dir` ≈ +X (thumbs forward) — matching a real resting arm.

So, for the 3×3 matrix `R` returned by `fk_full`:

    col 0  R[:, 0]   finger direction
    col 1  R[:, 1]   palm normal   (RIGHT hand;  LEFT hand palm normal = -col 1)
    col 2  R[:, 2]   thumb direction (both hands)

All directions are expressed in the pelvis frame: X forward, Y left, Z up.
"""

import numpy as np


# Sign that maps col 1 of the hand rotation onto the outward palm normal.
_PALM_SIGN = {"right": 1.0, "left": -1.0}


# ── Accessors ─────────────────────────────────────────────────────────────────

def finger_dir(R):
    """Unit vector the fingers point along."""
    return np.asarray(R, dtype=float)[:, 0]


def palm_normal(R, side):
    """Unit vector the palm faces (which way an open hand would push)."""
    return _PALM_SIGN[side] * np.asarray(R, dtype=float)[:, 1]


def thumb_dir(R):
    """Unit vector the thumb points along."""
    return np.asarray(R, dtype=float)[:, 2]


# ── Frame construction ────────────────────────────────────────────────────────

def _unit(v):
    v = np.asarray(v, dtype=float)
    n = float(np.linalg.norm(v))
    if n < 1e-9:
        raise ValueError("cannot normalise a zero-length vector")
    return v / n


def hand_frame(fingers, palm, side):
    """
    Build a valid hand rotation matrix from a desired finger direction and a
    desired palm normal.

    `palm` only needs to be roughly perpendicular to `fingers`; its component
    along `fingers` is removed (Gram-Schmidt).  `fingers` always wins, since
    for reaching tasks the pointing direction matters more than the exact roll.

    Returns a right-handed orthonormal 3×3 matrix in `fk_full` column order.
    """
    f = _unit(fingers)
    p = np.asarray(palm, dtype=float)
    p_perp = p - float(p @ f) * f
    if np.linalg.norm(p_perp) < 1e-6:
        # Degenerate: palm normal parallel to fingers.  Pick any perpendicular.
        seed = np.array([0.0, 0.0, 1.0]) if abs(f[2]) < 0.9 else np.array([1.0, 0.0, 0.0])
        p_perp = seed - float(seed @ f) * f
    col1 = _PALM_SIGN[side] * _unit(p_perp)
    col2 = np.cross(f, col1)
    return np.column_stack([f, col1, col2])


def axis_angle(axis, angle):
    """Rotation matrix for `angle` radians about `axis` (Rodrigues)."""
    k = _unit(axis)
    K = np.array([[0.0, -k[2], k[1]],
                  [k[2], 0.0, -k[0]],
                  [-k[1], k[0], 0.0]])
    return np.eye(3) + np.sin(angle) * K + (1.0 - np.cos(angle)) * (K @ K)


def _rz(a):
    c, s = np.cos(a), np.sin(a)
    return np.array([[c, -s, 0.0], [s, c, 0.0], [0.0, 0.0, 1.0]])


def _ry(a):
    c, s = np.cos(a), np.sin(a)
    return np.array([[c, 0.0, s], [0.0, 1.0, 0.0], [-s, 0.0, c]])


# ── Named orientations ────────────────────────────────────────────────────────

# Open palm facing straight forward (+X) — high five / stop gesture.
PALM_FORWARD = {
    side: hand_frame(fingers=[0.0, 0.0, 1.0],      # fingers up
                     palm=[1.0, 0.0, 0.0],         # palm toward the person
                     side=side)
    for side in ("right", "left")
}


def handshake_frame(side, yaw_in=0.22, pitch_down=0.05, palm_tilt=0.0):
    """
    Orientation for a handshake: fingers forward, thumb up, palm facing across
    the body so the two palms meet.

    Parameters
    ----------
    side : 'left' | 'right'
    yaw_in : float
        Radians the fingers rotate toward the robot's centreline.  A real
        handshake reaches slightly across the body rather than straight ahead.
    pitch_down : float
        Radians the fingers tilt downward — a human offers the hand very
        slightly below horizontal.
    palm_tilt : float
        Radians of extra roll about the finger axis.  Positive tilts the thumb
        outward (away from the centreline); 0 keeps the thumb straight up.

    Returns a 3×3 rotation matrix in `fk_full` column order.
    """
    inward = 1.0 if side == "right" else -1.0     # +Y is inward for the right arm
    fingers = _ry(pitch_down) @ _rz(inward * yaw_in) @ np.array([1.0, 0.0, 0.0])
    palm = np.array([0.0, inward, 0.0])
    R = hand_frame(fingers, palm, side)
    if abs(palm_tilt) > 1e-9:
        # Roll about the finger axis: rotate the palm normal within the plane
        # perpendicular to the fingers.
        thumb = R[:, 2]
        p = palm_normal(R, side)
        a = inward * palm_tilt
        R = hand_frame(fingers, np.cos(a) * p + np.sin(a) * thumb, side)
    return R


def facing_frame(hand_pos, target_pos, side, thumb_up=True, pitch_scale=0.4):
    """
    Orientation that points the fingers from `hand_pos` toward `target_pos`
    with the palm facing across the body (handshake grip) and the thumb up.

    Used to aim the hand at a *measured* hand position instead of assuming the
    person is straight ahead.

    pitch_scale : how much of the ray's vertical tilt the hand adopts.  A
        handshake target always sits well below the shoulder, so following the
        shoulder→target ray exactly would point the fingers ~20° down, while a
        person actually holds the hand near level and lets the forearm take the
        angle.  Lateral aim is kept at full strength — that is the component
        that decides whether the two hands line up at all.
    """
    fingers = np.asarray(target_pos, dtype=float) - np.asarray(hand_pos, dtype=float)
    if np.linalg.norm(fingers) < 1e-6:
        return handshake_frame(side)
    fingers = np.array([fingers[0], fingers[1], fingers[2] * pitch_scale])
    inward = 1.0 if side == "right" else -1.0
    # Palm normal: horizontal, perpendicular to the reach direction, pointing
    # across the body.  up × forward is +Y (the robot's left), which is inward
    # for the right arm and outward for the left, hence the `inward` factor.
    up = np.array([0.0, 0.0, 1.0])
    palm = np.cross(up, _unit(fingers)) * inward
    if np.linalg.norm(palm) < 1e-6:                 # reaching straight up/down
        palm = np.array([0.0, inward, 0.0])
    if not thumb_up:
        palm = -palm
    return hand_frame(fingers, palm, side)


def orientation_error_deg(R_actual, R_desired):
    """Geodesic angle between two rotations, in degrees."""
    M = np.asarray(R_desired, dtype=float) @ np.asarray(R_actual, dtype=float).T
    cos_t = (np.trace(M) - 1.0) / 2.0
    return float(np.degrees(np.arccos(np.clip(cos_t, -1.0, 1.0))))
