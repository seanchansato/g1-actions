import { useMemo } from "react";
import { canonicalJoints, valuesToCtrl } from "../lib/keyframes";
import { BASE_POSE, homePoseName, resolvePose } from "../lib/poses";
import type { JointMeta } from "../lib/types";
import { useRobotStore } from "./robotStore";

export interface PoseContext {
  /** Joints in canonical actuator order. */
  canon: JointMeta[];
  /** Canonical actuator names — the joint_names an exported document carries. */
  names: string[];
  /** t = 0 pose for the timeline: STANDING_BASE ⊕ HOME. */
  homeCtrl: number[];
  /** STANDING_BASE — the value locked groups are pinned/exported to. */
  baseCtrl: number[];
  /** Canonical indices belonging to a locked group. */
  lockedIndices: Set<number>;
}

/**
 * Memoised canonical-order view of the robot model. Everything downstream
 * (timeline, validation, export) indexes joints the same way as
 * GET /api/joints, so ctrl arrays are interchangeable.
 */
export function usePoseContext(): PoseContext {
  const joints = useRobotStore((s) => s.joints);
  const poses = useRobotStore((s) => s.poses);
  const lockedGroups = useRobotStore((s) => s.lockedGroups);

  return useMemo(() => {
    const canon = canonicalJoints(joints);
    const names = canon.map((j) => j.name);
    const homeCtrl = joints.length
      ? valuesToCtrl(resolvePose(poses, homePoseName(poses), joints), joints)
      : [];
    const baseCtrl = joints.length
      ? valuesToCtrl(resolvePose(poses, BASE_POSE, joints), joints)
      : [];
    const lockedIndices = new Set<number>();
    canon.forEach((j, i) => {
      if (lockedGroups.has(j.group)) lockedIndices.add(i);
    });
    return { canon, names, homeCtrl, baseCtrl, lockedIndices };
  }, [joints, poses, lockedGroups]);
}
