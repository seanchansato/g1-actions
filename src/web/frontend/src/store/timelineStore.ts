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
import { timelineHistory } from "./history";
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
 * Put the selected frame's pose back on the robot — without touching the
 * playhead.
 *
 * The playhead is purely a scrub/playback cursor: nothing about *selection*
 * ever moves it. The robot, though, has to go back to showing the selected
 * frame after playback or a scrub, because the joint sliders edit that frame
 * and the delta capture patches into the pose currently on screen. Leaving a
 * playhead pose there makes the next tweak look like it landed on the wrong
 * frame.
 *
 * Called when playback stops, when a scrub ends and after structural edits.
 */
function showSelectedFrame(): void {
  const s = useTimelineStore.getState();
  if (s.readOnlyRecording || !s.selectedFrame) return;
  const idx = s.frames.findIndex((f) => f.id === s.selectedFrame);
  if (idx < 0) return;
  applyCtrl(s.frames[idx].ctrl);
}

/**
 * Re-sync the robot after an edit that changed the frame list or its timing.
 *
 * The playhead only ever gets *clamped* here: shortening the timeline can
 * strand it past the end, which is the sole reason an edit is allowed to move
 * it at all. With a frame selected the robot goes back to that frame; with no
 * selection there is nothing to protect, so the pose at the playhead is
 * recomputed (reordering and retiming change what that time means).
 */
function resyncAfterEdit(nextFrames: TimelineFrame[]): void {
  const s = useTimelineStore.getState();
  const total = totalDuration(nextFrames);
  if (s.playhead > total) useTimelineStore.setState({ playhead: total });
  const selected =
    s.selectedFrame !== null && nextFrames.some((f) => f.id === s.selectedFrame);
  if (selected) showSelectedFrame();
  else useTimelineStore.getState().applyPoseAt(useTimelineStore.getState().playhead);
}

// ── Undo / redo plumbing ───────────────────────────────────────────────────
//
// Every mutating action calls pushHistory() *after* its early-out guards and
// *before* its set(), so the stack only ever holds states that really existed.
// Restores go through restoreSnapshot(), which writes with a raw set() and so
// can't record itself.
//
// Read-only recording preview is a history boundary. While readOnlyRecording is
// set, undo/redo are disabled outright (buttons and shortcuts): preview doesn't
// touch `frames`, so there is nothing sensible for an undo to mean there, and
// letting one fire would silently rewrite the timeline hidden behind the
// preview. The stack itself is *not* cleared on enter/exit — every snapshot in
// it is an editable-mode state and stays valid — so leaving preview restores
// working undo. extractFromRecording is the one preview action that does mutate
// the timeline: it pushes the pre-extraction frames, so a single undo after an
// extraction gives the previous editable timeline back (and, since undo never
// restores readOnlyRecording, stays out of preview mode).

/** Snapshot the undoable slice of state under `key`'s coalescing rules. */
function pushHistory(key: string | null = null): void {
  const { frames, selectedFrame } = useTimelineStore.getState();
  timelineHistory.push({ frames, selectedFrame }, key);
  syncHistoryFlags();
}

function syncHistoryFlags(): void {
  useTimelineStore.setState({
    canUndo: timelineHistory.canUndo,
    canRedo: timelineHistory.canRedo,
  });
}

/** Drop all undo/redo state (new document / tests). */
export function clearTimelineHistory(): void {
  timelineHistory.clear();
  syncHistoryFlags();
}

// ── Keyframe clipboard ─────────────────────────────────────────────────────
//
// Deliberately *not* the system clipboard: navigator.clipboard is async,
// permission-gated and text-only, and a keyframe is 29 floats plus timing that
// no other app can use. This is an in-page buffer, so Ctrl+C in the studio
// never fights the browser's own copy of selected page text (the shortcut
// stands down when there is a text selection — see TimelineDock).
//
// The buffer holds everything but the id: identity is per-frame, so every
// paste mints a fresh one. `ctrl` is copied on the way in *and* on the way out,
// which is what keeps repeated pastes independent of each other and of the
// frame that was copied.

/** A copied keyframe: a frame minus its identity. */
type ClipboardFrame = Omit<TimelineFrame, "id">;

let clipboard: ClipboardFrame | null = null;

/** Empty the keyframe clipboard (new document / tests). */
export function clearTimelineClipboard(): void {
  clipboard = null;
  useTimelineStore.setState({ canPaste: false });
}

/**
 * Put a snapshot back on the store. The playhead is only clamped to the new
 * total — an undo is not a scrub, so it must not otherwise move. The restored
 * selection's pose goes to the robot through applyCtrl (which raises the
 * applyingPose flag), or the capture subscription would echo the restore
 * straight back into the frame it just rewound.
 */
