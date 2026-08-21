/**
 * Pure keyframe-timeline math: layout, sampling, and v1/v2 document I/O.
 *
 * Everything here is dependency-free plain TS so the store, the timeline UI
 * and the validator all agree on the same numbers. Interpolation uses
 * ./easing.ts — the same table the Python side (src/easing.py) implements, so
 * the browser preview and a baked recording follow identical curves.
 */
import { DEFAULT_EASING, EASING_NAMES, easings, type EasingName } from "./easing";
import { clamp } from "./math";
import type { JointMeta, JointValues } from "./types";

export const MIN_DURATION_S = 0.1;
export const MAX_DURATION_S = 30;
/** Bounds on "extract N keyframes" — N frames are laid out as DOM blocks. */
export const MIN_EXTRACT_FRAMES = 2;
export const MAX_EXTRACT_FRAMES = 200;
/** v1 keyframe files carry no timing: every transition was 2 s (see src/bake.py). */
export const V1_DURATION_S = 2.0;
export const V1_EASING: EasingName = "smoothstep";

/** One editable keyframe. `duration_s` is the transition *into* this frame. */
export interface TimelineFrame {
  id: string;
  label: string;
  /** 29 values in canonical actuator order (GET /api/joints order). */
  ctrl: number[];
  duration_s: number;
  easing: EasingName;
}

// ── Documents on the wire ──────────────────────────────────────────────────
export interface KeyframeDocFrame {
  label?: string;
  ctrl: number[];
  duration_s?: number;
  easing?: string;
}

export interface KeyframeDoc {
  version?: number;
  joint_names: string[];
  frames: KeyframeDocFrame[];
}

export interface KeyframeListEntry {
  name: string;
  num_frames?: number;
  version?: number | null;
  warning?: string;
}

export interface RecordingListEntry {
  name: string;
  num_frames?: number;
  duration_s?: number | null;
  record_rate_hz?: number | null;
  joint_names_count?: number;
  warning?: string;
}

export interface RecordingFrame {
  t: number;
  q: number[];
}

export interface RecordingDoc {
  robot?: string;
  joint_names: string[];
  motor_indices?: number[];
  home_position?: number[];
  record_rate_hz?: number;
  num_frames?: number;
  duration_s?: number;
  hold_on_complete?: boolean;
  next_action?: string | null;
  frames: RecordingFrame[];
}

/** A recording loaded into the read-only preview lane. */
export interface LoadedRecording {
  name: string;
  joint_names: string[];
  frames: RecordingFrame[];
  duration_s: number;
  /** recording column k -> canonical joint index, or -1 when unknown. */
  columns: number[];
}

// ── Ids ────────────────────────────────────────────────────────────────────
let idCounter = 0;
export function newFrameId(): string {
  idCounter += 1;
  return `kf${idCounter}_${Date.now().toString(36)}`;
}

// ── Pose <-> ctrl conversion ───────────────────────────────────────────────
/** Joint metadata in canonical (actuator index) order. */
export function canonicalJoints(joints: JointMeta[]): JointMeta[] {
  return [...joints].sort((a, b) => a.index - b.index);
}

export function canonicalNames(joints: JointMeta[]): string[] {
  return canonicalJoints(joints).map((j) => j.name);
}

export function valuesToCtrl(values: JointValues, joints: JointMeta[]): number[] {
  return canonicalJoints(joints).map((j) => values[j.name] ?? 0);
}

export function ctrlToValues(ctrl: number[], joints: JointMeta[]): JointValues {
  const out: JointValues = {};
  canonicalJoints(joints).forEach((j, i) => {
    out[j.name] = clamp(ctrl[i] ?? 0, j.range[0], j.range[1]);
  });
  return out;
}

export function clampDuration(d: number): number {
  if (!Number.isFinite(d)) return V1_DURATION_S;
  return clamp(d, MIN_DURATION_S, MAX_DURATION_S);
}

export function isEasingName(v: unknown): v is EasingName {
  return typeof v === "string" && (EASING_NAMES as string[]).includes(v);
}

