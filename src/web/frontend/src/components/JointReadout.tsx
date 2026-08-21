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
      <div className="pointer-events-none absolute bottom-3 left-3 rounded border border-[#262b34] bg-[#101318]/85 px-2.5 py-1.5 text-[11px] text-zinc-500 backdrop-blur-sm">
        Click a link to select its joint
      </div>
    );
  }

  return (
    <div className="pointer-events-none absolute bottom-3 left-3 min-w-[210px] rounded border border-sky-500/40 bg-[#101318]/90 px-3 py-2 backdrop-blur-sm">
      <div className="flex items-baseline gap-2">
        <span className="font-mono text-[12px] font-semibold text-sky-300">{meta.name}</span>
        {locked && (
          <span className="rounded bg-amber-500/15 px-1 text-[9px] tracking-wide text-amber-400 uppercase">
            locked
          </span>
        )}
      </div>
      <div className="mt-0.5 font-mono text-[11px] text-zinc-200 tabular-nums">
        {fmt(value, 4)} rad
        <span className="mx-1.5 text-zinc-600">|</span>
        {fmt(radToDeg(value), 2)}°
      </div>
      <div className="mt-1 font-mono text-[10px] text-zinc-500 tabular-nums">
        range [{meta.range[0].toFixed(4)}, {meta.range[1].toFixed(4)}]
      </div>
      <div className="mt-0.5 text-[10px] text-zinc-600">
        {GROUP_LABELS[meta.group]} · axis [{meta.axis.join(", ")}] · idx {meta.index}
      </div>
    </div>
  );
}
