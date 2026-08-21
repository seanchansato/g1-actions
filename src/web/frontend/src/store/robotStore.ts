import { create } from "zustand";
import { fetchJoints, fetchModelXml, fetchPoses } from "../lib/api";
import { clamp } from "../lib/math";
import { mirrorRightArmToLeft } from "../lib/mirror";
import { parseMjcf, type MjModel } from "../lib/mjcf";
import { BASE_POSE, basePoseValues, homePoseName, resolvePose } from "../lib/poses";
import type { JointGroup, JointMeta, JointValues, PoseMap } from "../lib/types";
import { withApplyingPose } from "./applyingPose";

export interface RobotState {
  /** Loading lifecycle. */
  status: "idle" | "loading" | "ready" | "error";
  error: string | null;

  /** Immutable model data, fetched once. */
  joints: JointMeta[];
  byName: Record<string, JointMeta>;
  /** MJCF joint name -> actuator (canonical) name. */
  jointNameToActuator: Record<string, string>;
  /** Body name -> actuator name of the joint that body owns. */
  bodyToActuator: Record<string, string>;
  poses: PoseMap;
  model: MjModel | null;
  timestep: number;

  /** Live editing state. */
  values: JointValues;
  selected: string | null;
  lockedGroups: Set<JointGroup>;
  /** True while a joint is being dragged in the viewport (disables orbit). */
  dragging: boolean;
  /**
   * Set while a recording is loaded for preview: the pose is driven by the
   * timeline and every editing entry point is inert.
   */
  readOnly: boolean;

  load: () => Promise<void>;
  setValue: (name: string, value: number) => void;
  nudge: (name: string, delta: number) => void;
  selectJoint: (name: string | null) => void;
  toggleLock: (group: JointGroup) => void;
  isLocked: (group: JointGroup) => boolean;
  isJointLocked: (name: string) => boolean;
  applyPose: (poseName: string) => void;
  /** applyPose semantics for an explicit value map (locks respected, clamped). */
  applyValues: (values: JointValues) => void;
  mirror: () => void;
  setDragging: (dragging: boolean) => void;
  setReadOnly: (readOnly: boolean) => void;
}