// ── Timing ─────────────────────────────────────────────────────────────────
/** Absolute time of each frame: cumulative sum of durations 0..i. */
export function frameTimes(frames: TimelineFrame[]): number[] {
  const out: number[] = [];
  let t = 0;
  for (const f of frames) {
    t += f.duration_s;
    out.push(t);
  }
  return out;
}

export function totalDuration(frames: TimelineFrame[]): number {
  let t = 0;
  for (const f of frames) t += f.duration_s;
  return t;
}

function lerpArr(a: number[], b: number[], alpha: number, n: number): number[] {
  const out = new Array<number>(n);
  for (let i = 0; i < n; i++) {
    const av = a[i] ?? 0;
    const bv = b[i] ?? 0;
    out[i] = av + (bv - av) * alpha;
  }
  return out;
}

/**
 * Pose at time t as a ctrl array.
 *
 * t = 0 is `homeCtrl`; frame i is reached at frameTimes()[i] and the segment
 * into it is eased by that frame's own easing — the v2 schema convention that
 * src/bake.py implements server-side.
 *
 * A non-finite t is treated as 0 rather than poisoning the whole ctrl array
 * with NaN (which would silently blank the robot).
 */
export function ctrlAt(frames: TimelineFrame[], homeCtrl: number[], t: number): number[] {
  const n = homeCtrl.length;
  if (!frames.length) return homeCtrl.slice();
  const at = Number.isFinite(t) ? t : 0;
  const times = frameTimes(frames);
  if (at <= 0) return homeCtrl.slice();
  const last = times[times.length - 1] ?? 0;
  if (at >= last) return frames[frames.length - 1].ctrl.slice();

  for (let i = 0; i < frames.length; i++) {
    const t1 = times[i];
    if (at > t1) continue;
    const t0 = i === 0 ? 0 : times[i - 1];
    const from = i === 0 ? homeCtrl : frames[i - 1].ctrl;
    const span = t1 - t0;
    if (span <= 0) return frames[i].ctrl.slice();
    const u = clamp((at - t0) / span, 0, 1);
    const alpha = easings[frames[i].easing](u);
    return lerpArr(from, frames[i].ctrl, alpha, n);
  }
  return frames[frames.length - 1].ctrl.slice();
}

/** Index of the transition that contains t (0-based frame index). */
export function activeTransition(frames: TimelineFrame[], t: number): number {
  const times = frameTimes(frames);
  for (let i = 0; i < times.length; i++) if (t <= times[i]) return i;
  return times.length - 1;
}

// ── Track layout ───────────────────────────────────────────────────────────
export interface BlockBox {
  x: number;
  w: number;
  t0: number;
  t1: number;
}

export interface TrackLayout {
  blocks: BlockBox[];
  width: number;
  pxPerSecond: number;
}

/**
 * Lay blocks out left to right. A block is `duration_s * pxPerSecond` wide but
 * never narrower than `minWidth`, so time -> x is piecewise linear rather than
 * a single scale; timeToX/xToTime below invert exactly this layout.
 */
export function trackLayout(
  frames: TimelineFrame[],
  pxPerSecond: number,
  minWidth: number,
): TrackLayout {
  const blocks: BlockBox[] = [];
  let x = 0;
  let t = 0;
  for (const f of frames) {
    const w = Math.max(minWidth, f.duration_s * pxPerSecond);
    blocks.push({ x, w, t0: t, t1: t + f.duration_s });
    x += w;
    t += f.duration_s;
  }
  return { blocks, width: x, pxPerSecond };
}

export function timeToX(layout: TrackLayout, t: number): number {
  const { blocks } = layout;
  if (!blocks.length) return 0;
  if (t <= 0) return 0;
  const lastBlock = blocks[blocks.length - 1];
  if (t >= lastBlock.t1) return layout.width;
  for (const b of blocks) {
    if (t > b.t1) continue;
    const span = b.t1 - b.t0;
    return b.x + (span > 0 ? ((t - b.t0) / span) * b.w : 0);
  }
  return layout.width;
}

export function xToTime(layout: TrackLayout, x: number): number {
  const { blocks } = layout;
  if (!blocks.length) return 0;
  if (x <= 0) return 0;
  const lastBlock = blocks[blocks.length - 1];
  if (x >= layout.width) return lastBlock.t1;
  for (const b of blocks) {
    if (x > b.x + b.w) continue;
    const frac = b.w > 0 ? (x - b.x) / b.w : 0;
    return b.t0 + frac * (b.t1 - b.t0);
  }
  return lastBlock.t1;
}

