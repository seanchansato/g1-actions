/** Canonical joint group ids, as reported by GET /api/joints. */
export type JointGroup = "right_arm" | "left_arm" | "waist" | "right_leg" | "left_leg";

/** Display order for the joint panel (arms first — they are what gets posed most). */
export const GROUP_ORDER: JointGroup[] = ["right_arm", "left_arm", "waist", "right_leg", "left_leg"];

export const GROUP_LABELS: Record<JointGroup, string> = {
  right_arm: "Right Arm",
  left_arm: "Left Arm",
  waist: "Waist",
  right_leg: "Right Leg",
  left_leg: "Left Leg",
};

/** Groups that start expanded in the panel. */
export const DEFAULT_EXPANDED: JointGroup[] = ["right_arm", "left_arm"];

/** One entry of GET /api/joints. `name` (the actuator name) is the canonical id. */
export interface JointMeta {
  name: string;
  joint_name: string;
  index: number;
  range: [number, number];
  axis: [number, number, number];
  body: string;
  group: JointGroup;
}

export interface JointsResponse {
  timestep: number;
  joints: JointMeta[];
}

/** poseName -> { actuatorName: radians } */
export type PoseMap = Record<string, Record<string, number>>;

/** actuatorName -> radians */
export type JointValues = Record<string, number>;
