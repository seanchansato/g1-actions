#!/usr/bin/env python3
"""
Play back a recorded keyframe sequence.

  python src/playback.py <action_name>

Loads keyframes/<action_name>.json and smoothly interpolates between each
pose, then holds the final pose until the window is closed.

Two schema versions are understood:

  v1 (no "version" key)  every transition takes STEPS_PER_TRANSITION
                         steps with smoothstep easing.
  v2 ("version": 2)      a frame may carry "duration_s" (seconds to move
                         into it, from the previous pose — or from home
                         for frame 0) and "easing" (see src/easing.py).
                         Whatever a frame omits falls back to the v1
                         behaviour, so v2 is a strict superset.
"""
import os
import sys
import json
import mujoco
import mujoco.viewer
from bake import load_home_pose
from easing import DEFAULT_EASING, get_easing

_HERE = os.path.dirname(os.path.abspath(__file__))
MODEL_PATH    = os.path.join(_HERE, "..", "models", "g1_29dof.xml")
KEYFRAMES_DIR = os.path.join(_HERE, "..", "keyframes")

# A v1 transition: 200 control steps of 10 x 1 ms physics = 2.0 s.
STEPS_PER_TRANSITION = 200
N_SUBSTEPS           = 10

_GAINS = {
    "hip":            (100.0, 10.0),
    "knee":           (100.0, 10.0),
    "ankle":          ( 50.0,  5.0),
    "waist":          ( 80.0,  8.0),
    "shoulder_pitch": ( 40.0,  4.0),
    "shoulder_roll":  ( 40.0,  4.0),
    "shoulder_yaw":   ( 30.0,  3.0),
    "elbow":          ( 30.0,  3.0),
    "wrist_roll":     ( 10.0,  1.0),
    "wrist_pitch":    ( 10.0,  1.0),
    "wrist_yaw":      ( 10.0,  1.0),
}


def _gains_for(name):
    for key, gains in _GAINS.items():
        if key in name:
            return gains
    return (20.0, 2.0)


def _build_acts(model):
    acts = {}
    for i in range(model.nu):
        act_name = mujoco.mj_id2name(model, mujoco.mjtObj.mjOBJ_ACTUATOR, i)
        if act_name is None:
            continue
        joint_id = int(model.actuator_trnid[i, 0])
        if joint_id < 0:
            continue
        kp, kd = _gains_for(act_name)
        acts[act_name] = (
            int(model.jnt_qposadr[joint_id]),
            int(model.jnt_dofadr[joint_id]),
            i, kp, kd,
        )
    return acts


def _load_home():
    return load_home_pose()


_smoothstep = get_easing("smoothstep")


def interpolate(src, dst, alpha):
    """Blend two pose dicts; joints missing from either side count as 0."""
    return {
        k: src.get(k, 0.0) + alpha * (dst.get(k, 0.0) - src.get(k, 0.0))
        for k in set(src) | set(dst)
    }


def frame_duration(frame):
    """A frame's duration_s in seconds, or None for v1 / invalid values."""
    value = frame.get("duration_s")
    if isinstance(value, bool) or not isinstance(value, (int, float)):
        return None
    value = float(value)
    return value if value > 0 else None


def transition_steps(duration_s, timestep):
    """Control steps for one transition.

    Each control step advances the physics by N_SUBSTEPS * timestep, so a
    duration_s of 2.0 at timestep 0.001 is the historical 200 steps.
    duration_s None keeps the v1 constant exactly.

    A timed transition gets at least *two* steps: alpha(0) is 0 for every
    easing curve, so a single-step transition would command the source
    pose and then jump straight to the destination with no motion at all.
    Note that the simulator can only land on multiples of one control step
    (~10 ms here, so ~+/-5 ms of quantization against the requested
    duration); bake.py samples the same timeline in exact seconds and is
    not subject to this.
    """
    if duration_s is None:
        return STEPS_PER_TRANSITION
    return max(2, int(round(duration_s / (N_SUBSTEPS * timestep))))


