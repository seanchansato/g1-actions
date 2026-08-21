import { useEffect, useRef, useState } from "react";
import { EASING_NAMES, type EasingName } from "../../lib/easing";
import {
  MAX_DURATION_S,
  MIN_DURATION_S,
  clampDuration,
  type TimelineFrame,
} from "../../lib/keyframes";
import { useTimelineStore } from "../../store/timelineStore";
import { TinyButton, inputClass } from "../ui";

/**
 * Duration box for the selected keyframe. Keeps its own text so partial input
 * ("0." on the way to "0.5") isn't clamped out from under the cursor; the
 * store only sees in-range values, and blur snaps the text back.
 */
function DurationInput({ frame }: { frame: TimelineFrame | null }) {
  const [text, setText] = useState(() => (frame ? String(frame.duration_s) : ""));
  const editing = useRef(false);

  useEffect(() => {
    if (!editing.current) setText(frame ? String(frame.duration_s) : "");
  }, [frame]);

  return (
    <div className="flex items-center gap-1">
      <input
        type="number"
        min={MIN_DURATION_S}
        max={MAX_DURATION_S}
        step={0.1}
        value={text}
        disabled={!frame}
        onFocus={() => (editing.current = true)}
        onChange={(e) => {
          setText(e.target.value);
          const n = Number(e.target.value);
          if (frame && Number.isFinite(n) && n >= MIN_DURATION_S && n <= MAX_DURATION_S) {
            useTimelineStore.getState().updateFrame(frame.id, { duration_s: n });
          }
        }}
        onBlur={(e) => {
          editing.current = false;
          if (!frame) return;
          const n = clampDuration(Number(e.target.value));
          useTimelineStore.getState().updateFrame(frame.id, { duration_s: n });
          setText(String(n));
        }}
        onKeyDown={(e) => {
          if (e.key === "Enter") (e.target as HTMLInputElement).blur();
        }}
        title="Seconds taken to reach the selected keyframe (0.1 – 30)"
        className={inputClass + " w-16 text-right font-mono tabular-nums"}
      />
      <span className="text-[10px] text-[var(--text-muted)]">s</span>
    </div>
  );
}

function PlayIcon({ playing }: { playing: boolean }) {
  return (
    <svg viewBox="0 0 16 16" className="h-3.5 w-3.5" fill="currentColor">
      {playing ? (
        <>
          <rect x="4" y="3" width="3" height="10" rx="0.6" />
          <rect x="9" y="3" width="3" height="10" rx="0.6" />
        </>
      ) : (
        <path d="M5 3.2 13 8l-8 4.8z" />
      )}
    </svg>
  );
}

/** ↶ / ↷ — a curved arrow, mirrored for redo. */
function UndoIcon({ redo = false }: { redo?: boolean }) {
  return (
    <svg
      viewBox="0 0 16 16"
      className="h-3.5 w-3.5"
      fill="none"
      stroke="currentColor"
      strokeWidth={1.5}
      strokeLinecap="round"
      strokeLinejoin="round"
      style={redo ? { transform: "scaleX(-1)" } : undefined}
    >
      <path d="M3 7.5h6.5a3.5 3.5 0 0 1 0 7H6" />
      <path d="M5.5 4 2.5 7.5l3 3.5" />
    </svg>
  );
}

function LoopIcon() {
  return (
    <svg viewBox="0 0 16 16" className="h-3.5 w-3.5" fill="none" stroke="currentColor" strokeWidth={1.5}>
      <path d="M3 8a5 5 0 0 1 5-5h5M13 8a5 5 0 0 1-5 5H3" />
      <path d="M11 1.5 13.5 3 11 4.5M5 11.5 2.5 13 5 14.5" />
    </svg>
  );
}

interface Props {
  frames: TimelineFrame[];
  selected: TimelineFrame | null;
  playhead: number;
  total: number;
  playing: boolean;
  looping: boolean;
  readOnly: boolean;
  ready: boolean;
  warningCount: number;
  warningsOpen: boolean;
  onToggleWarnings: () => void;
}

