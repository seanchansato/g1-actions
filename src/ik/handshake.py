"""Handshake planning on top of the arm IK.

Two entry points, both taking a hand position measured by the depth camera in
the pelvis frame (X forward, Y left, Z up):

`plan_handshake(...)`
    One-shot plan.  Solves the whole gesture up front and returns joint-space
    keyframes for `actions.base.PoseAction`.  Use when the target is measured
    once, before the arm starts moving.

`HandshakeTracker`
    Closed-loop version.  Re-solves every control step against the latest
    observation, so the arm follows the person's hand while reaching out and
    only commits to the grip once the target has settled.  Use with a live
    camera.

Geometry notes
--------------
The observation is the person's palm centre (see `perception.hand_detector`).
The clasp point is set `GRIP_APPROACH` metres back from it toward the robot: the
robot's palm should stop just short of the measured surface rather than drive
through it, and depth readings on a hand carry a centimetre or two of error.

The palm orientation was checked against `recordings/shake_hand.json`, a
handshake teleoperated on the real robot: throughout that recording the right
palm normal stays within a few degrees of +Y (facing across the body) while the
finger direction rocks ±30° up and down.  That is exactly the structure
reproduced here — a fixed clasp point with the hand pivoting about the palm
normal.
"""

import numpy as np

from .orientation import axis_angle, facing_frame, palm_normal
from .solver import (ArmIK, LEFT_LIMITS, RIGHT_LIMITS, clamp_to_reach,
                     joint_dict, shoulder_pos, solve_ik_pose)

# ── Geometry ──────────────────────────────────────────────────────────────────

# How far short of the detected palm the robot's palm stops, metres.
GRIP_APPROACH = 0.04

# Fraction of the way to the grip point where the "offer" pose sits — arm out
# and clearly inviting, elbow still bent.
OFFER_FRACTION = 0.62

# Safety envelope for the clasp point, pelvis frame (metres).  The pelvis is
# ~0.79 m above the floor, so z ∈ [-0.12, 0.32] is ~0.67–1.11 m AGL.
MIN_FORWARD = 0.18
Z_RANGE = (-0.12, 0.32)

# ── Shake motion ──────────────────────────────────────────────────────────────

# The teleoperated recording swings the finger direction roughly ±28°; 0.35 rad
# (20°) plus the small vertical bob reads clearly without straining the wrist.
SHAKE_ANGLE = 0.35      # rad the hand pivots about the palm normal, ±
SHAKE_RISE = 0.03       # m the clasp point bobs vertically, ±
SHAKE_PERIOD = 0.55     # s per up-down cycle

# ── Timing of the one-shot plan (seconds) ─────────────────────────────────────

T_OFFER = 1.2
T_GRIP = 2.2
T_SETTLE = 0.3          # pause after contact, before shaking
T_RELEASE = 0.8         # grip → offer on the way back
T_HOME = 1.0            # offer → HOME


def _sanitise(target, side):
    """Clamp a measured hand position into the safe, reachable envelope."""
    t = np.array(target, dtype=float)
    notes = []
    if t[0] < MIN_FORWARD:
        t[0] = MIN_FORWARD
        notes.append("pulled forward to safety limit")
    z = float(np.clip(t[2], *Z_RANGE))
    if z != t[2]:
        t[2] = z
        notes.append("height clamped")
    t, clamped = clamp_to_reach(t, side)
    if clamped:
        notes.append("beyond reach, projected onto reach sphere")
    return t, notes


def grip_point(hand_pos, side):
    """
    Clasp point for a palm detected at `hand_pos`: `GRIP_APPROACH` metres back
    along the line from the person's hand to the robot's shoulder, then clamped
    into the safe workspace.

    Returns (grip_pos, notes).
    """
    hand_pos = np.asarray(hand_pos, dtype=float)
    shoulder = shoulder_pos(side)
    toward_robot = shoulder - hand_pos
    dist = float(np.linalg.norm(toward_robot))
    if dist > 1e-6:
        hand_pos = hand_pos + toward_robot / dist * GRIP_APPROACH
    return _sanitise(hand_pos, side)


def choose_arm(target, preferred="right"):
    """
    Pick the arm to shake with.

    A handshake is right-to-right, and a person facing the robot offers their
    right hand near the robot's centreline, so the right arm is the default.
    Only switch to the left arm when the hand is clearly on the robot's left,
    where the right arm would have to reach across the body.
    """
    y = float(np.asarray(target, dtype=float)[1])
    if preferred == "right":
        return "left" if y > 0.08 else "right"
    return "right" if y < -0.08 else "left"


