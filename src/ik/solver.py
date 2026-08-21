"""G1 29-DOF arm forward kinematics and numerical IK.

All positions in the pelvis frame (X forward, Y left, Z up).
Geometry extracted directly from models/g1_29dof.xml and validated against
MuJoCo by `python -m ik.validate` (exact agreement, zero waist angles).

Joint order for the 7-element angle arrays:
  [shoulder_pitch, shoulder_roll, shoulder_yaw, elbow,
   wrist_roll, wrist_pitch, wrist_yaw]

Solvers
-------
solve_ik       position only (3-DOF task, 4 redundant DOF)
solve_ik_pose  position + orientation (6-DOF task) — needed whenever the palm
               has to face a particular way, e.g. a handshake grip
ArmIK          warm-started wrapper for tracking a moving target frame-to-frame
"""

import numpy as np
from math import cos, sin

from .orientation import PALM_FORWARD, orientation_error_deg


# ── Rotation helpers ─────────────────────────────────────────────────────────

def _qmat(w, x, y, z):
    """
    Quaternion (w,x,y,z) → 3×3 rotation matrix.

    The quaternions in the XML are only unit to ~1e-7; MuJoCo normalises them on
    load, so normalise here too or the matrix comes out slightly non-orthonormal
    and the hand orientation drifts by ~0.05°.
    """
    n = (w * w + x * x + y * y + z * z) ** 0.5
    w, x, y, z = w / n, x / n, y / n, z / n
    return np.array([
        [1 - 2*(y*y + z*z),  2*(x*y - w*z),       2*(x*z + w*y)      ],
        [2*(x*y + w*z),       1 - 2*(x*x + z*z),   2*(y*z - w*x)      ],
        [2*(x*z - w*y),       2*(y*z + w*x),        1 - 2*(x*x + y*y) ],
    ], dtype=float)


def _rx(a):
    c, s = cos(a), sin(a)
    return np.array([[1,0,0],[0,c,-s],[0,s,c]], dtype=float)


def _ry(a):
    c, s = cos(a), sin(a)
    return np.array([[c,0,s],[0,1,0],[-s,0,c]], dtype=float)


def _rz(a):
    c, s = cos(a), sin(a)
    return np.array([[c,-s,0],[s,c,0],[0,0,1]], dtype=float)


# ── Geometry constants from g1_29dof.xml ─────────────────────────────────────
# Waist chain: pelvis → waist_yaw(0,0,0) → waist_roll(-0.0039635,0,0.035)
#                     → torso/waist_pitch(0,0,0.019)
_WAIST_ROLL_OFFSET  = np.array([-0.0039635, 0.0, 0.035], dtype=float)
_WAIST_PITCH_OFFSET = np.array([ 0.0,       0.0, 0.019], dtype=float)

# Torso origin in the pelvis frame with all three waist joints at zero.
_PELVIS_TO_TORSO = _WAIST_ROLL_OFFSET + _WAIST_PITCH_OFFSET


def torso_frame(waist=None):
    """
    Torso (arm-root) origin and rotation in the pelvis frame.

    waist : None or (waist_yaw, waist_roll, waist_pitch) in radians.
            None is treated as all-zero, which is what every action in this
            repo commands, so the arm solvers default to it.
    """
    if waist is None:
        return _PELVIS_TO_TORSO.copy(), np.eye(3, dtype=float)
    yaw, roll, pitch = (float(v) for v in waist)
    R = _rz(yaw)
    p = R @ _WAIST_ROLL_OFFSET
    R = R @ _rx(roll)
    p = p + R @ _WAIST_PITCH_OFFSET
    R = R @ _ry(pitch)
    return p, R

# Left arm ─ body offsets (in parent frame) and initial body quaternions
_L = {
    "sp_pos":  np.array([0.0039563,  0.10022,    0.23778], dtype=float),
    "sp_quat": (0.990264,  0.139201,  1.38722e-05, -9.86868e-05),
    "sr_pos":  np.array([0.0,        0.038,     -0.013831], dtype=float),
    "sr_quat": (0.990268, -0.139172,  0.0, 0.0),
    "sy_pos":  np.array([0.0,        0.00624,   -0.1032], dtype=float),
    "el_pos":  np.array([0.015783,   0.0,       -0.080518], dtype=float),
    "wr_pos":  np.array([0.1,        0.00188791,-0.01], dtype=float),
    "wp_pos":  np.array([0.038,      0.0,        0.0], dtype=float),
    "wy_pos":  np.array([0.046,      0.0,        0.0], dtype=float),
    "ee_pos":  np.array([0.0415,     0.003,      0.0], dtype=float),
}

