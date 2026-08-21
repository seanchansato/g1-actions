import { fmt, radToDeg } from "../lib/math";
import { GROUP_LABELS } from "../lib/types";
import { useRobotStore } from "../store/robotStore";

/** Floating readout for the currently selected joint. */
export default function JointReadout() {
  const selected = useRobotStore((s) => s.selected);
  const meta = useRobotStore((s) => (s.selected ? s.byName[s.selected] : undefined));
  const value = useRobotStore((s) => (s.selected ? (s.values[s.selected] ?? 0) : 0));
  const locked = useRobotStore((s) => !!meta && s.lockedGroups.has(meta.group));

  if (!selected || !meta) {
    return (
      <div className="pointer-events-none absolute bottom-3 left-3 rounded border border-[var(--border)] bg-[var(--overlay-bg)] px-2.5 py-1.5 text-[11px] text-[var(--text-secondary)] backdrop-blur-sm">
        Click a link to select its joint
      </div>
    );
  }

  return (
    <div className="pointer-events-none absolute bottom-3 left-3 min-w-[210px] rounded border border-[var(--accent-edge-soft)] bg-[var(--overlay-bg-strong)] px-3 py-2 backdrop-blur-sm">
      <div className="flex items-baseline gap-2">
        <span className="font-mono text-[12px] font-semibold text-[var(--accent-fg-2)]">
          {meta.name}
        </span>
        {locked && (
          <span className="rounded bg-[var(--warn-fill)] px-1 text-[9px] tracking-wide text-[var(--warn-fg-3)] uppercase">
            locked
          </span>
        )}
      </div>
      <div className="mt-0.5 font-mono text-[11px] text-[var(--text-primary)] tabular-nums">
        {fmt(value, 4)} rad
        <span className="mx-1.5 text-[var(--text-muted)]">|</span>
        {fmt(radToDeg(value), 2)}°
      </div>
      <div className="mt-1 font-mono text-[10px] text-[var(--text-secondary)] tabular-nums">
        range [{meta.range[0].toFixed(4)}, {meta.range[1].toFixed(4)}]
      </div>
      <div className="mt-0.5 text-[10px] text-[var(--text-muted)]">
        {GROUP_LABELS[meta.group]} · axis [{meta.axis.join(", ")}] · idx {meta.index}
      </div>
    </div>
  );
}