function restoreSnapshot(snap: { frames: TimelineFrame[]; selectedFrame: string | null }): void {
  const total = totalDuration(snap.frames);
  const playhead = Math.max(0, Math.min(useTimelineStore.getState().playhead, total));
  useTimelineStore.setState({
    frames: snap.frames,
    selectedFrame: snap.selectedFrame,
    playhead,
    canUndo: timelineHistory.canUndo,
    canRedo: timelineHistory.canRedo,
  });
  const frame = snap.selectedFrame
    ? (snap.frames.find((f) => f.id === snap.selectedFrame) ?? null)
    : null;
  if (frame) applyCtrl(frame.ctrl);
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
  /** True when there is something to undo (and the studio is editable). */
  canUndo: boolean;
  canRedo: boolean;
  /**
   * True once a keyframe has been copied. Mirrors the module-level clipboard
   * as store state purely so the Paste button re-renders when it fills.
   */
  canPaste: boolean;

  // Frame editing
  setFrames: (frames: TimelineFrame[]) => void;
  addFrameFromPose: () => void;
  duplicateSelected: () => void;
  deleteSelected: () => void;
  /** Put the selected keyframe on the in-page clipboard (not undoable). */
  copySelected: () => void;
  /** Insert a copy of the clipboard keyframe after the selection. */
  pasteFrame: () => void;
  selectFrame: (id: string | null) => void;
  updateFrame: (id: string, patch: Partial<Omit<TimelineFrame, "id">>) => void;
  reorderFrame: (from: number, to: number) => void;
  /**
   * Fold a joint edit into the selected keyframe. `changedJointNames` are the
   * actuators the user actually moved — only those channels are touched.
   */
  captureIntoSelected: (changedJointNames: string[]) => void;
  clearTimeline: () => void;

  // Undo / redo (no-ops while a recording preview is open)
  undo: () => void;
  redo: () => void;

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
  canUndo: false,
  canRedo: false,
  canPaste: false,

  setFrames: (frames) => {
    pushHistory();
    set({
      frames,
      selectedFrame: frames.length ? frames[0].id : null,
      playhead: 0,
      playing: false,
      // A drag whose strip unmounts never gets its pointerup: clear the flag
      // on every timeline swap so capture can't stay wedged off.
      scrubbing: false,
      notice: null,
    });
  },

  addFrameFromPose: () => {
    const { joints, values } = useRobotStore.getState();
    if (!joints.length) return;
    pushHistory();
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
    // Selection moves to the new frame; the playhead stays where the user left
    // it. The robot already shows this pose — it was just captured from it.
    set({ frames: next, selectedFrame: frame.id });
  },

  duplicateSelected: () => {
    const { frames, selectedFrame } = get();
    const at = frames.findIndex((f) => f.id === selectedFrame);
    if (at < 0) return;
    pushHistory();
    const src = frames[at];
    const copy: TimelineFrame = {
      ...src,
      id: newFrameId(),
      label: `${src.label} copy`,
      ctrl: src.ctrl.slice(),
    };
    const next = [...frames];
    next.splice(at + 1, 0, copy);
    // The copy has the source's pose, which the robot is already showing.
    set({ frames: next, selectedFrame: copy.id });
  },

  deleteSelected: () => {
    const { frames, selectedFrame } = get();
    const at = frames.findIndex((f) => f.id === selectedFrame);
    if (at < 0) return;
    pushHistory();
    const next = frames.filter((f) => f.id !== selectedFrame);
    const nextSelected = next.length ? next[Math.min(at, next.length - 1)].id : null;
    set({ frames: next, selectedFrame: nextSelected });
    resyncAfterEdit(next);
  },

  copySelected: () => {
    const { frames, selectedFrame, readOnlyRecording } = get();
    if (readOnlyRecording) return;
    const src = frames.find((f) => f.id === selectedFrame);
    if (!src) return;
    // No pushHistory: copying changes nothing about the document, so it must
    // not land on the undo stack (Ctrl+C then Ctrl+Z has to undo whatever the
    // user did *before* the copy).
    clipboard = {
      label: src.label,
      ctrl: src.ctrl.slice(),
      duration_s: src.duration_s,
      easing: src.easing,
    };
    set({ canPaste: true });
  },

  pasteFrame: () => {
    const { frames, selectedFrame, readOnlyRecording } = get();
    if (readOnlyRecording || !clipboard) return;
    pushHistory();
    const at = frames.findIndex((f) => f.id === selectedFrame);
    // Same rule as + Keyframe and Duplicate: land after the selection so
    // building an action stays linear; append when nothing is selected.
    const insertAt = at >= 0 ? at + 1 : frames.length;
    const frame: TimelineFrame = {
      ...clipboard,
      id: newFrameId(),
      // A second slice(): the buffer keeps its own array, so pasting twice
      // gives two frames that share nothing with each other or with the
      // clipboard. Editing one later must not smear across the rest.
      ctrl: clipboard.ctrl.slice(),
    };
    const next = [...frames];
    next.splice(insertAt, 0, frame);
    set({ frames: next, selectedFrame: frame.id });
    // Unlike Duplicate — whose copy has the pose already on the robot — a paste
    // can bring in a pose from anywhere in the timeline, so the robot has to be
    // moved onto it. resyncAfterEdit does exactly that and, since pasting only
    // ever makes the timeline longer, leaves the playhead alone.
    resyncAfterEdit(next);
  },

  selectFrame: (id) => {
    const { frames } = get();
    set({ selectedFrame: id, playing: false });
    if (id === null) return;
    const idx = frames.findIndex((f) => f.id === id);
    if (idx < 0) return;
    // Load the pose for editing but leave the playhead where it is — clicking
    // a keyframe is selection, not a scrub (play still starts from the
    // playhead, not from the clicked frame).
    applyCtrl(frames[idx].ctrl);
  },

  updateFrame: (id, patch) => {
    const current = get().frames.find((f) => f.id === id);
    if (!current) return;
    // Edge-resizing a block streams one duration patch per pointer-move, so
    // those coalesce per frame; label/easing edits are discrete. A patch that
    // changes nothing (blur re-committing the same duration) records nothing.
    const changed = (Object.keys(patch) as (keyof typeof patch)[]).some((k) =>
      k === "duration_s"
        ? clampDuration(patch.duration_s as number) !== current.duration_s
        : patch[k] !== current[k],
    );
    if (changed) pushHistory(patch.duration_s !== undefined ? `duration:${id}` : null);

    const next = get().frames.map((f) => {
      if (f.id !== id) return f;
      const merged: TimelineFrame = { ...f, ...patch };
      if (patch.duration_s !== undefined) merged.duration_s = clampDuration(patch.duration_s);
      return merged;
    });
    set({ frames: next });
    if (patch.duration_s === undefined) return;

    // Retiming moves every frame after this one, so shrinking a duration can
    // strand the playhead past the end of the timeline. Clamping it back is the
    // only playhead move a resize makes: dragging an edge must not yank the
    // cursor onto the block being resized.
    const s = get();
    const total = totalDuration(next);
    if (s.playing || s.scrubbing) {
      if (s.playhead > total) set({ playhead: total });
      return;
    }
    resyncAfterEdit(next);
  },

  reorderFrame: (from, to) => {
    const { frames } = get();
    if (from === to || from < 0 || from >= frames.length) return;
    const clamped = Math.max(0, Math.min(frames.length - 1, to));
    if (clamped === from) return;
    pushHistory();
    const next = [...frames];
    const [moved] = next.splice(from, 1);
    next.splice(clamped, 0, moved);
    set({ frames: next });
    // Dragging a block around changes neither the total nor which pose is being
    // edited, so the playhead does not move. With nothing selected the pose at
    // the playhead still has to be recomputed — the order under it changed.
    resyncAfterEdit(next);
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

    // One history entry per drag: a slider or viewport joint drag lands here
    // many times a second, and they all coalesce under the same "capture" key.
    pushHistory("capture");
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

  clearTimeline: () => {
    pushHistory();
    set({
      frames: [],
      selectedFrame: null,
      playhead: 0,
      playing: false,
      scrubbing: false,
      notice: null,
    });
  },

  undo: () => {
    const s = get();
    if (s.readOnlyRecording) return; // preview is a history boundary
    const snap = timelineHistory.undo({ frames: s.frames, selectedFrame: s.selectedFrame });
    if (!snap) return;
    restoreSnapshot(snap);
  },

  redo: () => {
    const s = get();
    if (s.readOnlyRecording) return;
    const snap = timelineHistory.redo({ frames: s.frames, selectedFrame: s.selectedFrame });
    if (!snap) return;
    restoreSnapshot(snap);
  },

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
    // The playhead stays where playback left it.
    if (s.playing) showSelectedFrame();
  },

  togglePlay: () => get().setPlaying(!get().playing),

  setLooping: (looping) => set({ looping }),

  setScrubbing: (scrubbing) => {
    const was = get().scrubbing;
    set({ scrubbing });
    // Same story as pausing: a released scrub leaves a playhead pose on the
    // robot that isn't the selected frame's. The playhead itself stays put —
    // releasing a scrub is not a selection change.
    if (was && !scrubbing) showSelectedFrame();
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
    // The one preview action that rewrites the timeline: record the frames it
    // replaces so a single undo brings the previous editable timeline back.
    pushHistory();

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