# Right arm ─ mirrored Y signs and quaternion X signs
_R = {
    "sp_pos":  np.array([0.0039563, -0.10021,    0.23778], dtype=float),
    "sp_quat": (0.990264, -0.139201,  1.38722e-05,  9.86868e-05),
    "sr_pos":  np.array([0.0,       -0.038,     -0.013831], dtype=float),
    "sr_quat": (0.990268,  0.139172,  0.0, 0.0),
    "sy_pos":  np.array([0.0,       -0.00624,   -0.1032], dtype=float),
    "el_pos":  np.array([0.015783,   0.0,       -0.080518], dtype=float),
    "wr_pos":  np.array([0.1,       -0.00188791,-0.01], dtype=float),
    "wp_pos":  np.array([0.038,      0.0,        0.0], dtype=float),
    "wy_pos":  np.array([0.046,      0.0,        0.0], dtype=float),
    "ee_pos":  np.array([0.0415,    -0.003,      0.0], dtype=float),
}

# Joint limits [min, max] rad – from g1_29dof.xml actuatorfrcrange/range
LEFT_LIMITS = np.array([
    [-3.0892,  2.6704],   # shoulder_pitch
    [-1.5882,  2.2515],   # shoulder_roll
    [-2.618,   2.618 ],   # shoulder_yaw
    [-1.0472,  2.0944],   # elbow
    [-1.97222, 1.97222],  # wrist_roll
    [-1.61443, 1.61443],  # wrist_pitch
    [-1.61443, 1.61443],  # wrist_yaw
], dtype=float)

RIGHT_LIMITS = np.array([
    [-3.0892,  2.6704],   # shoulder_pitch
    [-2.2515,  1.5882],   # shoulder_roll  (mirrored)
    [-2.618,   2.618 ],   # shoulder_yaw
    [-1.0472,  2.0944],   # elbow
    [-1.97222, 1.97222],  # wrist_roll
    [-1.61443, 1.61443],  # wrist_pitch
    [-1.61443, 1.61443],  # wrist_yaw
], dtype=float)

LEFT_JOINTS  = ["left_shoulder_pitch",  "left_shoulder_roll",  "left_shoulder_yaw",
                "left_elbow",  "left_wrist_roll",  "left_wrist_pitch",  "left_wrist_yaw"]
RIGHT_JOINTS = ["right_shoulder_pitch", "right_shoulder_roll", "right_shoulder_yaw",
                "right_elbow", "right_wrist_roll", "right_wrist_pitch", "right_wrist_yaw"]

# Preferred null-space angles: arm raised, elbow bent, wrists neutral
_NULL_LEFT  = np.array([-0.8,  0.3, 0.0, 0.5, 0.0, 0.0, 0.0], dtype=float)
_NULL_RIGHT = np.array([-0.8, -0.3, 0.0, 0.5, 0.0, 0.0, 0.0], dtype=float)


# ── Forward kinematics ────────────────────────────────────────────────────────

def fk_full(q, side="right", waist=None):
    """
    Return (ee_pos, ee_R) — palm-centre position and 3×3 hand orientation in
    the pelvis frame.

    Column conventions of ee_R (see ik/orientation.py for the derivation):
      col 0 ([:,0]) — finger direction
      col 1 ([:,1]) — palm normal for the RIGHT hand (LEFT hand: -col 1)
      col 2 ([:,2]) — thumb direction (both hands)

    Use ik.orientation.palm_normal(R, side) rather than indexing directly.
    """
    sp, sr, sy, el, wr, wp, wy = q
    g = _L if side == "left" else _R

    p, R = torso_frame(waist)

    def _step(body_pos, body_quat, joint_R):
        nonlocal p, R
        p = p + R @ body_pos
        R = R @ _qmat(*body_quat) @ joint_R

    # 1. Shoulder pitch  (axis Y)
    _step(g["sp_pos"], g["sp_quat"], _ry(sp))
    # 2. Shoulder roll   (axis X)
    _step(g["sr_pos"], g["sr_quat"], _rx(sr))
    # 3. Shoulder yaw    (axis Z) – no body quaternion on this link
    p = p + R @ g["sy_pos"];  R = R @ _rz(sy)
    # 4. Elbow pitch     (axis Y)
    p = p + R @ g["el_pos"];  R = R @ _ry(el)
    # 5. Wrist roll      (axis X)
    p = p + R @ g["wr_pos"];  R = R @ _rx(wr)
    # 6. Wrist pitch     (axis Y)
    p = p + R @ g["wp_pos"];  R = R @ _ry(wp)
    # 7. Wrist yaw       (axis Z)
    p = p + R @ g["wy_pos"];  R = R @ _rz(wy)
    # End-effector offset
    ee = p + R @ g["ee_pos"]
    return ee, R