export const useRobotStore = create<RobotState>((set, get) => ({
  status: "idle",
  error: null,

  joints: [],
  byName: {},
  jointNameToActuator: {},
  bodyToActuator: {},
  poses: {},
  model: null,
  timestep: 0.001,

  values: {},
  selected: null,
  // Waist and legs start locked: these actions are arm gestures, and the PD
  // controller holds non-arm joints at STANDING_BASE on the robot anyway.
  lockedGroups: new Set<JointGroup>(["waist", "right_leg", "left_leg"]),
  dragging: false,
  readOnly: false,

  load: async () => {
    if (get().status === "loading" || get().status === "ready") return;
    set({ status: "loading", error: null });
    try {
      const [jointsRes, poses, xml] = await Promise.all([
        fetchJoints(),
        fetchPoses(),
        fetchModelXml(),
      ]);
      const joints = jointsRes.joints;
      const byName: Record<string, JointMeta> = {};
      const jointNameToActuator: Record<string, string> = {};
      const bodyToActuator: Record<string, string> = {};
      for (const j of joints) {
        byName[j.name] = j;
        jointNameToActuator[j.joint_name] = j.name;
        bodyToActuator[j.body] = j.name;
      }
      const model = parseMjcf(xml);
      // Initial pose: the resolved playback home (falls back to HOME overlay).
      const values = resolvePose(poses, homePoseName(poses), joints);
      set({
        status: "ready",
        joints,
        byName,
        jointNameToActuator,
        bodyToActuator,
        poses,
        model,
        timestep: jointsRes.timestep ?? 0.001,
        values,
      });
    } catch (e) {
      set({ status: "error", error: e instanceof Error ? e.message : String(e) });
    }
  },

  setValue: (name, value) => {
    const { byName, lockedGroups, values, readOnly } = get();
    if (readOnly) return;
    const meta = byName[name];
    if (!meta) return;
    if (lockedGroups.has(meta.group)) return;
    const next = clamp(Number.isFinite(value) ? value : 0, meta.range[0], meta.range[1]);
    if (values[name] === next) return;
    set({ values: { ...values, [name]: next } });
  },

  nudge: (name, delta) => {
    const { values, setValue } = get();
    setValue(name, (values[name] ?? 0) + delta);
  },

  selectJoint: (name) => set({ selected: name }),

  toggleLock: (group) => {
    const { lockedGroups, joints, poses, values, readOnly } = get();
    if (readOnly) return;
    const next = new Set(lockedGroups);
    let nextValues = values;
    if (next.has(group)) {
      next.delete(group);
    } else {
      next.add(group);
      // A locked group is pinned to STANDING_BASE — that is what the PD
      // controller falls back to for joints excluded from an action.
      const base = basePoseValues(poses, joints);
      nextValues = { ...values };
      for (const j of joints) {
        if (j.group === group) nextValues[j.name] = base[j.name];
      }
    }
    // Locking is an *export-time* substitution (framesToDoc pins locked groups
    // to STANDING_BASE); the pose change here is only how that is previewed.
    // Flag it so the timeline's capture subscription doesn't bake STANDING_BASE
    // into the selected keyframe — a lock toggle must never edit stored ctrl.
    withApplyingPose(() => set({ lockedGroups: next, values: nextValues }));
  },

  isLocked: (group) => get().lockedGroups.has(group),

  isJointLocked: (name) => {
    const meta = get().byName[name];
    return !!meta && get().lockedGroups.has(meta.group);
  },

  applyPose: (poseName) => {
    const { joints, poses, lockedGroups, values, readOnly } = get();
    if (readOnly || !joints.length) return;
    // "HOME" means the resolved playback home when the backend provides it.
    const effective = poseName === "HOME" ? homePoseName(poses) : poseName;
    const target = resolvePose(poses, effective, joints);
    const base = poseName === BASE_POSE ? target : basePoseValues(poses, joints);
    const next: JointValues = { ...values };
    for (const j of joints) {
      // Locked groups stay pinned to STANDING_BASE.
      next[j.name] = lockedGroups.has(j.group) ? base[j.name] : target[j.name];
    }
    set({ values: next });
  },

  /**
   * Drive every joint from an explicit map. Same rules as applyPose: locked
   * groups stay pinned to STANDING_BASE and values are clamped to range.
   * Not gated on readOnly — this is how the timeline plays a recording back.
   */
  applyValues: (incoming) => {
    const { joints, poses, lockedGroups, values } = get();
    if (!joints.length) return;
    const base = lockedGroups.size ? basePoseValues(poses, joints) : null;
    const next: JointValues = { ...values };
    let changed = false;
    for (const j of joints) {
      const raw =
        base && lockedGroups.has(j.group) ? base[j.name] : incoming[j.name];
      if (raw === undefined || !Number.isFinite(raw)) continue;
      const v = clamp(raw, j.range[0], j.range[1]);
      if (next[j.name] !== v) {
        next[j.name] = v;
        changed = true;
      }
    }
    if (changed) set({ values: next });
  },

  mirror: () => {
    const { joints, values, byName, lockedGroups, readOnly } = get();
    if (readOnly) return;
    const mirrored = mirrorRightArmToLeft(joints, values, byName);
    const next: JointValues = { ...values };
    for (const [name, v] of Object.entries(mirrored)) {
      const meta = byName[name];
      if (!meta || lockedGroups.has(meta.group)) continue;
      next[name] = v;
    }
    set({ values: next });
  },

  setDragging: (dragging) => set({ dragging }),

  setReadOnly: (readOnly) => set({ readOnly, dragging: false }),
}));

/** Non-reactive read, for use inside useFrame. */
export const getJointValue = (name: string): number =>
  useRobotStore.getState().values[name] ?? 0;
