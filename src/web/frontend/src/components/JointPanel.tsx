import { useMemo } from "react";
import { DEFAULT_EXPANDED, GROUP_ORDER, type JointGroup, type JointMeta } from "../lib/types";
import { useRobotStore } from "../store/robotStore";
import GroupSection from "./GroupSection";

export default function JointPanel() {
  const joints = useRobotStore((s) => s.joints);
  const readOnly = useRobotStore((s) => s.readOnly);

  const grouped = useMemo(() => {
    const map = new Map<JointGroup, JointMeta[]>();
    for (const g of GROUP_ORDER) map.set(g, []);
    for (const j of joints) {
      if (!map.has(j.group)) map.set(j.group, []);
      map.get(j.group)!.push(j);
    }
    // Preserve the API's joint ordering inside each group.
    for (const list of map.values()) list.sort((a, b) => a.index - b.index);
    return map;
  }, [joints]);

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="flex h-8 shrink-0 items-center justify-between border-b border-[var(--border)] px-2.5">
        <span className="text-[10px] font-semibold tracking-wider text-[var(--text-secondary)] uppercase">
          Joints
        </span>
        {readOnly ? (
          <span className="rounded bg-[var(--warn-fill)] px-1.5 py-0.5 text-[9px] font-semibold tracking-wide text-[var(--warn-fg-2)] uppercase">
            recording — read-only
          </span>
        ) : (
          <span className="text-[10px] text-[var(--text-muted)]">{joints.length} DOF</span>
        )}
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto">
        {GROUP_ORDER.map((g) => {
          const list = grouped.get(g) ?? [];
          if (!list.length) return null;
          return (
            <GroupSection
              key={g}
              group={g}
              joints={list}
              defaultOpen={DEFAULT_EXPANDED.includes(g)}
            />
          );
        })}
      </div>
    </div>
  );
}