def fk(q, side="right", waist=None):
    """Return end-effector (palm centre) position in the pelvis frame."""
    return fk_full(q, side, waist)[0]


def shoulder_pos(side, waist=None):
    """Shoulder (pitch joint) centre in the pelvis frame."""
    p, R = torso_frame(waist)
    g = _L if side == "left" else _R
    return p + R @ g["sp_pos"]


def _measure_max_reach(side, samples=5):
    """
    Longest shoulder→palm distance over the joint ranges (metres).

    Shoulder pitch and the two wrist rotations about the arm axis cannot change
    the distance, so only shoulder roll, shoulder yaw, elbow and wrist pitch are
    swept.  Used by ik.validate to check MAX_REACH; too slow to run at import.
    """
    limits = LEFT_LIMITS if side == "left" else RIGHT_LIMITS
    shoulder = shoulder_pos(side)
    grid = {i: np.linspace(limits[i, 0], limits[i, 1], samples)
            for i in (1, 2, 3, 5)}
    best = 0.0
    for sr in grid[1]:
        for sy in grid[2]:
            for el in grid[3]:
                for wp in grid[5]:
                    q = np.array([0.0, sr, sy, el, 0.0, wp, 0.0])
                    best = max(best, float(np.linalg.norm(fk(q, side) - shoulder)))
    return best


# Maximum straight-arm reach, and the fraction of it we actually aim for.  IK
# gets ill-conditioned at the workspace boundary, so targets are projected onto
# a slightly smaller sphere.  ik.validate asserts MAX_REACH still matches what
# _measure_max_reach finds.
MAX_REACH = 0.4507
REACH_MARGIN = 0.90


def clamp_to_reach(target, side, margin=REACH_MARGIN, waist=None):
    """
    Project `target` onto the reachable sphere around the shoulder if it lies
    outside `margin * MAX_REACH`, so the arm still reaches *toward* a person
    who is standing too far away.

    Returns (clamped_target, was_clamped).
    """
    target = np.asarray(target, dtype=float)
    shoulder = shoulder_pos(side, waist)
    vec = target - shoulder
    dist = float(np.linalg.norm(vec))
    limit = margin * MAX_REACH
    if dist > limit and dist > 1e-9:
        return shoulder + vec / dist * limit, True
    return target, False


# ── Wrist-only orientation solver ─────────────────────────────────────────────
# Cheap alternative to full 6-DOF IK: keep the shoulder/elbow solution from the
# position solver and use the three wrist joints to set the hand orientation.
# Exact only when the requested orientation is inside the wrist's range.

def _xyz_euler(M):
    """
    Decompose rotation matrix M = Rx(α) @ Ry(β) @ Rz(γ).
    Returns (α, β, γ).
    """
    beta  = float(np.arcsin(np.clip(M[0, 2], -1.0, 1.0)))
    cb    = np.cos(beta)
    if abs(cb) > 1e-6:
        alpha = float(np.arctan2(-M[1, 2], M[2, 2]))
        gamma = float(np.arctan2(-M[0, 1], M[0, 0]))
    else:
        # Gimbal lock — set yaw=0, solve for roll only
        alpha = float(np.arctan2(M[2, 1], M[1, 1]))
        gamma = 0.0
    return alpha, beta, gamma


