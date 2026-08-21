/**
 * Interpolation easings for keyframe playback.
 * These formulas intentionally mirror the Python side (stage 4 consumes them).
 */
export type EasingName = "smoothstep" | "linear" | "ease_in" | "ease_out" | "cosine";

export type EasingFn = (t: number) => number;

export const easings: Record<EasingName, EasingFn> = {
  linear: (t) => t,
  smoothstep: (t) => t * t * (3 - 2 * t),
  cosine: (t) => (1 - Math.cos(Math.PI * t)) / 2,
  ease_in: (t) => t * t,
  // Math.pow, not (1-t)*(1-t): bitwise-identical to Python's `1 - (1 - t) ** 2`.
  ease_out: (t) => 1 - Math.pow(1 - t, 2),
};

/** Matches DEFAULT_EASING in src/easing.py. */
export const DEFAULT_EASING: EasingName = "smoothstep";

export const EASING_NAMES: EasingName[] = [
  "smoothstep",
  "linear",
  "ease_in",
  "ease_out",
  "cosine",
];
