import { useMemo } from "react";
import { DEFAULT_EXPANDED, GROUP_ORDER, type JointGroup, type JointMeta } from "../lib/types";
import { useRobotStore } from "../store/robotStore";
import GroupSection from "./GroupSection";

/** The non-arm groups the master lock switch controls together. */
const BODY_GROUPS: JointGroup[] = ["waist", "right_leg", "left_leg"];

/** Small track+knob switch locking waist and both legs as one unit. */
function BodyLockSwitch() {
  const lockedGroups = useRobotStore((s) => s.lockedGroups);
  const toggleLock = useRobotStore((s) => s.toggleLock);
  const readOnly = useRobotStore((s) => s.readOnly);
  const allLocked = BODY_GROUPS.every((g) => lockedGroups.has(g));

  const toggle = () => {
    // Bring every body group to the switch's new state; groups already there
    // (via their own padlock) are left alone.
    for (const g of BODY_GROUPS) {
      if (lockedGroups.has(g) !== !allLocked) toggleLock(g);
    }
  };

  return (
    <button
      type="button"
      onClick={toggle}
      disabled={readOnly}
      title="Lock waist and legs to the standing pose (arm-only actions)"
      className="flex items-center gap-1.5 disabled:cursor-not-allowed disabled:opacity-40"
    >
      <span className="text-[10px] text-[var(--text-secondary)]">Waist + legs lock</span>
      <span
        className={
          "relative h-3.5 w-6 rounded-full border transition-colors " +
          (allLocked
            ? "border-[var(--accent-500)] bg-[var(--accent-fill-strong)]"
            : "border-[var(--border-strong)] bg-[var(--panel-raised)]")
        }
      >
        <span
          className={
            "absolute top-1/2 h-2.5 w-2.5 -translate-y-1/2 rounded-full transition-all " +
            (allLocked
              ? "left-[13px] bg-[var(--accent-400)]"
              : "left-[2px] bg-[var(--text-muted)]")
          }
        />
      </span>
    </button>
  );
}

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
          <BodyLockSwitch />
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