def wrist_for_orientation(q_arm, R_desired, side="right"):
    """
    Set wrist_roll/pitch/yaw so the hand takes orientation `R_desired`, keeping
    the shoulder and elbow angles of `q_arm` untouched.

    q_arm     : 7-element array — only indices 0-3 are read; 4-6 are replaced.
    R_desired : 3×3 hand rotation in `fk_full` column order.

    Returns a new 7-element array with the wrist angles clamped to their limits.
    Clamping means the achieved orientation can differ from the request; use
    `solve_ik_pose` when the orientation must be met exactly.
    """
    limits = LEFT_LIMITS if side == "left" else RIGHT_LIMITS

    # Rotation of the arm frame after the elbow, with the wrist joints zeroed
    q0 = np.array(q_arm, dtype=float)
    q0[4:] = 0.0
    _, R_arm = fk_full(q0, side)

    # Required wrist rotation: Rx(wr) @ Ry(wp) @ Rz(wy) = R_arm.T @ R_desired
    wr, wp, wy = _xyz_euler(R_arm.T @ np.asarray(R_desired, dtype=float))

    q_out = np.array(q_arm, dtype=float)
    q_out[4] = float(np.clip(wr, limits[4, 0], limits[4, 1]))
    q_out[5] = float(np.clip(wp, limits[5, 0], limits[5, 1]))
    q_out[6] = float(np.clip(wy, limits[6, 0], limits[6, 1]))
    return q_out


def wrist_for_palm_forward(q_arm, side="right"):
    """Wrist angles that face the palm forward (+X) — high five / stop."""
    return wrist_for_orientation(q_arm, PALM_FORWARD[side], side)


# ── Jacobians and rotation error ──────────────────────────────────────────────

_EPS = 1e-5


def _jacobian(q, side):
    """Numerical 3×7 position Jacobian via central differences."""
    J = np.empty((3, 7), dtype=float)
    for i in range(7):
        dq = np.zeros(7)
        dq[i] = _EPS
        J[:, i] = (fk(q + dq, side) - fk(q - dq, side)) / (2 * _EPS)
    return J


def _so3_log(R):
    """
    Rotation matrix → rotation vector (axis * angle), the SO(3) logarithm.
    Used as the orientation error: `_so3_log(R_desired @ R_actual.T)` is the
    angular velocity (in base-frame axes) that rotates actual onto desired.
    """
    R = np.asarray(R, dtype=float)
    cos_t = (np.trace(R) - 1.0) / 2.0
    theta = float(np.arccos(np.clip(cos_t, -1.0, 1.0)))
    if theta < 1e-8:
        # Small angle: the skew part is already the rotation vector
        return np.array([R[2, 1] - R[1, 2],
                         R[0, 2] - R[2, 0],
                         R[1, 0] - R[0, 1]], dtype=float) * 0.5
    if theta > np.pi - 1e-6:
        # Near π the skew part vanishes; recover the axis from R + I
        A = (R + np.eye(3)) / 2.0
        axis = np.sqrt(np.clip(np.diag(A), 0.0, 1.0))
        k = int(np.argmax(axis))
        if axis[k] > 1e-8:
            axis = A[:, k] / axis[k]
        axis = axis / max(float(np.linalg.norm(axis)), 1e-12)
        return axis * theta
    w = np.array([R[2, 1] - R[1, 2],
                  R[0, 2] - R[2, 0],
                  R[1, 0] - R[0, 1]], dtype=float)
    return w * (theta / (2.0 * np.sin(theta)))


def _jacobian_full(q, side):
    """
    Numerical 6×7 Jacobian: rows 0-2 linear velocity, rows 3-5 angular
    velocity, both expressed in the pelvis frame.
    """
    J = np.empty((6, 7), dtype=float)
    for i in range(7):
        dq = np.zeros(7)
        dq[i] = _EPS
        p_plus,  R_plus  = fk_full(q + dq, side)
        p_minus, R_minus = fk_full(q - dq, side)
        J[0:3, i] = (p_plus - p_minus) / (2 * _EPS)
        J[3:6, i] = _so3_log(R_plus @ R_minus.T) / (2 * _EPS)
    return J


# ── Inverse kinematics ────────────────────────────────────────────────────────

def solve_ik(target, side="right", q0=None, max_iter=300, pos_tol=0.02):
    """
    Damped-least-squares IK with null-space postural objective.

    target   : (3,) array, pelvis-frame metres.
    side     : 'left' or 'right'
    q0       : initial 7-element angle array (auto-chosen if None).
    pos_tol  : acceptable end-effector error in metres.

    Returns (q, converged) where q is a 7-element numpy array.
    """
    limits   = LEFT_LIMITS  if side == "left"  else RIGHT_LIMITS
    q_null   = _NULL_LEFT   if side == "left"  else _NULL_RIGHT
    target   = np.asarray(target, dtype=float)

    if q0 is None:
        q0 = q_null.copy()
    q = np.clip(np.asarray(q0, dtype=float), limits[:, 0], limits[:, 1])

    lam        = 0.05   # damping factor
    step       = 0.4    # gradient step scale
    null_gain  = 0.15   # pull toward postural preference

    for _ in range(max_iter):
        ee  = fk(q, side)
        err = target - ee
        dist = float(np.linalg.norm(err))

        if dist < pos_tol:
            break

        J    = _jacobian(q, side)
        JJT  = J @ J.T + (lam ** 2) * np.eye(3)
        Jpinv = J.T @ np.linalg.solve(JJT, np.eye(3))

        # Primary: move toward target
        dq_primary = Jpinv @ err

        # Null-space: pull toward preferred arm posture (only acts in null-space)
        null_proj = np.eye(7) - Jpinv @ J
        dq_null   = null_proj @ (q_null - q)

        q = q + step * dq_primary + null_gain * dq_null
        q = np.clip(q, limits[:, 0], limits[:, 1])

    final_err = float(np.linalg.norm(target - fk(q, side)))
    return q, final_err <= pos_tol


