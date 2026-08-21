import { clamp } from "./math";
import type { JointMeta, JointValues, PoseMap } from "./types";

export const BASE_POSE = "STANDING_BASE";

/**
 * Resolve a named pose to a full 29-joint value map.
 *
 * Partial poses (HOME has only 17 keys) are overlaid on STANDING_BASE, which is
 * how the sim seeds the robot: STANDING_BASE first, then the pose on top.
 * Anything still missing falls back to 0. Every value is clamped to its range.
 */
export function resolvePose(
  poses: PoseMap,
  poseName: string,
  joints: JointMeta[],
): JointValues {
  const base = poses[BASE_POSE] ?? {};
  const overlay = poses[poseName] ?? {};
  const out: JointValues = {};
  for (const j of joints) {
    const v = overlay[j.name] ?? base[j.name] ?? 0;
    out[j.name] = clamp(v, j.range[0], j.range[1]);
  }
  return out;
}

/**
 * Name of the home pose to use for previews and t=0.
 *
 * PLAYBACK_HOME is the server-resolved pose playback and bake actually start
 * from (STANDING_BASE + HOME + the keyframes/home.json right-arm calibration);
 * fall back to HOME for older backends without it.
 */
export function homePoseName(poses: PoseMap): string {
  return "PLAYBACK_HOME" in poses ? "PLAYBACK_HOME" : "HOME";
}

/** Values of the base standing pose only, used when a group is locked. */
export function basePoseValues(poses: PoseMap, joints: JointMeta[]): JointValues {
  return resolvePose(poses, BASE_POSE, joints);
}
