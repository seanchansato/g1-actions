/**
 * Export / import launcher at the bottom of the right sidebar.
 *
 * Export writes the v2 keyframe document (locked groups pinned to
 * STANDING_BASE) and can bake it into a 20 Hz recording server-side.
 * Import replaces the timeline from keyframes/ or drops the studio into
 * read-only preview of a recording.
 *
 * Both sections used to sit permanently in the sidebar flow; they now open as
 * floating popovers from a slim button bar so the joint list gets the height.
 * This component stays mounted either way, so closing a popover never discards
 * the typed action name, the fetched file lists or the last status line.
 *
 * The popover is a plain absolutely-positioned child (not a portal) on purpose:
 * its inputs stay inside the normal event-bubbling tree, so TimelineDock's
 * "space plays the timeline unless a field has focus" guard keeps working.
 */
import { useCallback, useEffect, useRef, useState } from "react";
import {
  ApiError,
  BAKE_RATE_HZ,
  downloadJson,
  fetchKeyframeDoc,
  fetchKeyframeList,
  fetchRecording,
  fetchRecordingList,
  postBake,
  putKeyframes,
} from "../lib/api";
import {
  docToFrames,
  framesToDoc,
  type KeyframeDoc,
  type KeyframeListEntry,
  type RecordingListEntry,
} from "../lib/keyframes";
import { useRobotStore } from "../store/robotStore";
import { useTimelineStore } from "../store/timelineStore";
import { usePoseContext } from "../store/usePoseContext";
import { PanelLabel, TinyButton, inputClass } from "./ui";

type Pending = "save" | "bake" | "download-bake";
type Status = { tone: "ok" | "err" | "info"; text: string } | null;
/** Which popover is open, if any. */
type Section = "action" | "load";

const NAME_RE = /^[^/\\:.][^/\\:]*$/;

