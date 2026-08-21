import { clamp } from "./math";
import type { JointMeta, JointValues } from "./types";

/**
 * Sign to apply when copying a joint value across the sagittal plane.
 *
 * The mirror plane is Y=0, so rotations about X (roll) and Z (yaw) flip sign
 * while rotations about Y (pitch) are preserved. This is derived from the joint
 * axis reported by /api/joints, never from a hardcoded joint-name list.
 */
export function mirrorSign(axis: [number, number, number]): 1 | -1 {
  const [ax, ay, az] = axis.map(Math.abs) as [number, number, number];
  // Dominant axis component wins; ties fall back to "keep".
  if (ay >= ax && ay >= az) return 1; // pitch
  return -1; // roll (X) or yaw (Z)
}

/** "right_shoulder_roll" -> "left_shoulder_roll" */
export function counterpartName(name: string): string | null {
  if (name.startsWith("right_")) return "left_" + name.slice("right_".length);
  if (name.startsWith("left_")) return "right_" + name.slice("left_".length);
  return null;
}

/**
 * Copy every right-arm joint value onto its left-arm counterpart, flipping the
 * sign per the joint axis and clamping to the *target* joint's range.
 * Returns only the changed entries.
 */
export function mirrorRightArmToLeft(
  joints: JointMeta[],
  values: JointValues,
  byName: Record<string, JointMeta>,
): JointValues {
  const out: JointValues = {};
  for (const src of joints) {
    if (src.group !== "right_arm") continue;
    const dstName = counterpartName(src.name);
    if (!dstName) continue;
    const dst = byName[dstName];
    if (!dst) continue;
    const v = (values[src.name] ?? 0) * mirrorSign(src.axis);
    out[dstName] = clamp(v, dst.range[0], dst.range[1]);
  }
  return out;
}
