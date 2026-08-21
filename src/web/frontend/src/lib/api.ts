import type {
  KeyframeDoc,
  KeyframeListEntry,
  RecordingDoc,
  RecordingListEntry,
} from "./keyframes";
import type { JointsResponse, PoseMap } from "./types";

/** An HTTP error carrying the status so callers can special-case 409. */
export class ApiError extends Error {
  status: number;
  body: unknown;
  constructor(message: string, status: number, body: unknown) {
    super(message);
    this.name = "ApiError";
    this.status = status;
    this.body = body;
  }
}

async function failure(url: string, res: Response): Promise<ApiError> {
  let body: unknown = null;
  let detail = `HTTP ${res.status}`;
  try {
    body = await res.json();
    if (body && typeof body === "object" && typeof (body as { error?: unknown }).error === "string") {
      detail = (body as { error: string }).error;
    }
  } catch {
    /* non-JSON error body — the status is all we get */
  }
  return new ApiError(`${url} -> ${detail}`, res.status, body);
}

async function getJson<T>(url: string): Promise<T> {
  const res = await fetch(url);
  if (!res.ok) throw await failure(url, res);
  return (await res.json()) as T;
}

async function sendJson<T>(url: string, method: "PUT" | "POST", body: unknown): Promise<T> {
  const res = await fetch(url, {
    method,
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  if (!res.ok) throw await failure(url, res);
  return (await res.json()) as T;
}

export function fetchJoints(): Promise<JointsResponse> {
  return getJson<JointsResponse>("/api/joints");
}

export function fetchPoses(): Promise<PoseMap> {
  return getJson<PoseMap>("/api/poses");
}

export async function fetchModelXml(): Promise<string> {
  const res = await fetch("/api/model.xml");
  if (!res.ok) throw await failure("/api/model.xml", res);
  return await res.text();
}

// ── Keyframes ──────────────────────────────────────────────────────────────
export function fetchKeyframeList(): Promise<KeyframeListEntry[]> {
  return getJson<KeyframeListEntry[]>("/api/keyframes");
}

export function fetchKeyframeDoc(name: string): Promise<KeyframeDoc> {
  return getJson<KeyframeDoc>(`/api/keyframes/${encodeURIComponent(name)}`);
}

export interface PutKeyframesResult {
  name: string;
  num_frames: number;
  overwritten: boolean;
}

export function putKeyframes(
  name: string,
  doc: KeyframeDoc,
  overwrite = false,
): Promise<PutKeyframesResult> {
  const url = `/api/keyframes/${encodeURIComponent(name)}${overwrite ? "?overwrite=true" : ""}`;
  return sendJson<PutKeyframesResult>(url, "PUT", doc);
}

// ── Recordings / bake ──────────────────────────────────────────────────────
export function fetchRecordingList(): Promise<RecordingListEntry[]> {
  return getJson<RecordingListEntry[]>("/api/recordings");
}

export function fetchRecording(name: string): Promise<RecordingDoc> {
  return getJson<RecordingDoc>(`/api/recordings/${encodeURIComponent(name)}`);
}

export interface BakeResult {
  name: string;
  num_frames: number;
  duration_s: number;
  record_rate_hz: number;
  num_keyframes: number;
  overwritten: boolean;
  recording: RecordingDoc;
}

export const BAKE_RATE_HZ = 20.0;

export function postBake(
  name: string,
  doc: KeyframeDoc,
  overwrite = false,
  rateHz = BAKE_RATE_HZ,
): Promise<BakeResult> {
  return sendJson<BakeResult>("/api/bake", "POST", {
    name,
    keyframes: doc,
    rate_hz: rateHz,
    overwrite,
  });
}

/** Hand a JSON document to the browser as a download. */
export function downloadJson(filename: string, data: unknown): void {
  const blob = new Blob([JSON.stringify(data, null, 2)], { type: "application/json" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  // Revoke once the click has been handed to the browser.
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
