"""Self-checks for the arm kinematics.  Run from src/:

    python -m ik.validate

Checks, in order:
  1. Forward kinematics against MuJoCo's own kinematics, over random poses,
     with and without waist angles.
  2. Hand-frame conventions at the HOME pose (palms inward, thumbs forward).
  3. Position IK accuracy over a grid of reachable targets.
  4. Pose IK accuracy for handshake grips across the workspace.
  5. Round-trip: plan a handshake and confirm every keyframe is inside the
     joint limits and hits its Cartesian target.

Exits non-zero if any check fails, so it can be used as a smoke test.
"""

import os
import sys
import time

import numpy as np

_SRC = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
if _SRC not in sys.path:
    sys.path.insert(0, _SRC)

from ik.orientation import (finger_dir, handshake_frame, orientation_error_deg,
                            palm_normal, thumb_dir)
from ik.solver import (LEFT_JOINTS, LEFT_LIMITS, MAX_REACH, REACH_MARGIN,
                       RIGHT_JOINTS, RIGHT_LIMITS, _measure_max_reach, fk,
                       fk_full, shoulder_pos, solve_ik, solve_ik_pose)
from ik.handshake import handshake_orientation, plan_handshake

_MODEL = os.path.join(_SRC, "..", "models", "g1_29dof.xml")

_failures = []


def _check(name, ok, detail=""):
    print(f"  {'PASS' if ok else 'FAIL'}  {name}" + (f"  ({detail})" if detail else ""))
    if not ok:
        _failures.append(name)


# ── 1. FK vs MuJoCo ───────────────────────────────────────────────────────────

def check_fk_against_mujoco(n=200, seed=0):
    print("\n[1] Forward kinematics vs MuJoCo")
    try:
        import mujoco
    except ImportError:
        print("  SKIP  mujoco not installed")
        return

    from poses import HOME

    model = mujoco.MjModel.from_xml_path(_MODEL)
    data = mujoco.MjData(model)

    # actuator name → qpos address
    adr = {}
    for i in range(model.nu):
        name = mujoco.mj_id2name(model, mujoco.mjtObj.mjOBJ_ACTUATOR, i)
        jid = int(model.actuator_trnid[i, 0])
        if name is not None and jid >= 0:
            adr[name] = int(model.jnt_qposadr[jid])

    # Pelvis pose in world, so MuJoCo results can be expressed pelvis-relative.
    pelvis_id = mujoco.mj_name2id(model, mujoco.mjtObj.mjOBJ_BODY, "pelvis")

    rng = np.random.default_rng(seed)
    worst_pos, worst_rot = 0.0, 0.0

    for trial in range(n):
        use_waist = trial % 2 == 1
        waist = (rng.uniform(-0.5, 0.5, 3) if use_waist else np.zeros(3))
        data.qpos[:] = 0.0
        data.qpos[3] = 1.0                     # free-joint quaternion
        for name, a in adr.items():
            if name in HOME:
                data.qpos[a] = 0.0
        data.qpos[adr["waist_yaw"]] = waist[0]
        data.qpos[adr["waist_roll"]] = waist[1]
        data.qpos[adr["waist_pitch"]] = waist[2]

        for side, joints, limits in (("right", RIGHT_JOINTS, RIGHT_LIMITS),
                                     ("left", LEFT_JOINTS, LEFT_LIMITS)):
            q = rng.uniform(limits[:, 0], limits[:, 1])
            for name, v in zip(joints, q):
                data.qpos[adr[name]] = v
            mujoco.mj_forward(model, data)

            bid = mujoco.mj_name2id(model, mujoco.mjtObj.mjOBJ_BODY,
                                    f"{side}_wrist_yaw_link")
            R_world = data.xmat[bid].reshape(3, 3)
            off = np.array([0.0415, 0.003 if side == "left" else -0.003, 0.0])
            ee_world = data.xpos[bid] + R_world @ off

            R_pelvis = data.xmat[pelvis_id].reshape(3, 3)
            ee_ref = R_pelvis.T @ (ee_world - data.xpos[pelvis_id])
            R_ref = R_pelvis.T @ R_world

            ee, R = fk_full(q, side, waist=None if not use_waist else waist)
            worst_pos = max(worst_pos, float(np.linalg.norm(ee - ee_ref)))
            worst_rot = max(worst_rot, orientation_error_deg(R, R_ref))

    _check("FK position matches MuJoCo", worst_pos < 1e-6,
           f"worst {worst_pos*1e6:.2f} um over {n} poses")
    _check("FK orientation matches MuJoCo", worst_rot < 1e-4,
           f"worst {worst_rot:.2e} deg")


# ── 2. Hand-frame conventions ─────────────────────────────────────────────────

def check_hand_frame():
    print("\n[2] Hand-frame conventions at HOME")
    from poses import HOME

    for side, joints in (("right", RIGHT_JOINTS), ("left", LEFT_JOINTS)):
        q = np.array([HOME[j] for j in joints])
        _, R = fk_full(q, side)
        palm = palm_normal(R, side)
        thumb = thumb_dir(R)
        fingers = finger_dir(R)
        inward = 1.0 if side == "right" else -1.0
        _check(f"{side} palm faces inward at rest", palm[1] * inward > 0.8,
               f"palm={np.round(palm, 2)}")
        _check(f"{side} thumb points forward at rest", thumb[0] > 0.7,
               f"thumb={np.round(thumb, 2)}")
        _check(f"{side} fingers point down at rest", fingers[2] < -0.7,
               f"fingers={np.round(fingers, 2)}")

    # A handshake frame must be palm-inward, thumb-up, fingers-forward.
    for side in ("right", "left"):
        R = handshake_frame(side)
        inward = 1.0 if side == "right" else -1.0
        ok = (palm_normal(R, side)[1] * inward > 0.9
              and thumb_dir(R)[2] > 0.9
              and finger_dir(R)[0] > 0.9)
        _check(f"{side} handshake_frame is palm-in / thumb-up / fingers-fwd", ok)


