import { create } from "zustand";
import { DEFAULT_EASING } from "../lib/easing";
import {
  MAX_DURATION_S,
  MAX_EXTRACT_FRAMES,
  MIN_DURATION_S,
  MIN_EXTRACT_FRAMES,
  canonicalJoints,
  clampDuration,
  ctrlAt,
  ctrlToValues,
  extractKeyframes,
  frameTimes,
  loadRecording,
  newFrameId,
  recordingCtrlAt,
  totalDuration,
  valuesToCtrl,
  type LoadedRecording,
  type RecordingDoc,
  type TimelineFrame,
} from "../lib/keyframes";
import { clamp } from "../lib/math";
import { BASE_POSE, homePoseName, resolvePose } from "../lib/poses";
import { DEFAULT_VELOCITY_THRESHOLD } from "../lib/validate";
import { withApplyingPose } from "./applyingPose";
import { useRobotStore } from "./robotStore";

export { isApplyingPose } from "./applyingPose";

// ── Canonical pose helpers (read straight off the robot store) ─────────────
/** The pose the timeline starts from at t = 0: STANDING_BASE ⊕ HOME. */
export function homeCtrlNow(): number[] {
  const { poses, joints } = useRobotStore.getState();
  if (!joints.length) return [];
  return valuesToCtrl(resolvePose(poses, homePoseName(poses), joints), joints);
}

/** STANDING_BASE as a ctrl array — the value locked groups export as. */
export function baseCtrlNow(): number[] {
  const { poses, joints } = useRobotStore.getState();
  if (!joints.length) return [];
  return valuesToCtrl(resolvePose(poses, BASE_POSE, joints), joints);
}

/**
 * Write a pose to the robot as the *timeline*, not as a user edit: the
 * "edit joints -> update selected keyframe" subscription checks the
 * applyingPose flag so playback and block selection never write themselves
 * back into a frame.
 */
function applyCtrl(ctrl: number[]): void {
  const { joints, applyValues } = useRobotStore.getState();
  if (!joints.length || !ctrl.length) return;
  withApplyingPose(() => applyValues(ctrlToValues(ctrl, joints)));
}

/**
 * Park the playhead on the selected frame and put its pose on the robot.
 *
 * Called when playback stops and when a scrub ends: otherwise the robot is left
 * showing the playhead pose while the *selected* frame is what the joint
 * sliders edit, so the next tweak looks like it lands on the wrong pose.
 * Snapping back makes "what you see" and "what you are editing" the same frame,
 * which is also the base the delta capture patches into.
 */
function snapToSelectedFrame(): void {
  const s = useTimelineStore.getState();
  if (s.readOnlyRecording || !s.selectedFrame) return;
  const idx = s.frames.findIndex((f) => f.id === s.selectedFrame);
  if (idx < 0) return;
  useTimelineStore.setState({ playhead: frameTimes(s.frames)[idx] ?? 0 });
  applyCtrl(s.frames[idx].ctrl);
}

export interface TimelineState {
  frames: TimelineFrame[];
  /** id of the selected frame, or null. */
  selectedFrame: string | null;
  /** Playhead position in seconds. */
  playhead: number;
  playing: boolean;
  looping: boolean;
  /** True while the playhead is being dragged. */
  scrubbing: boolean;
  /** Non-null puts the studio in read-only recording preview. */
  readOnlyRecording: LoadedRecording | null;
  /** rad/s ceiling used by the velocity warning. */
  velocityThreshold: number;
  /**
   * Last thing the store silently did to the user's data (extraction clamps,
   * mostly). Surfaced by ActionPanel; cleared whenever the timeline is replaced.
   */
  notice: string | null;