class Transition:
    """One eased move from src pose to dst pose over a number of steps."""

    def __init__(self, src, dst, steps, easing_name=None, duration_s=None,
                 label=None):
        self.src = src
        self.dst = dst
        self.steps = steps
        self.easing_name = easing_name or DEFAULT_EASING
        self.easing = get_easing(easing_name)
        self.duration_s = duration_s
        self.label = label

    def alpha(self, step):
        """Eased interpolation factor for step in [0, steps)."""
        return self.easing(step / self.steps)

    def pose_at(self, step):
        return interpolate(self.src, self.dst, self.alpha(step))


def build_transitions(doc, home_pose, timestep):
    """Plan the transitions for a v1/v2 keyframe document.

    The transition *into* frame i uses frame i's duration_s and easing;
    frame 0's govern the move from home_pose into it.
    """
    joint_names = doc["joint_names"]
    frames = doc.get("frames") or []

    poses = [home_pose] + [dict(zip(joint_names, fr["ctrl"])) for fr in frames]

    plan = []
    for i, frame in enumerate(frames):
        duration_s = frame_duration(frame)
        plan.append(Transition(
            poses[i], poses[i + 1],
            transition_steps(duration_s, timestep),
            easing_name=frame.get("easing"),
            duration_s=duration_s,
            label=frame.get("label"),
        ))
    return plan


def _pd(data, acts, pose):
    for act_name, (qpos_adr, dof_adr, ctrl_idx, kp, kd) in acts.items():
        q_des = pose.get(act_name, 0.0)
        q     = data.qpos[qpos_adr]
        dq    = data.qvel[dof_adr]
        data.ctrl[ctrl_idx] = kp * (q_des - q) - kd * dq


def main():
    if len(sys.argv) < 2:
        print("Usage: python src/playback.py <action_name>")
        sys.exit(1)

    action_name = sys.argv[1]
    kf_path = os.path.join(KEYFRAMES_DIR, f"{action_name}.json")
    if not os.path.exists(kf_path):
        print(f"Not found: {kf_path}")
        sys.exit(1)

    with open(kf_path) as f:
        raw = json.load(f)

    kf_frames = raw["frames"]
    version   = raw.get("version", 1)

    model = mujoco.MjModel.from_xml_path(MODEL_PATH)
    data  = mujoco.MjData(model)
    acts  = _build_acts(model)

    home_pose = _load_home()

    # Seed qpos and apply home ctrl before the first step
    for act_name, (qpos_adr, _, _, _, _) in acts.items():
        data.qpos[qpos_adr] = home_pose.get(act_name, 0.0)
    mujoco.mj_forward(model, data)
    _pd(data, acts, home_pose)
    mujoco.mj_step(model, data)

    plan = build_transitions(raw, home_pose, float(model.opt.timestep))

    if any(tr.duration_s is not None for tr in plan):
        print(f"Playing '{action_name}' (v{version}) — "
              f"{len(kf_frames)} keyframes")
        for idx, tr in enumerate(plan):
            secs = tr.steps * N_SUBSTEPS * model.opt.timestep
            print(f"  {idx}: {tr.label or '(unlabelled)'} — {tr.steps} steps "
                  f"({secs:.3f}s, {tr.easing_name})")
    else:
        print(f"Playing '{action_name}' — {len(kf_frames)} keyframes, "
              f"{STEPS_PER_TRANSITION} steps each")

    with mujoco.viewer.launch_passive(model, data) as viewer:

        for tr in plan:
            for step in range(tr.steps):
                _pd(data, acts, tr.pose_at(step))
                for _ in range(N_SUBSTEPS):
                    mujoco.mj_step(model, data)
                viewer.sync()
                if not viewer.is_running():
                    return

        # Hold final pose
        final = plan[-1].dst if plan else home_pose
        while viewer.is_running():
            _pd(data, acts, final)
            for _ in range(N_SUBSTEPS):
                mujoco.mj_step(model, data)
            viewer.sync()


if __name__ == "__main__":
    main()