# Extra seeds tried when the 6-DOF solver stalls in a local minimum.  Fixed
# (not random) so a given target always produces the same joint solution —
# important because these poses become keyframes on a real robot.
# Half-width of the rubber hand, used to compare an orientation error against a
# position error in the same units when ranking candidate solutions.
_PALM_RADIUS = 0.05

_RESTART_SEEDS = np.array([
    [-0.30,  0.20,  0.00,  0.90,  0.00,  0.00,  0.00],   # arm forward, elbow bent
    [-0.90,  0.50,  0.60,  1.20,  0.00,  0.00,  0.00],   # raised, shoulder rotated out
    [ 0.20,  0.15, -0.60,  0.40,  0.00,  0.00,  0.00],   # low, shoulder rotated in
    [-0.60,  0.90,  0.30,  1.60,  0.00,  0.00,  0.00],   # abducted, elbow folded
], dtype=float)


def solve_ik_pose(target, R_desired, side="right", q0=None, max_iter=400,
                  pos_tol=0.015, rot_tol_deg=10.0, rot_weight=0.35,
                  restarts=True):
    """
    Damped-least-squares IK on the full 6-DOF hand pose.

    Unlike `solve_ik` this also drives the hand *orientation*, which is what a
    handshake needs — the palm has to face across the body and the thumb up,
    or the two hands cannot close on each other.

    target      : (3,) pelvis-frame position of the palm centre, metres.
    R_desired   : 3×3 hand rotation in `fk_full` column order (see
                  ik.orientation for builders such as `handshake_frame`).
    q0          : initial 7-element guess; the postural preference is used when
                  None.  Pass the previous solution when tracking.
    pos_tol     : position tolerance, metres.
    rot_tol_deg : orientation tolerance, degrees.
    rot_weight  : relative weight of the orientation task.  Below 1.0 position
                  wins any conflict, which is the right trade-off for reaching:
                  a hand that is 2 cm off but square to the person still shakes,
                  a hand that is square but 10 cm off does not.
    restarts    : retry from `_RESTART_SEEDS` if the first attempt misses.

    Returns (q, converged, info) where info is a dict with 'pos_err' (metres)
    and 'rot_err_deg'.
    """
    limits = LEFT_LIMITS if side == "left" else RIGHT_LIMITS
    q_null = _NULL_LEFT if side == "left" else _NULL_RIGHT
    target = np.asarray(target, dtype=float)
    R_desired = np.asarray(R_desired, dtype=float)
    rot_tol = np.radians(rot_tol_deg)

    seeds = [q_null if q0 is None else np.asarray(q0, dtype=float)]
    if restarts:
        seeds.extend(_RESTART_SEEDS)

    lam = 0.08          # damping factor
    step = 0.5          # step scale
    null_gain = 0.05    # postural pull (weaker than in solve_ik: 6-DOF task
                        # already consumes most of the redundancy)
    max_lin_step = 0.06     # clamp on the per-iteration position error, m
    max_ang_step = 0.35     # clamp on the per-iteration rotation error, rad

    W = np.diag([1.0, 1.0, 1.0, rot_weight, rot_weight, rot_weight])
    best = None

    for seed in seeds:
        q = np.clip(np.asarray(seed, dtype=float), limits[:, 0], limits[:, 1])

        for _ in range(max_iter):
            p, R = fk_full(q, side)
            e_pos = target - p
            e_rot = _so3_log(R_desired @ R.T)
            pos_err = float(np.linalg.norm(e_pos))
            rot_err = float(np.linalg.norm(e_rot))

            if pos_err < pos_tol and rot_err < rot_tol:
                break

            # Clamp the error so a far-away target does not produce a huge,
            # unstable first step.
            if pos_err > max_lin_step:
                e_pos = e_pos * (max_lin_step / pos_err)
            if rot_err > max_ang_step:
                e_rot = e_rot * (max_ang_step / rot_err)

            J = W @ _jacobian_full(q, side)
            e = W @ np.concatenate([e_pos, e_rot])

            JJT = J @ J.T + (lam ** 2) * np.eye(6)
            Jpinv = J.T @ np.linalg.solve(JJT, np.eye(6))

            dq_primary = Jpinv @ e
            dq_null = (np.eye(7) - Jpinv @ J) @ (q_null - q)

            q = np.clip(q + step * dq_primary + null_gain * dq_null,
                        limits[:, 0], limits[:, 1])

        p, R = fk_full(q, side)
        info = {
            "pos_err": float(np.linalg.norm(target - p)),
            "rot_err_deg": orientation_error_deg(R, R_desired),
        }
        converged = info["pos_err"] <= pos_tol and info["rot_err_deg"] <= rot_tol_deg

        # Rank candidates by position first, then orientation — same priority as
        # rot_weight expresses inside the loop.  Orientation error is converted
        # to the linear error it causes at the edge of the palm (~5 cm out) so
        # the two terms are in comparable units.
        score = (info["pos_err"]
                 + rot_weight * np.radians(info["rot_err_deg"]) * _PALM_RADIUS)
        if best is None or score < best[0]:
            best = (score, q.copy(), converged, info)
        if converged:
            break

    _, q, converged, info = best
    return q, converged, info