# ── 3. Position IK ────────────────────────────────────────────────────────────

def _reachable(target, side):
    """True when the target is inside the sphere the solvers aim to cover."""
    d = float(np.linalg.norm(np.asarray(target) - shoulder_pos(side)))
    return d <= REACH_MARGIN * MAX_REACH


def check_position_ik():
    print("\n[3] Position IK over the workspace")
    n, worst, misses, skipped = 0, 0.0, 0, 0
    for side in ("right", "left"):
        sign = -1.0 if side == "right" else 1.0
        for x in (0.20, 0.30, 0.40):
            for y in (0.0, 0.15, 0.30):
                for z in (0.0, 0.20, 0.40):
                    target = np.array([x, sign * y, z])
                    if not _reachable(target, side):
                        skipped += 1
                        continue
                    q, ok = solve_ik(target, side)
                    err = float(np.linalg.norm(target - fk(q, side)))
                    worst = max(worst, err)
                    n += 1
                    misses += 0 if ok else 1
    _check("position IK converges", misses == 0,
           f"{n - misses}/{n} targets, worst error {worst*100:.1f} cm; "
           f"{skipped} out-of-reach targets skipped")


# ── 4. Pose IK for handshake grips ────────────────────────────────────────────

def check_pose_ik():
    print("\n[4] Pose IK for handshake grips")
    n, misses, worst_p, worst_r, skipped = 0, [], 0.0, 0.0, 0
    t0 = time.perf_counter()
    for side in ("right", "left"):
        sign = -1.0 if side == "right" else 1.0
        for x in (0.25, 0.32, 0.40):
            for y in (0.02, 0.12, 0.22):
                for z in (-0.05, 0.10, 0.25):
                    target = np.array([x, sign * y, z])
                    if not _reachable(target, side):
                        skipped += 1
                        continue
                    R = handshake_orientation(target, side)
                    q, ok, info = solve_ik_pose(target, R, side)
                    n += 1
                    if not ok:
                        misses.append((side, target.round(2),
                                       round(info["pos_err"] * 100, 1),
                                       round(info["rot_err_deg"], 1)))
                    worst_p = max(worst_p, info["pos_err"])
                    worst_r = max(worst_r, info["rot_err_deg"])
    dt = time.perf_counter() - t0
    _check("pose IK converges on handshake grips", not misses,
           f"{n - len(misses)}/{n} grips, worst {worst_p*100:.1f} cm / "
           f"{worst_r:.0f} deg, {dt/max(n,1)*1000:.0f} ms per solve; "
           f"{skipped} out-of-reach grips skipped")
    for m in misses:
        print(f"        missed {m[0]} {m[1]} -> {m[2]} cm / {m[3]} deg")


# ── 5. Planned handshake ──────────────────────────────────────────────────────

def check_plan():
    print("\n[5] Planned handshake keyframes")
    from poses import HOME

    for hand in ([0.55, -0.05, 0.10], [0.50, 0.10, 0.20], [0.45, -0.20, 0.0],
                 [0.90, 0.0, 0.15]):     # last one is out of reach on purpose
        plan = plan_handshake(hand, base_pose=HOME, verbose=False)
        limits = LEFT_LIMITS if plan.side == "left" else RIGHT_LIMITS
        joints = LEFT_JOINTS if plan.side == "left" else RIGHT_JOINTS
        in_limits = True
        for _, pose in plan.keyframes:
            q = np.array([pose[j] for j in joints])
            if np.any(q < limits[:, 0] - 1e-9) or np.any(q > limits[:, 1] + 1e-9):
                in_limits = False
        _check(f"plan for hand at {hand} stays in joint limits", in_limits)
        _check(f"plan for hand at {hand} solves accurately",
               plan.worst_pos_err < 0.03 and plan.worst_rot_err_deg < 20.0,
               plan.summary())
        _check(f"plan for hand at {hand} starts and ends at rest",
               plan.keyframes[0][1] == dict(HOME)
               and plan.keyframes[-1][1] == dict(HOME))


def check_reach():
    print("\n[0] Workspace constants")
    right = _measure_max_reach("right")
    left = _measure_max_reach("left")
    _check("MAX_REACH matches the measured reach", abs(right - MAX_REACH) < 5e-3,
           f"measured right {right:.4f} m, left {left:.4f} m, "
           f"MAX_REACH {MAX_REACH:.4f} m")
    _check("arms are mirror images", abs(right - left) < 1e-6)
    print(f"        shoulder: right {np.round(shoulder_pos('right'), 3)}, "
          f"left {np.round(shoulder_pos('left'), 3)}")


def main():
    check_reach()
    check_fk_against_mujoco()
    check_hand_frame()
    check_position_ik()
    check_pose_ik()
    check_plan()
    print()
    if _failures:
        print(f"{len(_failures)} check(s) failed: {_failures}")
        return 1
    print("All checks passed.")
    return 0


if __name__ == "__main__":
    sys.exit(main())
