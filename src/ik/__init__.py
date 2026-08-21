"""Arm kinematics for the Unitree G1 29-DOF.

    from ik import solve_ik_pose, handshake_frame, plan_handshake

Modules
-------
solver       forward kinematics, Jacobians, position IK, 6-DOF pose IK, ArmIK
orientation  hand-frame conventions and named target orientations
handshake    handshake planner (one-shot keyframes and closed-loop tracker)
validate     self-checks against MuJoCo — `python -m ik.validate`
"""

from .orientation import (PALM_FORWARD, axis_angle, facing_frame, finger_dir,
                          hand_frame, handshake_frame, orientation_error_deg,
                          palm_normal, thumb_dir)
from .solver import (ArmIK, LEFT_JOINTS, LEFT_LIMITS, MAX_REACH, REACH_MARGIN,
                     RIGHT_JOINTS, RIGHT_LIMITS, clamp_to_reach, fk, fk_full,
                     joint_dict, shoulder_pos, solve_ik, solve_ik_pose,
                     torso_frame, wrist_for_orientation, wrist_for_palm_forward)
from .handshake import (GRIP_APPROACH, HandshakePlan, HandshakeTracker,
                        choose_arm, grip_point, handshake_orientation,
                        plan_handshake, shake_pose)

__all__ = [
    # orientation
    "PALM_FORWARD", "axis_angle", "facing_frame", "finger_dir", "hand_frame",
    "handshake_frame", "orientation_error_deg", "palm_normal", "thumb_dir",
    # solver
    "ArmIK", "LEFT_JOINTS", "LEFT_LIMITS", "MAX_REACH", "REACH_MARGIN",
    "RIGHT_JOINTS", "RIGHT_LIMITS", "clamp_to_reach", "fk", "fk_full",
    "joint_dict", "shoulder_pos", "solve_ik", "solve_ik_pose", "torso_frame",
    "wrist_for_orientation", "wrist_for_palm_forward",
    # handshake
    "GRIP_APPROACH", "HandshakePlan", "HandshakeTracker", "choose_arm",
    "grip_point", "handshake_orientation", "plan_handshake", "shake_pose",
]
