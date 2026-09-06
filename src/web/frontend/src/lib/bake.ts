/**
 * Keyframe document -> robot recording, sampled in the browser.
 *
 * A straight port of src/bake.py (keyframe_timeline + convert) so the
 * download button works without the Flask backend — the Vercel deploy is a
 * static site with no POST /api/bake, and the dev server proxies /api to a
 * Flask process that may not be running.  Same timeline convention as the
 * Python side: t = 0 is the playback home pose, frame i is reached after its
 * own duration_s, and the segment into it is eased by its own easing.  Only
 * the 14 arm joints end up in the recording; waist and leg channels are
 * dropped.  Rounding mirrors Python's round() so the two emit the same JSON.
 */
import { DEFAULT_EASING, easings, type EasingFn } from "./easing";
import { isEasingName, V1_DURATION_S, type KeyframeDoc, type RecordingDoc } from "./keyframes";
import { BASE_POSE } from "./poses";
import type { JointValues, PoseMap } from "./types";

/** Matches DEFAULT_RATE_HZ in src/bake.py. */
export const BAKE_RATE_HZ = 20.0;

/** Arm joints written to a recording, in motor-index order (src/bake.py JOINT_NAMES). */
export const RECORDING_JOINT_NAMES = [
  "left_shoulder_pitch",
  "left_shoulder_roll",
  "left_shoulder_yaw",
  "left_elbow",
  "left_wrist_roll",
  "left_wrist_pitch",
  "left_wrist_yaw",
  "right_shoulder_pitch",
  "right_shoulder_roll",
  "right_shoulder_yaw",
  "right_elbow",
  "right_wrist_roll",
  "right_wrist_pitch",
  "right_wrist_yaw",
];

export const RECORDING_MOTOR_INDICES = [15, 16, 17, 18, 19, 20, 21, 22, 23, 24, 25, 26, 27, 28];

type Keyframe = { t: number; pose: JointValues; ease: EasingFn };

/**
 * The pose playback starts from — bake.load_home_pose() on the Python side.
 * PLAYBACK_HOME is that pose already resolved by the server; older backends
 * only expose HOME, which is overlaid on STANDING_BASE the same way.
 * Unclamped on purpose: the Python bake does not clamp either.
 */
export function playbackHomePose(poses: PoseMap): JointValues {
  if (poses.PLAYBACK_HOME) return { ...poses.PLAYBACK_HOME };
  return { ...(poses[BASE_POSE] ?? {}), ...(poses.HOME ?? {}) };
}

/**
 * Python's round(x, ndigits): nearest on the exact binary value, ties to even.
 *
 * Not x * 10^n then Math.round — that multiplication introduces its own
 * error and flips the last digit on values Python rounds the other way.
 * toFixed rounds the exact binary value (ties upward), so the only case it
 * disagrees with Python is an exact tie, which can only happen for a dyadic
 * rational and is detected from the exact expansion toFixed prints.
 */
function pyRound(x: number, ndigits: number): number {
  if (!Number.isFinite(x)) return x;
  const mag = Math.abs(x);
  const long = mag.toFixed(ndigits + 20);
  const dot = long.indexOf(".");
  const tail = long.slice(dot + 1 + ndigits);
  let r: number;
  if (/^50*$/.test(tail)) {
    const truncated = long.slice(0, dot + 1 + ndigits);
    const digits = truncated.replace(".", "");
    const lastEven = Number(digits[digits.length - 1]) % 2 === 0;
    const up = lastEven ? 0 : Math.pow(10, -ndigits);
    r = Number((Number(truncated) + up).toFixed(ndigits));
  } else {
    r = Number(mag.toFixed(ndigits));
  }
  return r === 0 ? 0 : x < 0 ? -r : r;
}

/** Python's round(x) with no ndigits: ties to even, returns an integer. */
function pyRoundInt(x: number): number {
  const floor = Math.floor(x);
  const diff = x - floor;
  if (diff > 0.5) return floor + 1;
  if (diff < 0.5) return floor;
  return floor % 2 === 0 ? floor : floor + 1;
}