export default function TimelineToolbar({
  frames,
  selected,
  playhead,
  total,
  playing,
  looping,
  readOnly,
  ready,
  warningCount,
  warningsOpen,
  onToggleWarnings,
}: Props) {
  const store = useTimelineStore;
  const canUndo = useTimelineStore((s) => s.canUndo);
  const canRedo = useTimelineStore((s) => s.canRedo);
  const canPaste = useTimelineStore((s) => s.canPaste);

  return (
    <div className="flex h-9 shrink-0 items-center gap-1.5 border-b border-[var(--border)] px-2">
      <TinyButton
        onClick={() => store.getState().undo()}
        disabled={!canUndo || readOnly}
        title="Undo (Ctrl+Z)"
      >
        <UndoIcon />
      </TinyButton>
      <TinyButton
        onClick={() => store.getState().redo()}
        disabled={!canRedo || readOnly}
        title="Redo (Ctrl+Y)"
      >
        <UndoIcon redo />
      </TinyButton>

      <div className="mx-0.5 h-5 w-px bg-[var(--border)]" />

      <TinyButton
        onClick={() => store.getState().addFrameFromPose()}
        disabled={!ready || readOnly}
        title="Capture the current pose as a new keyframe (inserted after the selection)"
        tone="primary"
      >
        + Keyframe
      </TinyButton>
      <TinyButton
        onClick={() => store.getState().duplicateSelected()}
        disabled={!selected || readOnly}
        title="Duplicate the selected keyframe"
      >
        Duplicate
      </TinyButton>
      <TinyButton
        onClick={() => store.getState().copySelected()}
        disabled={!selected || readOnly}
        title="Copy keyframe (Ctrl+C)"
      >
        Copy
      </TinyButton>
      <TinyButton
        onClick={() => store.getState().pasteFrame()}
        disabled={!canPaste || readOnly}
        title="Paste keyframe (Ctrl+V)"
      >
        Paste
      </TinyButton>
      <TinyButton
        onClick={() => store.getState().deleteSelected()}
        disabled={!selected || readOnly}
        title="Delete the selected keyframe"
        tone="danger"
      >
        Delete
      </TinyButton>

      <div className="mx-0.5 h-5 w-px bg-[var(--border)]" />

      <input
        type="text"
        value={selected?.label ?? ""}
        disabled={!selected || readOnly}
        placeholder="label"
        onChange={(e) =>
          selected && store.getState().updateFrame(selected.id, { label: e.target.value })
        }
        title="Label of the selected keyframe"
        className={inputClass + " w-28"}
      />
      <select
        value={selected?.easing ?? ""}
        disabled={!selected || readOnly}
        onChange={(e) =>
          selected &&
          store.getState().updateFrame(selected.id, { easing: e.target.value as EasingName })
        }
        title="Easing of the transition into the selected keyframe"
        className={inputClass + " w-[104px]"}
      >
        {!selected && <option value="">easing</option>}
        {EASING_NAMES.map((n) => (
          <option key={n} value={n}>
            {n}
          </option>
        ))}
      </select>
      <DurationInput frame={readOnly ? null : selected} />

      <div className="mx-0.5 h-5 w-px bg-[var(--border)]" />

      <TinyButton
        onClick={onToggleWarnings}
        active={warningsOpen}
        disabled={readOnly}
        title={
          warningCount
            ? `${warningCount} warning(s) — click to ${warningsOpen ? "hide" : "show"}`
            : "No warnings"
        }
      >
        <span
          className={warningCount ? "text-[var(--warn-fg-2)]" : "text-[var(--text-secondary)]"}
        >
          ⚠ {warningCount}
        </span>
      </TinyButton>

      <div className="ml-auto flex items-center gap-1.5">
        <span className="font-mono text-[11px] text-[var(--text-dim)] tabular-nums">
          {playhead.toFixed(2)} / {total.toFixed(2)} s
        </span>
        <span className="text-[10px] text-[var(--text-muted)]">{frames.length} kf</span>
        <TinyButton
          onClick={() => store.getState().setLooping(!looping)}
          active={looping}
          title="Loop playback"
        >
          <LoopIcon />
        </TinyButton>
        <TinyButton
          onClick={() => store.getState().togglePlay()}
          disabled={total <= 0}
          active={playing}
          title={playing ? "Pause (space)" : "Play (space)"}
        >
          <PlayIcon playing={playing} />
        </TinyButton>
      </div>
    </div>
  );
}