// ── Document -> timeline ───────────────────────────────────────────────────
/** What docToFrames made of a document — the caller has to report the losses. */
export interface DocLoadResult {
  frames: TimelineFrame[];
  /** joint_names entries that match no actuator on this robot. */
  unmappedCount: number;
  /** joint_names entries that did land on an actuator. */
  mappedCount: number;
  /** Values that had to be clamped into their joint's range. */
  clampedCount: number;
}

/**
 * Convert a v1 or v2 keyframe document into editable frames.
 *
 * Joints are matched by name, so a document that omits some channels (or lists
 * them in another order) still lands in the right slots; anything missing
 * holds its home-pose value. v1 frames (no duration_s/easing) default to
 * 2.0 s / smoothstep, matching src/bake.py.
 *
 * Unmapped columns and clamped values are counted rather than swallowed: a
 * document whose joint_names match nothing at all loads as a stack of identical
 * home poses, which looks like a successful load but is not one. Callers must
 * surface both counts (and refuse the load when mappedCount is 0).
 */
export function docToFrames(
  doc: KeyframeDoc,
  joints: JointMeta[],
  homeCtrl: number[],
): DocLoadResult {
  const canon = canonicalJoints(joints);
  const indexOf = new Map<string, number>();
  canon.forEach((j, i) => indexOf.set(j.name, i));
  const cols = (doc.joint_names ?? []).map((n) => indexOf.get(n) ?? -1);
  const unmappedCount = cols.filter((i) => i < 0).length;
  const mappedCount = cols.length - unmappedCount;
  let clampedCount = 0;

  const frames = (doc.frames ?? []).map((f, i) => {
    const ctrl = homeCtrl.slice();
    (f.ctrl ?? []).forEach((v, k) => {
      const idx = cols[k];
      if (idx >= 0 && Number.isFinite(v)) {
        const clamped = clamp(v, canon[idx].range[0], canon[idx].range[1]);
        if (clamped !== v) clampedCount += 1;
        ctrl[idx] = clamped;
      }
    });
    const rawDuration = typeof f.duration_s === "number" ? f.duration_s : V1_DURATION_S;
    return {
      id: newFrameId(),
      label: typeof f.label === "string" && f.label ? f.label : `frame ${i + 1}`,
      ctrl,
      duration_s: clampDuration(rawDuration > 0 ? rawDuration : V1_DURATION_S),
      easing: isEasingName(f.easing) ? f.easing : V1_EASING,
    };
  });

  return { frames, unmappedCount, mappedCount, clampedCount };
}

/**
 * Build the v2 document to save/bake.
 *
 * Joints in locked groups are forced to their STANDING_BASE value — the same
 * fallback the PD controller uses for channels an action leaves out — so what
 * the studio shows is what the robot gets.
 */
export function framesToDoc(
  frames: TimelineFrame[],
  joints: JointMeta[],
  baseCtrl: number[],
  lockedIndices: Set<number>,
): KeyframeDoc {
  const names = canonicalNames(joints);
  return {
    version: 2,
    joint_names: names,
    frames: frames.map((f) => ({
      label: f.label,
      duration_s: Math.round(f.duration_s * 1000) / 1000,
      easing: f.easing,
      ctrl: names.map((_, i) => (lockedIndices.has(i) ? (baseCtrl[i] ?? 0) : (f.ctrl[i] ?? 0))),
    })),
  };
}

/** Frame ctrl with locked groups pinned to STANDING_BASE — what export writes. */
export function effectiveCtrl(
  ctrl: number[],
  baseCtrl: number[],
  lockedIndices: Set<number>,
): number[] {
  if (!lockedIndices.size) return ctrl;
  return ctrl.map((v, i) => (lockedIndices.has(i) ? (baseCtrl[i] ?? 0) : v));
}

