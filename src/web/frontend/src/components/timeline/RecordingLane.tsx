import { useEffect, useMemo, useRef, useState } from "react";
import {
  MAX_EXTRACT_FRAMES,
  MIN_EXTRACT_FRAMES,
  type LoadedRecording,
} from "../../lib/keyframes";
import { useTimelineStore } from "../../store/timelineStore";
import { TinyButton, inputClass } from "../ui";

/** Normalised per-joint traces, drawn in a 1000x100 viewBox. */
function useTraces(rec: LoadedRecording): string[] {
  return useMemo(() => {
    const frames = rec.frames;
    if (frames.length < 2) return [];
    const cols = frames[0].q.length;
    let lo = Infinity;
    let hi = -Infinity;
    for (const f of frames) {
      for (const v of f.q) {
        if (v < lo) lo = v;
        if (v > hi) hi = v;
      }
    }
    if (!Number.isFinite(lo) || !Number.isFinite(hi) || hi - lo < 1e-6) return [];
    const stepSize = Math.max(1, Math.floor(frames.length / 240));
    const duration = rec.duration_s > 0 ? rec.duration_s : 1;
    const out: string[] = [];
    for (let c = 0; c < cols; c++) {
      const pts: string[] = [];
      for (let i = 0; i < frames.length; i += stepSize) {
        const f = frames[i];
        const x = (f.t / duration) * 1000;
        const y = 96 - ((f.q[c] - lo) / (hi - lo)) * 92;
        pts.push(`${x.toFixed(1)},${y.toFixed(1)}`);
      }
      out.push(pts.join(" "));
    }
    return out;
  }, [rec]);
}

export default function RecordingLane({
  rec,
  playhead,
}: {
  rec: LoadedRecording;
  playhead: number;
}) {
  const stripRef = useRef<HTMLDivElement>(null);
  const traces = useTraces(rec);
  const [count, setCount] = useState("8");

  const duration = rec.duration_s > 0 ? rec.duration_s : 1;
  const pct = Math.max(0, Math.min(1, playhead / duration)) * 100;

  const scrubTo = (clientX: number) => {
    const rect = stripRef.current?.getBoundingClientRect();
    if (!rect || rect.width <= 0) return;
    const frac = (clientX - rect.left) / rect.width;
    useTimelineStore.getState().setPlayhead(frac * duration);
  };

  const onDown = (e: React.PointerEvent) => {
    if (e.button !== 0) return;
    e.currentTarget.setPointerCapture(e.pointerId);
    const store = useTimelineStore.getState();
    store.setPlaying(false);
    store.setScrubbing(true);
    scrubTo(e.clientX);
  };
  const onMove = (e: React.PointerEvent) => {
    if (!useTimelineStore.getState().scrubbing) return;
    scrubTo(e.clientX);
  };
  const onUp = (e: React.PointerEvent) => {
    if (e.currentTarget.hasPointerCapture(e.pointerId)) {
      e.currentTarget.releasePointerCapture(e.pointerId);
    }
    useTimelineStore.getState().setScrubbing(false);
  };

  // `scrubbing` gates keyframe capture; extracting unmounts this lane mid-drag,
  // which fires lostpointercapture rather than pointerup.
  useEffect(
    () => () => {
      useTimelineStore.getState().setScrubbing(false);
    },
    [],
  );

  const n = Number(count);
  const validN =
    count.trim() !== "" &&
    Number.isInteger(n) &&
    n >= MIN_EXTRACT_FRAMES &&
    n <= MAX_EXTRACT_FRAMES;

  return (
    <div className="flex min-h-0 flex-1 flex-col gap-1.5 px-2 pt-1 pb-2">
      <div className="flex items-center gap-2">
        <span className="rounded bg-[var(--warn-fill)] px-1.5 py-0.5 text-[10px] font-semibold tracking-wide text-[var(--warn-fg-2)] uppercase">
          recording — read-only
        </span>
        <span className="truncate font-mono text-[11px] text-[var(--text-body)]">{rec.name}</span>
        <span className="shrink-0 font-mono text-[10px] text-[var(--text-secondary)] tabular-nums">
          {rec.frames.length} frames · {duration.toFixed(2)} s · {rec.joint_names.length} joints
        </span>

        <div className="ml-auto flex items-center gap-1.5">
          <label className="text-[10px] text-[var(--text-secondary)]">Extract</label>
          <input
            type="number"
            min={MIN_EXTRACT_FRAMES}
            max={MAX_EXTRACT_FRAMES}
            step={1}
            value={count}
            // Clamp the ceiling as it's typed — every extracted keyframe is a
            // block in the track, and a pasted 200000 locked the tab up. The
            // floor isn't clamped here (it would fight typing "1" -> "12");
            // the button below stays disabled until the value is in range.
            onChange={(e) => {
              const raw = e.target.value;
              const v = Number(raw);
              if (raw !== "" && Number.isFinite(v) && v > MAX_EXTRACT_FRAMES) {
                setCount(String(MAX_EXTRACT_FRAMES));
                return;
              }
              setCount(raw);
            }}
            title={`How many keyframes to sample (${MIN_EXTRACT_FRAMES}–${MAX_EXTRACT_FRAMES})`}
            className={
              inputClass +
              " w-14 text-right font-mono tabular-nums " +
              (validN ? "" : "border-[var(--warn-edge-strong)]")
            }
          />
          <TinyButton
            tone="primary"
            disabled={!validN}
            onClick={() => useTimelineStore.getState().extractFromRecording(n)}
            title={`Sample the recording at N evenly spaced times into editable keyframes (smoothstep, equal durations). N must be ${MIN_EXTRACT_FRAMES}–${MAX_EXTRACT_FRAMES}.`}
          >
            Extract keyframes
          </TinyButton>
          <TinyButton
            onClick={() => useTimelineStore.getState().exitRecording()}
            title="Leave read-only mode without extracting"
          >
            Exit
          </TinyButton>
        </div>
      </div>

      {/* One continuous strip — no blocks; drag anywhere to scrub. */}
      <div
        ref={stripRef}
        onPointerDown={onDown}
        onPointerMove={onMove}
        onPointerUp={onUp}
        onPointerCancel={onUp}
        onLostPointerCapture={onUp}
        title="Drag to scrub the recording"
        className="relative min-h-0 flex-1 cursor-ew-resize overflow-hidden rounded border border-[var(--border-strong)] bg-[var(--strip-bg)] select-none"
      >
        <svg
          viewBox="0 0 1000 100"
          preserveAspectRatio="none"
          className="pointer-events-none absolute inset-0 h-full w-full"
        >
          {traces.map((pts, i) => (
            <polyline
              key={i}
              points={pts}
              fill="none"
              // Themed via CSS (presentation attributes can't take var()).
              className="stroke-[var(--accent-trace)]"
              strokeWidth={1}
              vectorEffect="non-scaling-stroke"
            />
          ))}
        </svg>
        <div
          className="pointer-events-none absolute inset-y-0 w-px bg-[var(--playhead)]"
          style={{ left: `${pct}%` }}
        >
          <div className="absolute -top-px -left-[4px] h-2 w-[9px] rounded-sm bg-[var(--playhead)]" />
        </div>
      </div>
    </div>
  );
}
