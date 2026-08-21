/**
 * Timeline sanity checks. Pure functions — no React, no store.
 *
 * Warnings are advisory only: they never block saving or baking, they just
 * tell you which transition is likely to snap a joint or which frame parks a
 * joint on its mechanical limit.
 */
import type { EasingName } from "./easing";
import { effectiveCtrl, type TimelineFrame } from "./keyframes";
import type { JointMeta } from "./types";

/**
 * Peak of each easing's derivative on [0, 1]:
 *   linear     d/dt t                  = 1
 *   smoothstep d/dt 3t^2-2t^3          = 1.5 at t = 0.5
 *   cosine     d/dt (1-cos(pi t))/2    = pi/2 at t = 0.5
 *   ease_in    d/dt t^2                = 2 at t = 1
 *   ease_out   d/dt 1-(1-t)^2          = 2 at t = 0
 */
export const MAX_SLOPE: Record<EasingName, number> = {
  linear: 1,
  smoothstep: 1.5,
  cosine: Math.PI / 2,
  ease_in: 2,
  ease_out: 2,
};

export const DEFAULT_VELOCITY_THRESHOLD = 2.0;
/** A frame counts as "at home" when every joint is within this of the home pose. */
export const HOME_TOLERANCE_RAD = 0.15;
/** How close to a range end counts as riding the limit. */
export const LIMIT_MARGIN_RAD = 0.02;

export type WarningKind = "velocity" | "start_home" | "end_home" | "limit";

export interface TimelineWarning {
  kind: WarningKind;
  /** Frame this warning belongs to, or -1 when it is timeline-wide. */
  frameIndex: number;
  joint: string;
  value: number;
  message: string;
}

export interface ValidateInput {
  frames: TimelineFrame[];
  joints: JointMeta[];
  /** Canonical-order home pose (STANDING_BASE overlaid with HOME). */
  homeCtrl: number[];
  /** Canonical-order STANDING_BASE — what locked groups export as. */
  baseCtrl: number[];
  lockedIndices: Set<number>;
  velocityThreshold: number;
}

function worstDelta(a: number[], b: number[]): { index: number; delta: number } {
  let index = -1;
  let delta = 0;
  const n = Math.max(a.length, b.length);
  for (let i = 0; i < n; i++) {
    const d = Math.abs((a[i] ?? 0) - (b[i] ?? 0));
    if (d > delta) {
      delta = d;
      index = i;
    }
  }
  return { index, delta };
}

/** All warnings for a timeline, in timeline order. */
export function validateTimeline(input: ValidateInput): TimelineWarning[] {
  const { frames, joints, homeCtrl, baseCtrl, lockedIndices, velocityThreshold } = input;
  const out: TimelineWarning[] = [];
  if (!frames.length || !joints.length) return out;

  const canon = [...joints].sort((a, b) => a.index - b.index);
  const nameAt = (i: number) => canon[i]?.name ?? `joint ${i}`;
  // Validate what actually ships: locked groups pinned to STANDING_BASE.
  const ctrls = frames.map((f) => effectiveCtrl(f.ctrl, baseCtrl, lockedIndices));

  // (a) Peak angular velocity per transition.
  for (let i = 0; i < frames.length; i++) {
    const from = i === 0 ? homeCtrl : ctrls[i - 1];
    const to = ctrls[i];
    const slope = MAX_SLOPE[frames[i].easing] ?? 1;
    const dur = frames[i].duration_s > 0 ? frames[i].duration_s : 1e-6;
    let worstIndex = -1;
    let worstPeak = 0;
    for (let j = 0; j < to.length; j++) {
      const peak = (slope * Math.abs((to[j] ?? 0) - (from[j] ?? 0))) / dur;
      if (peak > worstPeak) {
        worstPeak = peak;
        worstIndex = j;
      }
    }
    if (worstIndex >= 0 && worstPeak > velocityThreshold) {
      out.push({
        kind: "velocity",
        frameIndex: i,
        joint: nameAt(worstIndex),
        value: worstPeak,
        message:
          `Transition ${i + 1} (→ ${frames[i].label}) peaks at ` +
          `${worstPeak.toFixed(2)} rad/s on ${nameAt(worstIndex)} ` +
          `(${frames[i].easing}, ${frames[i].duration_s.toFixed(2)} s)`,
      });
    }
  }

  // (b) Start and end at rest — the README convention for a safe action.
  const first = worstDelta(ctrls[0], homeCtrl);
  if (first.index >= 0 && first.delta > HOME_TOLERANCE_RAD) {
    out.push({
      kind: "start_home",
      frameIndex: 0,
      joint: nameAt(first.index),
      value: first.delta,
      message:
        `First frame is ${first.delta.toFixed(2)} rad from the home pose ` +
        `(worst: ${nameAt(first.index)}) — actions should start at rest`,
    });
  }
  const lastIndex = frames.length - 1;
  const last = worstDelta(ctrls[lastIndex], homeCtrl);
  if (last.index >= 0 && last.delta > HOME_TOLERANCE_RAD) {
    out.push({
      kind: "end_home",
      frameIndex: lastIndex,
      joint: nameAt(last.index),
      value: last.delta,
      message:
        `Last frame is ${last.delta.toFixed(2)} rad from the home pose ` +
        `(worst: ${nameAt(last.index)}) — actions should end back at rest`,
    });
  }

  // (c) Joints parked on a mechanical limit.
  for (let i = 0; i < ctrls.length; i++) {
    for (let j = 0; j < canon.length; j++) {
      const meta = canon[j];
      const v = ctrls[i][j] ?? 0;
      const [lo, hi] = meta.range;
      const nearLo = v - lo <= LIMIT_MARGIN_RAD;
      const nearHi = hi - v <= LIMIT_MARGIN_RAD;
      if (!nearLo && !nearHi) continue;
      const edge = nearLo ? lo : hi;
      out.push({
        kind: "limit",
        frameIndex: i,
        joint: meta.name,
        value: Math.abs(v - edge),
        message:
          `${frames[i].label}: ${meta.name} is at its ${nearLo ? "lower" : "upper"} ` +
          `limit (${v.toFixed(3)} vs ${edge.toFixed(3)} rad)`,
      });
    }
  }

  // Timeline order, then a stable kind order inside a frame.
  const kindRank: Record<WarningKind, number> = {
    velocity: 0,
    start_home: 1,
    end_home: 1,
    limit: 2,
  };
  out.sort(
    (a, b) => a.frameIndex - b.frameIndex || kindRank[a.kind] - kindRank[b.kind],
  );
  return out;
}

/** frameIndex -> its warnings, for per-block badges. */
export function warningsByFrame(
  warnings: TimelineWarning[],
): Map<number, TimelineWarning[]> {
  const map = new Map<number, TimelineWarning[]>();
  for (const w of warnings) {
    const list = map.get(w.frameIndex);
    if (list) list.push(w);
    else map.set(w.frameIndex, [w]);
  }
  return map;
}
