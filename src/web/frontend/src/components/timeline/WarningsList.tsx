import { useState } from "react";
import { DEFAULT_VELOCITY_THRESHOLD, type TimelineWarning } from "../../lib/validate";
import { useTimelineStore } from "../../store/timelineStore";
import { inputClass } from "../ui";

const KIND_LABEL: Record<TimelineWarning["kind"], string> = {
  velocity: "speed",
  start_home: "start",
  end_home: "end",
  limit: "limit",
};

export default function WarningsList({
  warnings,
  threshold,
  frameIds,
}: {
  warnings: TimelineWarning[];
  threshold: number;
  frameIds: string[];
}) {
  // Local text so a partially typed threshold isn't rejected mid-keystroke.
  const [thresholdText, setThresholdText] = useState(() => String(threshold));

  return (
    <div className="flex h-[104px] shrink-0 flex-col border-t border-[var(--border)] bg-[var(--panel-sunken)]">
      <div className="flex h-7 shrink-0 items-center gap-2 px-2">
        <span className="text-[10px] font-semibold tracking-wider text-[var(--text-secondary)] uppercase">
          Warnings
        </span>
        <span
          className={
            warnings.length
              ? "text-[11px] text-[var(--warn-fg-2)]"
              : "text-[11px] text-[var(--text-muted)]"
          }
        >
          {warnings.length || "none"}
        </span>
        <span className="ml-auto text-[10px] text-[var(--text-secondary)]">
          peak velocity limit
        </span>
        <input
          type="number"
          min={0.1}
          max={50}
          step={0.1}
          value={thresholdText}
          onChange={(e) => {
            setThresholdText(e.target.value);
            const n = Number(e.target.value);
            if (Number.isFinite(n) && n > 0) {
              useTimelineStore.getState().setVelocityThreshold(n);
            }
          }}
          onBlur={() => setThresholdText(String(useTimelineStore.getState().velocityThreshold))}
          title={`rad/s ceiling for the per-transition velocity check (default ${DEFAULT_VELOCITY_THRESHOLD})`}
          className={inputClass + " w-16 text-right font-mono tabular-nums"}
        />
        <span className="text-[10px] text-[var(--text-muted)]">rad/s</span>
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto px-2 pb-1">
        {warnings.length === 0 ? (
          <div className="py-2 text-[11px] text-[var(--text-muted)]">
            Nothing to flag. Warnings are advisory — export is never blocked.
          </div>
        ) : (
          warnings.map((w, i) => (
            <button
              key={i}
              type="button"
              onClick={() => {
                const id = frameIds[w.frameIndex];
                if (id) useTimelineStore.getState().selectFrame(id);
              }}
              className="flex w-full items-baseline gap-2 rounded px-1 py-0.5 text-left hover:bg-[var(--hover-overlay)]"
            >
              <span className="shrink-0 text-[var(--warn-fg-3)]">⚠</span>
              <span className="w-[42px] shrink-0 font-mono text-[9px] tracking-wide text-[var(--text-secondary)] uppercase">
                {KIND_LABEL[w.kind]}
              </span>
              <span className="min-w-0 flex-1 text-[11px] text-[var(--text-dim)]">{w.message}</span>
            </button>
          ))
        )}
      </div>
    </div>
  );
}