function frameDuration(frame: KeyframeDoc["frames"][number]): number {
  const v = frame.duration_s;
  if (typeof v !== "number" || !Number.isFinite(v)) return V1_DURATION_S;
  return v > 0 ? v : V1_DURATION_S;
}

function frameEasing(frame: KeyframeDoc["frames"][number]): EasingFn {
  // Python's get_easing() falls back to smoothstep on an unknown name.
  return easings[isEasingName(frame.easing) ? frame.easing : DEFAULT_EASING];
}

function keyframeTimeline(doc: KeyframeDoc, home: JointValues): Keyframe[] {
  const names = doc.joint_names ?? [];
  const timeline: Keyframe[] = [{ t: 0, pose: { ...home }, ease: easings[DEFAULT_EASING] }];
  let t = 0;
  for (const frame of doc.frames ?? []) {
    const pose: JointValues = {};
    // zip(names, ctrl): the shorter list wins.
    const n = Math.min(names.length, frame.ctrl?.length ?? 0);
    for (let i = 0; i < n; i++) pose[names[i]] = frame.ctrl[i];
    t += frameDuration(frame);
    timeline.push({ t, pose, ease: frameEasing(frame) });
  }
  return timeline;
}

function samplePose(keyframes: Keyframe[], t: number): JointValues {
  if (t <= keyframes[0].t) return { ...keyframes[0].pose };
  const last = keyframes[keyframes.length - 1];
  if (t >= last.t) return { ...last.pose };
  for (let i = 0; i < keyframes.length - 1; i++) {
    const a = keyframes[i];
    const b = keyframes[i + 1];
    if (a.t <= t && t <= b.t) {
      if (b.t === a.t) return { ...b.pose };
      const alpha = b.ease((t - a.t) / (b.t - a.t));
      const out: JointValues = {};
      for (const k of new Set([...Object.keys(a.pose), ...Object.keys(b.pose)])) {
        const av = a.pose[k] ?? 0;
        const bv = b.pose[k] ?? 0;
        out[k] = av + (bv - av) * alpha;
      }
      return out;
    }
  }
  return {};
}

/** Total playback length of a document: home -> every frame's own duration. */
export function bakeDuration(doc: KeyframeDoc): number {
  let t = 0;
  for (const frame of doc.frames ?? []) t += frameDuration(frame);
  return t;
}

/**
 * Sample a v1/v2 keyframe document into the recording JSON schema —
 * bake.bake_keyframes() run client-side.  Returns the same document the
 * Python side would write into recordings/<name>.json.
 */
export function bakeKeyframes(
  doc: KeyframeDoc,
  poses: PoseMap,
  rateHz = BAKE_RATE_HZ,
): RecordingDoc {
  if (!doc.frames?.length) throw new Error("keyframes.frames must not be empty");
  if (!Number.isFinite(rateHz) || rateHz <= 0) throw new Error("rate_hz must be > 0");

  const keyframes = keyframeTimeline(doc, playbackHomePose(poses));
  const duration = keyframes[keyframes.length - 1].t;
  const home = keyframes[0].pose;
  const homePosition = RECORDING_JOINT_NAMES.map((j) => home[j] ?? 0);

  // round() rather than trunc, exactly as bake.convert() — see the comment there.
  const nFrames = pyRoundInt(duration * rateHz) + 1;
  const frames: RecordingDoc["frames"] = [];
  for (let i = 0; i < nFrames; i++) {
    let t = i / rateHz;
    if (t > duration) t = duration;
    const pose = samplePose(keyframes, t);
    const q = RECORDING_JOINT_NAMES.map((j) => pose[j] ?? home[j] ?? 0);
    frames.push({ t: pyRound(t, 6), q: q.map((v) => pyRound(v, 6)) });
  }

  return {
    robot: "unitree_g1",
    joint_names: RECORDING_JOINT_NAMES,
    motor_indices: RECORDING_MOTOR_INDICES,
    home_position: homePosition.map((v) => pyRound(v, 6)),
    record_rate_hz: rateHz,
    num_frames: frames.length,
    duration_s: pyRound(duration, 4),
    hold_on_complete: false,
    next_action: null,
    frames,
  };
}
