"""Handshake action driven by the depth camera.

Two modes, both built on `ik.handshake`:

  HandshakeAction         one camera measurement, then a fully-planned gesture.
                          Deterministic and safe to record as keyframes.
  TrackedHandshakeAction  keeps reading the camera while the arm reaches, so it
                          follows the person's hand instead of aiming at where
                          the hand was a couple of seconds ago.

Coordinate frame for target_pos: pelvis origin, X forward, Y left, Z up.

Reachable handshake zone (pelvis frame, metres — pelvis sits ~0.79 m up):
  X  0.22 – 0.40   in front of the robot
  Y  ±0.02 – ±0.25 to the side
  Z  -0.10 – 0.30  (~0.69 m → ~1.09 m above the floor)
"""

import os
import sys

import numpy as np

# Allow imports from src/ regardless of how main.py is invoked
_SRC = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
if _SRC not in sys.path:
    sys.path.insert(0, _SRC)

from actions.base import Action, PoseAction
from ik.handshake import HandshakeTracker, plan_handshake
from poses import HOME

# Fallback target when no camera and no explicit position is given: about where
# an average adult's hand ends up when they offer it.
_TEST_TARGET = {
    "right": np.array([0.42, -0.08, 0.14], dtype=float),
    "left":  np.array([0.42,  0.08, 0.14], dtype=float),
}


class HandshakeAction(Action):
    """
    Reach out, clasp, shake, and return to rest.

    Parameters
    ----------
    target_pos : array-like (3,) or None
        Hand position in the pelvis frame (metres).  When None and a camera is
        supplied, the camera waits for a handshake gesture.  When both are None
        a built-in test position is used.
    camera : perception.camera.DepthCamera or None
    side : 'auto' | 'left' | 'right'
        'auto' prefers the right arm and falls back to the left when the hand is
        on the robot's left.
    shakes : int
        Number of up-down strokes.
    timeout_s : float
        How long to wait for the gesture when scanning.
    """

    def __init__(self, target_pos=None, camera=None, side="auto", shakes=3,
                 timeout_s=10.0):
        if target_pos is None and camera is not None:
            target_pos = camera.scan_for_handshake(timeout_s=timeout_s)

        if target_pos is None:
            arm = "right" if side == "auto" else side
            target_pos = _TEST_TARGET[arm]
            print(f"[handshake] No hand detected — using test position "
                  f"(side={arm}): {target_pos}")

        self.plan = plan_handshake(np.asarray(target_pos, dtype=float),
                                   side=side, shakes=shakes, base_pose=HOME)
        self._action = PoseAction(self.plan.keyframes)

    @property
    def duration(self):
        return self._action.duration

    def update(self, t):
        return self._action.update(t)


class TrackedHandshakeAction(Action):
    """
    Closed-loop handshake: re-solves IK against the newest camera reading every
    control step.

    The camera is polled on a background thread (`DepthCamera.start_tracking`)
    because detection takes 20–40 ms and `update()` runs inside the physics
    loop.  Without a camera this degrades to a fixed target, which is still
    useful for checking the motion in simulation.

    `timeout_s` bounds the initial search: if nobody offers a hand the action
    ends with the arm at rest rather than hanging.
    """

    def __init__(self, camera=None, target_pos=None, side="auto", shakes=3,
                 timeout_s=12.0):
        self._camera = camera
        self._fixed_target = None
        self._timeout_s = timeout_s

        if camera is not None:
            camera.start_tracking("handshake")
        else:
            if target_pos is None:
                target_pos = _TEST_TARGET["right" if side == "auto" else side]
                print(f"[handshake] No camera — tracking a fixed test target "
                      f"{np.round(target_pos, 3)}")
            self._fixed_target = np.asarray(target_pos, dtype=float)

        self.tracker = HandshakeTracker(
            side="right" if side == "auto" else side,
            base_pose=HOME,
            shakes=shakes,
            auto_side=(side == "auto"),
        )
        self._last_t = 0.0
        self._last_state = None
        self._timed_out = False

    @property
    def duration(self):
        # Length is not known up front — the simulator keeps calling update()
        # until it reports None, and update() latches the arm at rest when the
        # state machine finishes.
        return None

    def _observe(self):
        if self._camera is None:
            return self._fixed_target
        pos, _age = self._camera.latest()
        return pos

    def update(self, t):
        dt = max(1e-3, t - self._last_t)
        self._last_t = t

        obs = self._observe()

        # Nobody showed up — give up rather than hold an arm out indefinitely.
        if (self.tracker.state == HandshakeTracker.SEARCH
                and obs is None and t > self._timeout_s):
            if not self._timed_out:
                print(f"[handshake] No hand offered within "
                      f"{self._timeout_s:.0f}s — giving up")
                self._timed_out = True
            return dict(HOME)

        pose = self.tracker.step(t, obs, dt=dt)

        if self.tracker.state != self._last_state:
            print(f"[handshake] {self.tracker.status()}")
            self._last_state = self.tracker.state
        return pose

    @property
    def finished(self):
        return self.tracker.finished or self._timed_out