def handshake_orientation(grip_pos, side):
    """Hand orientation for gripping at `grip_pos`: fingers aimed from the
    shoulder at the clasp point, palm across the body, thumb up."""
    return facing_frame(shoulder_pos(side), grip_pos, side)


def shake_pose(grip_pos, R_grip, side, phase, angle=SHAKE_ANGLE):
    """
    Target (position, rotation) partway through the shake.

    `phase` ∈ [-1, 1] where -1 is the bottom of the stroke and +1 the top.  The
    hand pivots about its own palm normal so the clasp point barely moves — the
    small vertical offset just keeps the motion from looking mechanical.
    """
    axis = palm_normal(R_grip, side)
    R = axis_angle(axis, -phase * angle) @ R_grip
    pos = np.array(grip_pos, dtype=float) + np.array([0.0, 0.0, phase * SHAKE_RISE])
    return pos, R


class HandshakePlan:
    """Result of `plan_handshake`: keyframes plus what the solver had to say."""

    def __init__(self, keyframes, side, grip_pos, R_grip, worst):
        self.keyframes = keyframes
        self.side = side
        self.grip_pos = grip_pos
        self.R_grip = R_grip
        self.worst_pos_err = worst[0]
        self.worst_rot_err_deg = worst[1]
        self.notes = []

    @property
    def duration(self):
        return self.keyframes[-1][0]

    def summary(self):
        return (f"{self.side} arm, grip at "
                f"({self.grip_pos[0]:.2f}, {self.grip_pos[1]:+.2f}, {self.grip_pos[2]:.2f}) m, "
                f"worst IK error {self.worst_pos_err*100:.1f} cm / "
                f"{self.worst_rot_err_deg:.0f}°")


def plan_handshake(hand_pos, side="auto", shakes=3, base_pose=None,
                   shake_angle=SHAKE_ANGLE, verbose=True):
    """
    Solve a complete handshake toward a hand detected at `hand_pos`.

    hand_pos   : (3,) pelvis-frame position of the person's hand (metres).
    side       : 'auto' | 'left' | 'right'.  'auto' prefers the right arm and
                 falls back to the left if the right cannot reach the grip.
    shakes     : number of up-down strokes.
    base_pose  : dict of joint angles the arm starts and ends at (typically
                 poses.HOME); the solved arm joints are merged onto it.
    shake_angle: radians of pivot per stroke.

    Returns a HandshakePlan.
    """
    base_pose = {} if base_pose is None else dict(base_pose)

    candidates = ([choose_arm(hand_pos)] if side == "auto" else [side])
    if side == "auto":
        candidates.append("left" if candidates[0] == "right" else "right")

    best = None
    for arm in candidates:
        grip, notes = grip_point(hand_pos, arm)
        R_grip = handshake_orientation(grip, arm)
        q_grip, converged, info = solve_ik_pose(grip, R_grip, arm)
        if best is None or info["pos_err"] < best[3]["pos_err"]:
            best = (arm, grip, R_grip, info, q_grip, notes)
        if converged:
            break

    arm, grip, R_grip, info, q_grip, notes = best
    limits = LEFT_LIMITS if arm == "left" else RIGHT_LIMITS
    worst = [info["pos_err"], info["rot_err_deg"]]

    def _solve(pos, R, seed):
        q, _, i = solve_ik_pose(pos, R, arm, q0=seed, restarts=False)
        worst[0] = max(worst[0], i["pos_err"])
        worst[1] = max(worst[1], i["rot_err_deg"])
        return q

    # Offer pose: partway out along the shoulder→grip ray, same orientation, so
    # the hand is already presented palm-in before it meets the person's.
    shoulder = shoulder_pos(arm)
    offer_pos = shoulder + (grip - shoulder) * OFFER_FRACTION
    q_offer = _solve(offer_pos, R_grip, q_grip)

    def _pose(q):
        return {**base_pose, **joint_dict(np.clip(q, limits[:, 0], limits[:, 1]), arm)}

    keyframes = [(0.0, dict(base_pose)),
                 (T_OFFER, _pose(q_offer)),
                 (T_GRIP, _pose(q_grip)),
                 (T_GRIP + T_SETTLE, _pose(q_grip))]

    # Shake: up, down, back to neutral for each stroke.
    t = T_GRIP + T_SETTLE
    q_prev = q_grip
    for _ in range(max(0, int(shakes))):
        for phase in (1.0, -1.0):
            pos, R = shake_pose(grip, R_grip, arm, phase, shake_angle)
            q_prev = _solve(pos, R, q_prev)
            t += SHAKE_PERIOD / 2.0
            keyframes.append((t, _pose(q_prev)))
    t += SHAKE_PERIOD / 2.0
    keyframes.append((t, _pose(q_grip)))

    keyframes.append((t + T_RELEASE, _pose(q_offer)))
    keyframes.append((t + T_RELEASE + T_HOME, dict(base_pose)))

    plan = HandshakePlan(keyframes, arm, grip, R_grip, worst)
    plan.notes = notes
    if verbose:
        for n in notes:
            print(f"[handshake] target {n}")
        print(f"[handshake] {plan.summary()}")
    return plan


