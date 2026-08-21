import { useEffect, useMemo, useRef, useState } from "react";
import type { EasingName } from "../../lib/easing";
import { trackLayout, timeToX, xToTime, type TimelineFrame } from "../../lib/keyframes";
import type { TimelineWarning } from "../../lib/validate";
import { useTimelineStore } from "../../store/timelineStore";

const PX_PER_SECOND = 90;
const MIN_BLOCK_W = 66;
const TAIL_PX = 24;
const RULER_H = 18;

const EASING_ABBR: Record<EasingName, string> = {
  smoothstep: "SS",
  linear: "LIN",
  ease_in: "IN",
  ease_out: "OUT",
  cosine: "COS",
};

/** Tick spacing that keeps the ruler readable at the current zoom. */
function tickStep(total: number): number {
  if (total <= 6) return 0.5;
  if (total <= 20) return 1;
  if (total <= 60) return 5;
  return 10;
}

interface Props {
  frames: TimelineFrame[];
  selectedFrame: string | null;
  playhead: number;
  playing: boolean;
  warningsByFrame: Map<number, TimelineWarning[]>;
}

export default function KeyframeTrack({
  frames,
  selectedFrame,
  playhead,
  playing,
  warningsByFrame,
}: Props) {
  const scrollRef = useRef<HTMLDivElement>(null);
  const contentRef = useRef<HTMLDivElement>(null);

  const layout = useMemo(
    () => trackLayout(frames, PX_PER_SECOND, MIN_BLOCK_W),
    [frames],
  );
  const layoutRef = useRef(layout);
  layoutRef.current = layout;

  const total = layout.blocks.length ? layout.blocks[layout.blocks.length - 1].t1 : 0;
  const playX = timeToX(layout, playhead);

  const [dragIndex, setDragIndex] = useState(-1);
  const [dropIndex, setDropIndex] = useState(-1);
  const dragRef = useRef<{ index: number; startX: number; moved: boolean } | null>(null);
  const resizeRef = useRef<{ id: string; startX: number; startDuration: number } | null>(
    null,
  );
  const [resizingId, setResizingId] = useState<string | null>(null);

  const contentX = (clientX: number): number => {
    const rect = contentRef.current?.getBoundingClientRect();
    return rect ? clientX - rect.left : 0;
  };

  // Keep the playhead in view while playing.
  useEffect(() => {
    if (!playing) return;
    const el = scrollRef.current;
    if (!el) return;
    const left = el.scrollLeft;
    const right = left + el.clientWidth;
    if (playX < left + 40) el.scrollLeft = Math.max(0, playX - 40);
    else if (playX > right - 60) el.scrollLeft = playX - el.clientWidth + 60;
  }, [playX, playing]);

  // ── Playhead scrubbing (thin ruler above the blocks) ────────────────────
  const scrubTo = (clientX: number) => {
    useTimelineStore.getState().setPlayhead(xToTime(layoutRef.current, contentX(clientX)));
  };

  const onRulerDown = (e: React.PointerEvent) => {
    if (e.button !== 0 || !frames.length) return;
    e.currentTarget.setPointerCapture(e.pointerId);
    const store = useTimelineStore.getState();
    store.setPlaying(false);
    store.setScrubbing(true);
    scrubTo(e.clientX);
  };
  const onRulerMove = (e: React.PointerEvent) => {
    if (!useTimelineStore.getState().scrubbing) return;
    scrubTo(e.clientX);
  };
  const onRulerUp = (e: React.PointerEvent) => {
    if (e.currentTarget.hasPointerCapture(e.pointerId)) {
      e.currentTarget.releasePointerCapture(e.pointerId);
    }
    useTimelineStore.getState().setScrubbing(false);
  };

  // `scrubbing` gates keyframe capture, so it must never stick. Pointer capture
  // dies with the element (loading a recording swaps this track out mid-drag),
  // and that fires lostpointercapture, not pointerup — hence both handlers plus
  // an unmount sweep.
  useEffect(
    () => () => {
      useTimelineStore.getState().setScrubbing(false);
    },
    [],
  );

  // ── Block drag: click to select, horizontal drag to reorder ─────────────
  const onBlockDown = (e: React.PointerEvent, index: number) => {
    if (e.button !== 0) return;
    e.currentTarget.setPointerCapture(e.pointerId);
    dragRef.current = { index, startX: e.clientX, moved: false };
  };

  const onBlockMove = (e: React.PointerEvent) => {
    const d = dragRef.current;
    if (!d) return;
    if (!d.moved) {
      if (Math.abs(e.clientX - d.startX) < 4) return;
      d.moved = true;
      setDragIndex(d.index);
    }
    const x = contentX(e.clientX);
    let target = 0;
    layoutRef.current.blocks.forEach((b, i) => {
      if (x > b.x + b.w / 2) target = i + 1;
    });
    setDropIndex(target);
  };

  const onBlockUp = (e: React.PointerEvent) => {
    const d = dragRef.current;
    dragRef.current = null;
    if (e.currentTarget.hasPointerCapture(e.pointerId)) {
      e.currentTarget.releasePointerCapture(e.pointerId);
    }
    if (!d) return;
    const store = useTimelineStore.getState();
    if (!d.moved) {
      store.selectFrame(frames[d.index]?.id ?? null);
    } else if (dropIndex >= 0) {
      store.reorderFrame(d.index, dropIndex > d.index ? dropIndex - 1 : dropIndex);
    }
    setDragIndex(-1);
    setDropIndex(-1);
  };

  // ── Right-edge resize: 0.1 s granularity, live width ────────────────────
  //
  // Relative, not absolute: a block is never drawn narrower than MIN_BLOCK_W,
  // so for durations under MIN_BLOCK_W / PX_PER_SECOND its right edge sits well
  // past duration * PX_PER_SECOND. Deriving the duration from the absolute
  // pointer x therefore snapped short blocks straight to ~0.7 s the moment the
  // grip was touched. Tracking the delta from pointer-down keeps the first
  // pixel of the drag a no-op at any duration.
  const onResizeDown = (e: React.PointerEvent, frame: TimelineFrame) => {
    if (e.button !== 0) return;
    e.stopPropagation();
    e.currentTarget.setPointerCapture(e.pointerId);
    resizeRef.current = { id: frame.id, startX: e.clientX, startDuration: frame.duration_s };
    setResizingId(frame.id);
  };

  const onResizeMove = (e: React.PointerEvent) => {
    const r = resizeRef.current;
    if (!r) return;
    e.stopPropagation();
    const raw = r.startDuration + (e.clientX - r.startX) / PX_PER_SECOND;
    const snapped = Math.round(raw * 10) / 10;
    // updateFrame clamps to [MIN_DURATION_S, MAX_DURATION_S].
    useTimelineStore.getState().updateFrame(r.id, { duration_s: snapped });
  };

  const onResizeUp = (e: React.PointerEvent) => {
    e.stopPropagation();
    if (e.currentTarget.hasPointerCapture(e.pointerId)) {
      e.currentTarget.releasePointerCapture(e.pointerId);
    }
    resizeRef.current = null;
    setResizingId(null);
  };

  const step = tickStep(total);
  const ticks: number[] = [];
  for (let t = 0; t <= total + 1e-6; t += step) ticks.push(Number(t.toFixed(3)));

  if (!frames.length) {
    return (
      <div className="flex min-h-0 flex-1 items-center justify-center px-4 text-center text-[11px] text-[var(--text-muted)]">
        No keyframes yet — pose the robot, then hit
        <span className="mx-1 rounded border border-[var(--border-strong)] bg-[var(--panel-raised)] px-1 py-px text-[var(--text-dim)]">
          + Keyframe
        </span>
        (or load a keyframe file / recording from the Action panel).
      </div>
    );
  }

  return (
    <div
      ref={scrollRef}
      className="relative min-h-0 flex-1 overflow-x-auto overflow-y-hidden"
    >
      <div
        ref={contentRef}
        className="relative h-full"
        style={{ width: layout.width + TAIL_PX, minWidth: "100%" }}
      >
        {/* Ruler — drag anywhere on it to scrub. */}
        <div
          onPointerDown={onRulerDown}
          onPointerMove={onRulerMove}
          onPointerUp={onRulerUp}
          onPointerCancel={onRulerUp}
          onLostPointerCapture={onRulerUp}
          title="Drag to scrub the playhead"
          className="absolute inset-x-0 top-0 cursor-ew-resize border-b border-[var(--ruler-border)] bg-[var(--panel-sunken)] select-none"
          style={{ height: RULER_H }}
        >
          {ticks.map((t) => (
            <div
              key={t}
              className="pointer-events-none absolute top-0 flex h-full items-center border-l border-[var(--tick-line)] pl-1"
              style={{ left: timeToX(layout, t) }}
            >
              <span className="font-mono text-[9px] text-[var(--text-muted)] tabular-nums">
                {t.toFixed(step < 1 ? 1 : 0)}s
              </span>
            </div>
          ))}
        </div>

        {/* Keyframe blocks. */}
        <div className="absolute inset-x-0 bottom-1" style={{ top: RULER_H + 4 }}>
          {frames.map((f, i) => {
            const b = layout.blocks[i];
            const selected = f.id === selectedFrame;
            const warns = warningsByFrame.get(i) ?? [];
            const dragging = dragIndex === i;
            return (
              <div
                key={f.id}
                onPointerDown={(e) => onBlockDown(e, i)}
                onPointerMove={onBlockMove}
                onPointerUp={onBlockUp}
                onPointerCancel={onBlockUp}
                title={`${f.label} — ${f.duration_s.toFixed(2)} s, ${f.easing}\nDrag to reorder, drag the right edge to retime`}
                className={
                  "absolute top-0 bottom-0 overflow-hidden rounded border select-none " +
                  (dragging ? "opacity-50 " : "") +
                  (selected
                    ? "border-[var(--accent-400)] bg-[var(--accent-fill)] shadow-[inset_0_0_0_1px_var(--accent-ring)]"
                    : "border-[var(--border-strong)] bg-[var(--panel-block)] hover:border-[var(--border-hover)] hover:bg-[var(--panel-block-hover)]")
                }
                style={{ left: b.x, width: Math.max(2, b.w - 3) }}
              >
                <div className="flex h-full flex-col justify-between px-1.5 py-1">
                  <div className="flex items-start gap-1">
                    <span
                      className={
                        "min-w-0 flex-1 truncate text-[11px] font-medium " +
                        (selected ? "text-[var(--accent-fg)]" : "text-[var(--text-body)]")
                      }
                    >
                      {i + 1}. {f.label}
                    </span>
                    {warns.length > 0 && (
                      <span
                        title={warns.map((w) => w.message).join("\n")}
                        className="shrink-0 rounded bg-[var(--warn-fill-strong)] px-1 text-[9px] font-semibold text-[var(--warn-fg-2)]"
                      >
                        ⚠{warns.length}
                      </span>
                    )}
                  </div>
                  <div className="flex items-baseline justify-between gap-1">
                    <span className="font-mono text-[10px] text-[var(--text-secondary)] tabular-nums">
                      {f.duration_s.toFixed(1)}s
                    </span>
                    <span className="rounded bg-[var(--chip-bg)] px-1 font-mono text-[9px] tracking-wide text-[var(--text-secondary)]">
                      {EASING_ABBR[f.easing]}
                    </span>
                  </div>
                </div>

                {/* Right-edge grip: retime this transition. */}
                <div
                  onPointerDown={(e) => onResizeDown(e, f)}
                  onPointerMove={onResizeMove}
                  onPointerUp={onResizeUp}
                  onPointerCancel={onResizeUp}
                  title="Drag to change this transition's duration"
                  className={
                    "absolute inset-y-0 right-0 w-[7px] cursor-ew-resize border-l " +
                    (resizingId === f.id
                      ? "border-[var(--accent-400)] bg-[var(--accent-grip)]"
                      : "border-transparent bg-[var(--chip-bg)] hover:bg-[var(--accent-grip-hover)]")
                  }
                />
              </div>
            );
          })}

          {/* Reorder insertion marker. */}
          {dropIndex >= 0 && dragIndex >= 0 && (
            <div
              className="pointer-events-none absolute top-0 bottom-0 w-0.5 bg-[var(--accent-400)]"
              style={{
                left:
                  dropIndex >= layout.blocks.length
                    ? layout.width
                    : layout.blocks[dropIndex].x - 1,
              }}
            />
          )}
        </div>

        {/* Playhead. */}
        <div
          className="pointer-events-none absolute top-0 bottom-0 z-10 w-px bg-[var(--playhead-line)]"
          style={{ left: playX }}
        >
          <div className="absolute -top-px -left-[4px] h-2 w-[9px] rounded-sm bg-[var(--playhead)]" />
        </div>
      </div>
    </div>
  );
}