// ── Recordings ─────────────────────────────────────────────────────────────
export function loadRecording(
  name: string,
  doc: RecordingDoc,
  joints: JointMeta[],
): LoadedRecording {
  const canon = canonicalJoints(joints);
  const indexOf = new Map<string, number>();
  canon.forEach((j, i) => indexOf.set(j.name, i));
  const frames = (doc.frames ?? [])
    .filter((f) => Number.isFinite(f?.t) && Array.isArray(f?.q))
    .map((f) => ({ t: f.t, q: f.q }));
  const duration =
    typeof doc.duration_s === "number" && doc.duration_s > 0
      ? doc.duration_s
      : (frames[frames.length - 1]?.t ?? 0);
  return {
    name,
    joint_names: doc.joint_names ?? [],
    frames,
    duration_s: duration,
    columns: (doc.joint_names ?? []).map((n) => indexOf.get(n) ?? -1),
  };
}

/**
 * Sample a recording at time t. Recorded channels interpolate linearly between
 * the dense frames; every other joint holds its home-pose value.
 *
 * A non-finite t is treated as 0 (see ctrlAt).
 */
export function recordingCtrlAt(
  rec: LoadedRecording,
  homeCtrl: number[],
  t: number,
): number[] {
  const out = homeCtrl.slice();
  const frames = rec.frames;
  if (!frames.length) return out;
  const at = Number.isFinite(t) ? t : 0;

  let q: number[];
  if (at <= frames[0].t) {
    q = frames[0].q;
  } else if (at >= frames[frames.length - 1].t) {
    q = frames[frames.length - 1].q;
  } else {
    // Binary search for the segment containing t.
    let lo = 0;
    let hi = frames.length - 1;
    while (hi - lo > 1) {
      const mid = (lo + hi) >> 1;
      if (frames[mid].t <= at) lo = mid;
      else hi = mid;
    }
    const a = frames[lo];
    const b = frames[hi];
    const span = b.t - a.t;
    const u = span > 0 ? (at - a.t) / span : 0;
    q = a.q.map((v, k) => v + ((b.q[k] ?? v) - v) * u);
  }

  rec.columns.forEach((idx, k) => {
    if (idx >= 0 && Number.isFinite(q[k])) out[idx] = q[k];
  });
  return out;
}

export interface ExtractResult {
  frames: TimelineFrame[];
  /** Frames whose duration clampDuration() had to alter (timing no longer matches). */
  clampedCount: number;
}

/**
 * Sample a recording at n evenly spaced times into editable keyframes.
 *
 * Timing convention: frame 0 is a *lead-in* — the robot starts at the home pose,
 * not at the recording's first sample, so frame 0's duration_s is the transition
 * from home into that first sample. It gets the sample spacing so the action
 * eases out of home at the rate it moves afterwards, and it is extra time on top
 * of the recording. Frames 1..n-1 take the real gap between their sample times,
 * so the extracted timeline minus frame 0's lead-in is exactly as long as the
 * recording.
 *
 * `clampedCount` reports how many durations had to be pulled into
 * [MIN_DURATION_S, MAX_DURATION_S]: sample times are not clamped, so any
 * non-zero count means the timeline no longer plays at the recording's speed.
 */
export function extractKeyframes(
  rec: LoadedRecording,
  n: number,
  homeCtrl: number[],
): ExtractResult {
  const requested = Number.isFinite(n) ? Math.floor(n) : MIN_EXTRACT_FRAMES;
  const count = clamp(requested, MIN_EXTRACT_FRAMES, MAX_EXTRACT_FRAMES);
  const duration = rec.duration_s > 0 ? rec.duration_s : count - 1;
  const spacing = duration / (count - 1);
  const frames: TimelineFrame[] = [];
  let clampedCount = 0;
  let prevT = 0;
  for (let i = 0; i < count; i++) {
    const t = (duration * i) / (count - 1);
    const raw = i === 0 ? spacing : t - prevT;
    prevT = t;
    const duration_s = clampDuration(raw);
    if (Math.abs(duration_s - raw) > 1e-9) clampedCount += 1;
    frames.push({
      id: newFrameId(),
      label: `${rec.name}_${i + 1}`,
      ctrl: recordingCtrlAt(rec, homeCtrl, t),
      duration_s,
      easing: DEFAULT_EASING,
    });
  }
  return { frames, clampedCount };
}