# ── Closed-loop handshake ─────────────────────────────────────────────────────

class HandshakeTracker:
    """
    Closed-loop handshake state machine.

    Call `step(t, observation)` once per control cycle with the latest measured
    hand position (or None when the detector has nothing) and apply the returned
    joint-angle dict.  The states are:

      SEARCH    arm at rest, waiting for a hand to appear
      REACH     hand extended to the offer pose, continuously re-aimed at the
                moving target
      GRIP      closing the last few centimetres onto the clasp point
      SHAKE     pivoting about the clasp point
      RETRACT   returning to rest
      DONE      finished

    The arm keeps following the target through REACH, which is the point of
    doing this closed-loop: the person is still moving their hand while the
    robot reaches, and a plan solved 2 seconds earlier aims at where the hand
    used to be.  Once the shake starts the clasp point is frozen, because the
    person's hand is by then holding the robot's and the detector is looking at
    two overlapping hands.
    """

    SEARCH, REACH, GRIP, SHAKE, RETRACT, DONE = (
        "SEARCH", "REACH", "GRIP", "SHAKE", "RETRACT", "DONE")

    def __init__(self, side="right", base_pose=None, shakes=3,
                 reach_time=1.4, grip_time=0.9, retract_time=1.4,
                 settle_tol=0.06, lost_timeout=1.5, stale_tol=0.3,
                 auto_side=True):
        self.base_pose = {} if base_pose is None else dict(base_pose)
        self.shakes = shakes
        self.reach_time = reach_time
        self.grip_time = grip_time
        self.retract_time = retract_time
        self.settle_tol = settle_tol        # m of target motion allowed to grip
        self.lost_timeout = lost_timeout    # s without a detection before abort
        self.stale_tol = stale_tol          # max age of the reading a grip commits to
        self.auto_side = auto_side

        self.side = side
        self.arm = ArmIK(side)
        self.state = self.SEARCH
        self.target = None                  # current clasp point
        self.R_target = None
        self.grip_pos = None                # frozen clasp point once gripping
        self._t_state = 0.0                 # time the current state started
        self._t_last_seen = None
        self._q_rest = None                 # arm pose at rest, set on first use
        self._blend = 0.0                   # 0 = rest pose, 1 = IK pose
        self._target_motion = 0.0           # recent target movement, metres

    # ── State helpers ─────────────────────────────────────────────────────────

    def _enter(self, state, t):
        self.state = state
        self._t_state = t

    def _rest_pose(self):
        return dict(self.base_pose)

    def _blended(self, t, q):
        """
        Cross-fade between the rest pose and the IK solution.

        The arm has to leave HOME smoothly, and HOME is not on the IK branch, so
        blending in joint space over `reach_time` avoids a snap on the first
        solved frame.
        """
        pose = joint_dict(q, self.side)
        if self._blend >= 1.0:
            return {**self.base_pose, **pose}
        a = self._blend
        return {**self.base_pose,
                **{k: (1.0 - a) * self.base_pose.get(k, 0.0) + a * v
                   for k, v in pose.items()}}

    # ── Main entry point ──────────────────────────────────────────────────────

    def step(self, t, observation, dt=1.0 / 60.0):
        """
        Advance one control cycle.

        t           : seconds since the action started.
        observation : (3,) measured hand position in the pelvis frame, or None.
        dt          : control period, used for joint rate limiting.

        Returns {joint_name: angle} for every joint this action commands.
        """
        if observation is not None:
            self._t_last_seen = t

        if self.state == self.SEARCH:
            if observation is None:
                return self._rest_pose()
            if self.auto_side:
                self.side = choose_arm(observation)
                if self.side != self.arm.side:
                    self.arm = ArmIK(self.side)
            self._update_target(observation)
            self._enter(self.REACH, t)

        elif self.state in (self.REACH, self.GRIP):
            # Lost the hand for too long — give up and go home rather than
            # holding an arm out at a target that no longer exists.
            if (self._t_last_seen is not None
                    and t - self._t_last_seen > self.lost_timeout):
                self._enter(self.RETRACT, t)
                self._q_rest = self.arm.q.copy()
            elif observation is not None:
                self._update_target(observation)

        if self.state == self.REACH:
            self._blend = min(1.0, (t - self._t_state) / self.reach_time)
            shoulder = shoulder_pos(self.side)
            goal = shoulder + (self.target - shoulder) * OFFER_FRACTION
            q = self.arm.track(goal, self.R_target, dt=dt)
            # Only commit to a clasp point on a fresh, settled reading — the
            # grip point is frozen from here on, so it must not be stale.
            fresh = (self._t_last_seen is not None
                     and t - self._t_last_seen < self.stale_tol)
            if (t - self._t_state >= self.reach_time
                    and self._settled() and fresh):
                self.grip_pos = self.target.copy()
                self._enter(self.GRIP, t)
            return self._blended(t, q)

        if self.state == self.GRIP:
            # Ease the last stretch onto the (now frozen) clasp point.
            a = min(1.0, (t - self._t_state) / self.grip_time)
            shoulder = shoulder_pos(self.side)
            start = shoulder + (self.grip_pos - shoulder) * OFFER_FRACTION
            goal = start + (self.grip_pos - start) * _ease(a)
            q = self.arm.track(goal, self.R_target, dt=dt)
            if a >= 1.0:
                self._enter(self.SHAKE, t)
            return self._blended(t, q)

        if self.state == self.SHAKE:
            elapsed = t - self._t_state
            total = self.shakes * SHAKE_PERIOD
            phase = np.sin(2.0 * np.pi * elapsed / SHAKE_PERIOD)
            pos, R = shake_pose(self.grip_pos, self.R_target, self.side, phase)
            q = self.arm.track(pos, R, dt=dt)
            if elapsed >= total:
                self._q_rest = self.arm.q.copy()
                self._enter(self.RETRACT, t)
            return self._blended(t, q)

        if self.state == self.RETRACT:
            a = min(1.0, (t - self._t_state) / self.retract_time)
            if a >= 1.0:
                self._enter(self.DONE, t)
                return self._rest_pose()
            # Joint-space fade back to rest — no IK needed on the way out.
            q_rest = self._q_rest if self._q_rest is not None else self.arm.q
            pose = joint_dict(q_rest, self.side)
            e = _ease(a)
            return {**self.base_pose,
                    **{k: (1.0 - e) * v + e * self.base_pose.get(k, 0.0)
                       for k, v in pose.items()}}

        return self._rest_pose()

    # ── Internals ─────────────────────────────────────────────────────────────

    def _update_target(self, observation):
        new_target, _ = grip_point(observation, self.side)
        if self.target is None:
            self.target = new_target
            self._target_motion = 0.0
        else:
            # Low-pass the measurement: hand detection is noisy at the 1–2 cm
            # level and the arm should not chase that.  How far the raw reading
            # sits from the filtered one is also the settling signal.
            self._target_motion = float(np.linalg.norm(new_target - self.target))
            self.target = 0.75 * self.target + 0.25 * new_target
        self.R_target = handshake_orientation(self.target, self.side)

    def _settled(self):
        """True when the filtered target has stopped moving much."""
        return self._target_motion < self.settle_tol

    @property
    def finished(self):
        return self.state == self.DONE

    def status(self):
        info = self.arm.info
        pos = self.target if self.target is not None else np.zeros(3)
        return (f"{self.state:<7} {self.side:<5} target "
                f"({pos[0]:.2f},{pos[1]:+.2f},{pos[2]:.2f}) "
                f"err {info['pos_err']*100:.1f}cm/{info['rot_err_deg']:.0f}deg")


def _ease(a):
    """Cosine ease-in-out on [0, 1]."""
    return (1.0 - np.cos(np.clip(a, 0.0, 1.0) * np.pi)) / 2.0