  // Frame editing
  setFrames: (frames: TimelineFrame[]) => void;
  addFrameFromPose: () => void;
  duplicateSelected: () => void;
  deleteSelected: () => void;
  selectFrame: (id: string | null) => void;
  updateFrame: (id: string, patch: Partial<Omit<TimelineFrame, "id">>) => void;
  reorderFrame: (from: number, to: number) => void;
  /**
   * Fold a joint edit into the selected keyframe. `changedJointNames` are the
   * actuators the user actually moved — only those channels are touched.
   */
  captureIntoSelected: (changedJointNames: string[]) => void;
  clearTimeline: () => void;

  // Playback
  setPlayhead: (t: number, applyToRobot?: boolean) => void;
  setPlaying: (playing: boolean) => void;
  togglePlay: () => void;
  setLooping: (looping: boolean) => void;
  setScrubbing: (scrubbing: boolean) => void;
  applyPoseAt: (t: number) => void;

  // Recording preview
  loadRecordingDoc: (name: string, doc: RecordingDoc) => void;
  exitRecording: () => void;
  extractFromRecording: (n: number) => void;

  setVelocityThreshold: (v: number) => void;
  setNotice: (notice: string | null) => void;
}

/** Total timeline length in seconds (or the recording's when previewing one). */
export function timelineDuration(s: TimelineState): number {
  if (s.readOnlyRecording) return s.readOnlyRecording.duration_s;
  return totalDuration(s.frames);
}