export default function ActionPanel() {
  const frames = useTimelineStore((s) => s.frames);
  const recording = useTimelineStore((s) => s.readOnlyRecording);
  /** Set by the store when it had to alter the user's numbers (extraction clamps). */
  const notice = useTimelineStore((s) => s.notice);
  const joints = useRobotStore((s) => s.joints);
  const { canon, baseCtrl, lockedIndices, homeCtrl } = usePoseContext();

  const [name, setName] = useState("my_action");
  const [status, setStatus] = useState<Status>(null);
  const [pending, setPending] = useState<Pending | null>(null);
  const [busy, setBusy] = useState(false);

  const [keyframeList, setKeyframeList] = useState<KeyframeListEntry[]>([]);
  const [recordingList, setRecordingList] = useState<RecordingListEntry[]>([]);
  const [pickKeyframe, setPickKeyframe] = useState("");
  const [pickRecording, setPickRecording] = useState("");

  const [open, setOpen] = useState<Section | null>(null);
  /** Wraps the bar *and* the popover, so clicks inside either don't dismiss. */
  const rootRef = useRef<HTMLDivElement>(null);

  const refreshLists = useCallback(async () => {
    try {
      const [kf, rec] = await Promise.all([fetchKeyframeList(), fetchRecordingList()]);
      setKeyframeList(kf);
      setRecordingList(rec);
      setPickKeyframe((cur) => cur || (kf[0]?.name ?? ""));
      setPickRecording((cur) => cur || (rec[0]?.name ?? ""));
    } catch (e) {
      setStatus({ tone: "err", text: e instanceof Error ? e.message : String(e) });
    }
  }, []);

  useEffect(() => {
    void refreshLists();
  }, [refreshLists]);

  // Dismiss the open popover on outside click or Esc. Capture phase so the
  // press is seen even if the target stops propagation; the containment check
  // covers the launcher buttons too, which then toggle on the click that follows.
  useEffect(() => {
    if (!open) return;
    const onPointerDown = (e: PointerEvent) => {
      const root = rootRef.current;
      if (root && !root.contains(e.target as Node)) setOpen(null);
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") setOpen(null);
    };
    window.addEventListener("pointerdown", onPointerDown, true);
    window.addEventListener("keydown", onKeyDown);
    return () => {
      window.removeEventListener("pointerdown", onPointerDown, true);
      window.removeEventListener("keydown", onKeyDown);
    };
  }, [open]);

  const nameOk = NAME_RE.test(name.trim());
  const canExport = frames.length > 0 && nameOk && !recording && canon.length > 0;

  const buildDoc = (): KeyframeDoc =>
    framesToDoc(frames, canon, baseCtrl, lockedIndices);

  const fail = (e: unknown) =>
    setStatus({ tone: "err", text: e instanceof Error ? e.message : String(e) });

  const run = async (action: Pending, overwrite: boolean) => {
    setBusy(true);
    setPending(null);
    setStatus({ tone: "info", text: "working…" });
    const doc = buildDoc();
    const clean = name.trim();
    try {
      if (action === "save") {
        const res = await putKeyframes(clean, doc, overwrite);
        setStatus({
          tone: "ok",
          text: `${res.overwritten ? "Overwrote" : "Wrote"} keyframes/${clean}.json (${res.num_frames} frames)`,
        });
        void refreshLists();
      } else {
        const res = await postBake(clean, doc, overwrite, BAKE_RATE_HZ);
        if (action === "download-bake") downloadJson(`${clean}.json`, res.recording);
        setStatus({
          tone: "ok",
          text:
            `Baked recordings/${clean}.json — ${res.num_frames} frames, ` +
            `${res.duration_s}s @ ${res.record_rate_hz} Hz` +
            (action === "download-bake" ? " (downloaded)" : ""),
        });
        void refreshLists();
      }
    } catch (e) {
      if (e instanceof ApiError && e.status === 409) {
        setPending(action);
        setStatus({ tone: "err", text: `"${clean}" already exists — overwrite?` });
      } else {
        fail(e);
      }
    } finally {
      setBusy(false);
    }
  };

  const loadKeyframes = async () => {
    if (!pickKeyframe) return;
    if (frames.length && !window.confirm(`Replace the current ${frames.length}-keyframe timeline with "${pickKeyframe}"?`)) {
      return;
    }
    setBusy(true);
    try {
      const doc = await fetchKeyframeDoc(pickKeyframe);
      const { frames: loaded, unmappedCount, mappedCount, clampedCount } = docToFrames(
        doc,
        joints,
        homeCtrl,
      );
      // Nothing matched: every frame would silently load as the home pose,
      // which reads as a successful load of a file that isn't for this robot.
      if (mappedCount === 0) {
        setStatus({
          tone: "err",
          text:
            `keyframes/${pickKeyframe}.json: none of its ${unmappedCount} joint_names match ` +
            `this robot — refusing to load (every frame would be the home pose).`,
        });
        return;
      }
      const store = useTimelineStore.getState();
      if (store.readOnlyRecording) store.exitRecording();
      store.setFrames(loaded);
      store.selectFrame(loaded.length ? loaded[0].id : null);
      setName(pickKeyframe);
      const notes: string[] = [];
      if (unmappedCount) notes.push(`${unmappedCount} joints unmapped`);
      if (clampedCount) notes.push(`${clampedCount} values clamped to limits`);
      setStatus({
        tone: notes.length ? "info" : "ok",
        text:
          `Loaded ${loaded.length} frames from keyframes/${pickKeyframe}.json ` +
          `(v${doc.version ?? 1})` +
          (notes.length ? ` — ${notes.join(", ")}` : ""),
      });
    } catch (e) {
      fail(e);
    } finally {
      setBusy(false);
    }
  };

  const loadRecordingFile = async () => {
    if (!pickRecording) return;
    setBusy(true);
    try {
      const doc = await fetchRecording(pickRecording);
      useTimelineStore.getState().loadRecordingDoc(pickRecording, doc);
      setStatus({
        tone: "info",
        text: `Previewing recordings/${pickRecording}.json — read-only until you extract or exit`,
      });
    } catch (e) {
      fail(e);
    } finally {
      setBusy(false);
    }
  };

  // ── Render ──────────────────────────────────────────────────────────────
  //
  // The section bodies are plain JSX values, not nested components: a nested
  // component would be a fresh type on every render and React would remount it,
  // dropping focus out of the name box on every keystroke.

  // Status and extraction notices follow whichever popover is open — a Load
  // error must be readable in the Load popover, not only the Action one.
  const feedback = (
    <>
      {status && (
        <div
          className={
            "font-mono text-[10px] leading-snug break-words " +
            (status.tone === "ok"
              ? "text-[var(--ok-fg)]"
              : status.tone === "err"
                ? "text-[var(--danger-fg)]"
                : "text-[var(--text-secondary)]")
          }
        >
          {status.text}
        </div>
      )}

      {notice && (
        <div className="flex items-start gap-1.5 rounded border border-[var(--warn-edge)] bg-[var(--warn-fill-soft)] px-1.5 py-1">
          <span className="min-w-0 flex-1 font-mono text-[10px] leading-snug break-words text-[var(--warn-fg)]">
            {notice}
          </span>
          <button
            type="button"
            onClick={() => useTimelineStore.getState().setNotice(null)}
            title="Dismiss"
            className="shrink-0 text-[10px] text-[var(--warn-fg-2)] hover:text-[var(--warn-fg)]"
          >
            ✕
          </button>
        </div>
      )}
    </>
  );

  const exportBody = (
    <div className="flex flex-col gap-1.5 px-2.5 py-2">
      <div className="flex items-center gap-1.5">
        <input
          type="text"
          value={name}
          onChange={(e) => {
            setName(e.target.value);
            setPending(null);
          }}
          placeholder="action name"
          title="File name written to keyframes/<name>.json and recordings/<name>.json"
          className={inputClass + " min-w-0 flex-1 font-mono"}
        />
      </div>
      {!nameOk && (
        <div className="text-[10px] text-[var(--danger-fg)]">
          Name can't be empty, start with "." or contain / \ :
        </div>
      )}

      <div className="flex flex-wrap gap-1.5">
        <TinyButton
          tone="primary"
          disabled={!canExport || busy}
          onClick={() => void run("save", false)}
          title="PUT /api/keyframes/<name> — writes the v2 document into keyframes/"
        >
          Save keyframes
        </TinyButton>
        <TinyButton
          disabled={!canExport || busy}
          onClick={() => void run("bake", false)}
          title={`POST /api/bake at ${BAKE_RATE_HZ} Hz — writes recordings/<name>.json. Only the 14 arm joints are baked; waist and leg channels are dropped.`}
        >
          Bake to robot
        </TinyButton>
      </div>

      <div className="flex flex-wrap gap-1.5">
        <TinyButton
          disabled={!canExport}
          onClick={() => downloadJson(`${name.trim()}.json`, buildDoc())}
          title="Download the v2 keyframe document without touching the repo"
        >
          ↓ keyframes .json
        </TinyButton>
        <TinyButton
          disabled={!canExport || busy}
          onClick={() => void run("download-bake", false)}
          title={`Bakes server-side first (POST /api/bake), then downloads the returned recording. This also writes recordings/<name>.json — if the name exists you'll be asked to overwrite or can rename above.`}
        >
          ↓ baked .json
        </TinyButton>
      </div>

      <div className="text-[10px] leading-snug text-[var(--text-muted)]">
        Bake samples at {BAKE_RATE_HZ} Hz and keeps the 14 arm joints only — waist and
        legs are dropped. Locked groups export as STANDING_BASE.
      </div>

      {pending && (
        <div className="flex items-center gap-1.5 rounded border border-[var(--warn-edge)] bg-[var(--warn-fill-soft)] px-1.5 py-1">
          <span className="min-w-0 flex-1 text-[10px] text-[var(--warn-fg)]">
            File exists — overwrite?
          </span>
          <TinyButton onClick={() => void run(pending, true)} disabled={busy}>
            Overwrite
          </TinyButton>
          <TinyButton
            onClick={() => {
              setPending(null);
              setStatus(null);
            }}
          >
            Cancel
          </TinyButton>
        </div>
      )}

      {feedback}
    </div>
  );

  const importBody = (
    <div className="flex flex-col gap-1.5 px-2.5 py-2">
      <div className="flex items-center gap-1.5">
        <select
          value={pickKeyframe}
          onChange={(e) => setPickKeyframe(e.target.value)}
          className={inputClass + " min-w-0 flex-1"}
          title="Keyframe files in keyframes/"
        >
          {keyframeList.length === 0 && <option value="">(none)</option>}
          {keyframeList.map((k) => (
            <option key={k.name} value={k.name}>
              {k.name} · {k.num_frames ?? "?"}f · v{k.version ?? 1}
            </option>
          ))}
        </select>
        <TinyButton
          disabled={!pickKeyframe || busy}
          onClick={() => void loadKeyframes()}
          title="Replace the timeline with this keyframe file (v1 files default to 2.0 s / smoothstep)"
        >
          Load
        </TinyButton>
      </div>

      <div className="flex items-center gap-1.5">
        <select
          value={pickRecording}
          onChange={(e) => setPickRecording(e.target.value)}
          className={inputClass + " min-w-0 flex-1"}
          title="Baked recordings in recordings/"
        >
          {recordingList.length === 0 && <option value="">(none)</option>}
          {recordingList.map((r) => (
            <option key={r.name} value={r.name}>
              {r.name} · {r.num_frames ?? "?"}f · {r.duration_s ?? "?"}s
            </option>
          ))}
        </select>
        <TinyButton
          disabled={!pickRecording || busy}
          onClick={() => void loadRecordingFile()}
          title="Open a recording in read-only preview; extract keyframes from it in the timeline"
        >
          Load
        </TinyButton>
      </div>

      {feedback}
    </div>
  );

  return (
    <div
      ref={rootRef}
      className="relative shrink-0 border-t border-[var(--border)] bg-[var(--panel-alt)]"
    >
      {/* ── Launcher bar ───────────────────────────────────────────────── */}
      <div className="flex h-9 items-center gap-1.5 px-2">
        <TinyButton
          active={open === "action"}
          onClick={() => setOpen((v) => (v === "action" ? null : "action"))}
          title="Save, bake and download this action"
        >
          Action
        </TinyButton>
        <TinyButton
          active={open === "load"}
          onClick={() => setOpen((v) => (v === "load" ? null : "load"))}
          title="Load keyframes, or preview a baked recording"
        >
          Load
        </TinyButton>
        <span className="ml-auto text-[10px] text-[var(--text-muted)]">
          {frames.length} keyframes
        </span>
      </div>

      {/* ── Popover ────────────────────────────────────────────────────── */}
      {open && (
        <div
          role="dialog"
          aria-label={open === "action" ? "Action" : "Load"}
          style={{ boxShadow: "var(--shadow-popover)" }}
          className="absolute inset-x-2 bottom-full z-30 mb-1.5 flex max-h-[min(70vh,460px)] flex-col overflow-hidden rounded-md border border-[var(--border-strong)] bg-[var(--panel-bg)]"
        >
          <div className="flex h-8 shrink-0 items-center justify-between gap-2 border-b border-[var(--border)] bg-[var(--panel-alt)] px-2.5">
            <PanelLabel>{open === "action" ? "Action" : "Load"}</PanelLabel>
            <div className="flex items-center gap-2">
              {open === "load" && (
                <button
                  type="button"
                  onClick={() => void refreshLists()}
                  title="Re-read keyframes/ and recordings/"
                  className="text-[10px] text-[var(--text-secondary)] hover:text-[var(--text-body)]"
                >
                  refresh
                </button>
              )}
              <button
                type="button"
                onClick={() => setOpen(null)}
                title="Close (Esc)"
                aria-label="Close"
                className="shrink-0 text-[11px] leading-none text-[var(--text-muted)] hover:text-[var(--text-body)]"
              >
                ✕
              </button>
            </div>
          </div>

          <div className="min-h-0 flex-1 overflow-y-auto">
            {open === "action" ? exportBody : importBody}
          </div>
        </div>
      )}
    </div>
  );
}