class ArmIK:
    """
    Stateful single-arm solver for tracking a moving target.

    Keeping the previous solution as the seed does two things that matter for
    following a person's hand: it converges in a handful of iterations instead
    of a few hundred, and it stays on the same IK branch, so the arm does not
    flip elbow configuration between frames.

    A per-call joint-speed limit keeps the commanded pose continuous even when
    the perceived target jumps (a depth dropout, or the detector switching
    between two hands).

    Usage
    -----
    arm = ArmIK("right")
    q = arm.track(target_pos, R_desired, dt=0.033)
    pose = arm.pose_dict()          # {joint_name: angle} for the controller
    """

    def __init__(self, side="right", q0=None, max_joint_speed=2.5):
        self.side = side
        self.limits = LEFT_LIMITS if side == "left" else RIGHT_LIMITS
        self.max_joint_speed = max_joint_speed   # rad/s
        default = _NULL_LEFT if side == "left" else _NULL_RIGHT
        self.q = np.clip(np.array(default if q0 is None else q0, dtype=float),
                         self.limits[:, 0], self.limits[:, 1])
        self.info = {"pos_err": float("nan"), "rot_err_deg": float("nan")}

    def reset(self, q):
        """Seed the solver from a known pose (e.g. the current robot state)."""
        self.q = np.clip(np.asarray(q, dtype=float),
                         self.limits[:, 0], self.limits[:, 1])

    def track(self, target, R_desired=None, dt=None, max_iter=40):
        """
        Solve one step toward `target` (and `R_desired` if given), warm-started
        from the last solution and rate-limited by `dt`.

        Returns the new 7-element joint vector.
        """
        if R_desired is None:
            q_new, _ = solve_ik(target, self.side, q0=self.q, max_iter=max_iter)
            p = fk(q_new, self.side)
            self.info = {"pos_err": float(np.linalg.norm(np.asarray(target) - p)),
                         "rot_err_deg": float("nan")}
        else:
            q_new, _, self.info = solve_ik_pose(
                target, R_desired, self.side, q0=self.q,
                max_iter=max_iter, restarts=False)

        if dt is not None and dt > 0:
            max_delta = self.max_joint_speed * dt
            q_new = self.q + np.clip(q_new - self.q, -max_delta, max_delta)

        self.q = np.clip(q_new, self.limits[:, 0], self.limits[:, 1])
        return self.q.copy()

    def pose_dict(self):
        return joint_dict(self.q, self.side)

    def hand_pose(self):
        """Current (position, rotation) of the hand for the latest solution."""
        return fk_full(self.q, self.side)


def joint_dict(q, side):
    """Convert 7-element angle array → {joint_name: angle} dict."""
    names = LEFT_JOINTS if side == "left" else RIGHT_JOINTS
    return dict(zip(names, (float(v) for v in q)))