export const useTimelineStore = create<TimelineState>((set, get) => ({
  frames: [],
  selectedFrame: null,
  playhead: 0,
  playing: false,
  looping: false,
  scrubbing: false,
  readOnlyRecording: null,
  velocityThreshold: DEFAULT_VELOCITY_THRESHOLD,
  notice: null,

  setFrames: (frames) =>
    set({
      frames,
      selectedFrame: frames.length ? frames[0].id : null,
      playhead: 0,
      playing: false,
      // A drag whose strip unmounts never gets its pointerup: clear the flag
      // on every timeline swap so capture can't stay wedged off.
      scrubbing: false,
      notice: null,
    }),

  addFrameFromPose: () => {
    const { joints, values } = useRobotStore.getState();
    if (!joints.length) return;
    const { frames, selectedFrame } = get();
    const at = frames.findIndex((f) => f.id === selectedFrame);
    // Insert after the selection so building an action stays linear.
    const insertAt = at >= 0 ? at + 1 : frames.length;
    const frame: TimelineFrame = {
      id: newFrameId(),
      label: `frame ${frames.length + 1}`,
      ctrl: valuesToCtrl(values, joints),
      duration_s: 1.5,
      easing: DEFAULT_EASING,
    };
    const next = [...frames];
    next.splice(insertAt, 0, frame);
    set({ frames: next, selectedFrame: frame.id });
    get().setPlayhead(frameTimes(next)[insertAt] ?? 0, false);
  },

  duplicateSelected: () => {
    const { frames, selectedFrame } = get();
    const at = frames.findIndex((f) => f.id === selectedFrame);
    if (at < 0) return;
    const src = frames[at];
    const copy: TimelineFrame = {
      ...src,
      id: newFrameId(),
      label: `${src.label} copy`,
      ctrl: src.ctrl.slice(),
    };
    const next = [...frames];
    next.splice(at + 1, 0, copy);
    set({ frames: next, selectedFrame: copy.id });
    get().setPlayhead(frameTimes(next)[at + 1] ?? 0, false);
  },

  deleteSelected: () => {
    const { frames, selectedFrame } = get();
    const at = frames.findIndex((f) => f.id === selectedFrame);
    if (at < 0) return;
    const next = frames.filter((f) => f.id !== selectedFrame);
    const nextSelected = next.length ? next[Math.min(at, next.length - 1)].id : null;
    set({ frames: next, selectedFrame: nextSelected });
    const times = frameTimes(next);
    const idx = next.findIndex((f) => f.id === nextSelected);
    get().setPlayhead(idx >= 0 ? (times[idx] ?? 0) : 0, true);
  },

  selectFrame: (id) => {
    const { frames } = get();
    set({ selectedFrame: id, playing: false });
    if (id === null) return;
    const idx = frames.findIndex((f) => f.id === id);
    if (idx < 0) return;
    set({ playhead: frameTimes(frames)[idx] ?? 0 });
    applyCtrl(frames[idx].ctrl);
  },

  updateFrame: (id, patch) => {
    const next = get().frames.map((f) => {
      if (f.id !== id) return f;
      const merged: TimelineFrame = { ...f, ...patch };
      if (patch.duration_s !== undefined) merged.duration_s = clampDuration(patch.duration_s);
      return merged;
    });
    set({ frames: next });
    if (patch.duration_s === undefined) return;

    // Retiming moves every frame after this one, so the playhead has to follow.
    // Shrinking durations can otherwise strand it past the end of the timeline.
    const s = get();
    const total = totalDuration(next);
    if (s.playing || s.scrubbing) {
      if (s.playhead > total) set({ playhead: total });
      return;
    }
    const selIdx = s.selectedFrame ? next.findIndex((f) => f.id === s.selectedFrame) : -1;
    // Stay parked on the selected frame (its time just moved) rather than
    // letting the robot drift mid-transition while a block is being resized.
    const target =
      selIdx >= 0 ? (frameTimes(next)[selIdx] ?? 0) : Math.min(s.playhead, total);
    get().setPlayhead(target, true);
  },

  reorderFrame: (from, to) => {
    const { frames, selectedFrame } = get();
    if (from === to || from < 0 || from >= frames.length) return;
    const clamped = Math.max(0, Math.min(frames.length - 1, to));
    if (clamped === from) return;
    const next = [...frames];
    const [moved] = next.splice(from, 1);
    next.splice(clamped, 0, moved);
    set({ frames: next });
    // Follow the *selected* frame — dragging a block around doesn't change
    // which pose is being edited. With nothing selected the playhead stays put
    // (the total is unchanged) but the pose there has to be recomputed.
    const selIdx = selectedFrame ? next.findIndex((f) => f.id === selectedFrame) : -1;
    get().setPlayhead(selIdx >= 0 ? (frameTimes(next)[selIdx] ?? 0) : get().playhead, true);
  },

  captureIntoSelected: (changedJointNames) => {
    const { selectedFrame, frames, playing, scrubbing, readOnlyRecording } = get();
    if (!selectedFrame || playing || scrubbing || readOnlyRecording) return;
    if (!changedJointNames.length) return;
    const { joints, values, byName, lockedGroups, readOnly } = useRobotStore.getState();
    if (!joints.length || readOnly) return;

    // Patch only the channels the user actually moved. A full snapshot would
    // splat whatever the robot happens to be showing (a playhead pose left over
    // from playback or a scrub) across all 29 channels of the frame.
    const canon = canonicalJoints(joints);
    const indexOf = new Map<string, number>();
    canon.forEach((j, i) => indexOf.set(j.name, i));
    const patch = new Map<number, number>();
    for (const name of changedJointNames) {
      const meta = byName[name];
      // Locked groups are pinned to STANDING_BASE for display only — never
      // let that substitution reach stored ctrl.
      if (!meta || lockedGroups.has(meta.group)) continue;
      const idx = indexOf.get(name);
      const v = values[name];
      if (idx === undefined || !Number.isFinite(v)) continue;
      patch.set(idx, v);
    }
    if (!patch.size) return;

    set({
      frames: frames.map((f) => {
        if (f.id !== selectedFrame) return f;
        const ctrl = canon.map((_, i) => f.ctrl[i] ?? 0);
        patch.forEach((v, i) => {
          ctrl[i] = v;
        });
        return { ...f, ctrl };
      }),
    });
  },

  clearTimeline: () =>
    set({
      frames: [],
      selectedFrame: null,
      playhead: 0,
      playing: false,
      scrubbing: false,
      notice: null,
    }),

  setPlayhead: (t, applyToRobot = true) => {
    const s = get();
    const total = timelineDuration(s);
    const clamped = Math.max(0, Math.min(total, Number.isFinite(t) ? t : 0));
    set({ playhead: clamped });
    if (applyToRobot) s.applyPoseAt(clamped);
  },

  applyPoseAt: (t) => {
    const s = get();
    const home = homeCtrlNow();
    if (!home.length) return;
    if (s.readOnlyRecording) {
      applyCtrl(recordingCtrlAt(s.readOnlyRecording, home, t));
      return;
    }
    applyCtrl(ctrlAt(s.frames, home, t));
  },

  setPlaying: (playing) => {
    const s = get();
    if (playing) {
      const total = timelineDuration(s);
      if (total <= 0) return;
      // Restart from the top when parked at the end.
      if (s.playhead >= total - 1e-6) set({ playhead: 0 });
      set({ playing: true });
      return;
    }
    set({ playing: false });
    // Stopping leaves the robot on the last played pose; put the selected
    // frame back on it so edits are seen (and captured) against that frame.
    if (s.playing) snapToSelectedFrame();
  },

  togglePlay: () => get().setPlaying(!get().playing),

  setLooping: (looping) => set({ looping }),

  setScrubbing: (scrubbing) => {
    const was = get().scrubbing;
    set({ scrubbing });
    // Same story as pausing: a released scrub leaves a playhead pose on the
    // robot that isn't the selected frame's.
    if (was && !scrubbing) snapToSelectedFrame();
  },

  loadRecordingDoc: (name, doc) => {
    const { joints, setReadOnly } = useRobotStore.getState();
    const rec = loadRecording(name, doc, joints);
    set({
      readOnlyRecording: rec,
      playing: false,
      scrubbing: false,
      playhead: 0,
      selectedFrame: null,
      notice: null,
    });
    setReadOnly(true);
    get().applyPoseAt(0);
  },

  exitRecording: () => {
    useRobotStore.getState().setReadOnly(false);
    set({
      readOnlyRecording: null,
      playing: false,
      scrubbing: false,
      playhead: 0,
      notice: null,
    });
    const home = homeCtrlNow();
    if (home.length) applyCtrl(home);
  },

  extractFromRecording: (n) => {
    const rec = get().readOnlyRecording;
    if (!rec) return;
    const home = homeCtrlNow();
    // Hard guard: N frames become N DOM blocks, and a typed 200000 froze the
    // tab. extractKeyframes clamps too — this is the store's own floor/ceiling.
    const requested = Number.isFinite(n) ? Math.floor(n) : MIN_EXTRACT_FRAMES;
    const count = clamp(requested, MIN_EXTRACT_FRAMES, MAX_EXTRACT_FRAMES);
    const { frames, clampedCount } = extractKeyframes(rec, count, home);

    const notes: string[] = [];
    if (count !== requested) {
      notes.push(
        `extract count ${requested} clamped to ${count} ` +
          `(${MIN_EXTRACT_FRAMES}–${MAX_EXTRACT_FRAMES} keyframes)`,
      );
    }
    if (clampedCount > 0) {
      notes.push(
        `${clampedCount} frame duration(s) clamped to ` +
          `[${MIN_DURATION_S}, ${MAX_DURATION_S}] s — timing no longer matches the recording`,
      );
    }

    useRobotStore.getState().setReadOnly(false);
    set({
      readOnlyRecording: null,
      frames,
      selectedFrame: frames.length ? frames[0].id : null,
      playing: false,
      scrubbing: false,
      notice: notes.length ? notes.join("; ") : null,
    });
    // Frame 0 sits at its own (lead-in) duration, not at t = 0 — t = 0 is the
    // home pose. Go through setPlayhead so time and pose agree.
    get().setPlayhead(frames.length ? frames[0].duration_s : 0, true);
  },

  setVelocityThreshold: (v) =>
    set({ velocityThreshold: Number.isFinite(v) && v > 0 ? v : DEFAULT_VELOCITY_THRESHOLD }),

  setNotice: (notice) => set({ notice }),
}));
