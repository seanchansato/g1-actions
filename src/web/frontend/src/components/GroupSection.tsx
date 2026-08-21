import { useState } from "react";
import { GROUP_LABELS, type JointGroup, type JointMeta } from "../lib/types";
import { useRobotStore } from "../store/robotStore";
import JointRow from "./JointRow";

function LockIcon({ locked }: { locked: boolean }) {
  return (
    <svg viewBox="0 0 16 16" className="h-3.5 w-3.5" fill="none" stroke="currentColor" strokeWidth={1.4}>
      <rect x="3.5" y="7" width="9" height="6.5" rx="1.2" />
      {locked ? (
        <path d="M5.5 7V5a2.5 2.5 0 0 1 5 0v2" />
      ) : (
        <path d="M5.5 7V5a2.5 2.5 0 0 1 4.9-.6" />
      )}
    </svg>
  );
}

function Chevron({ open }: { open: boolean }) {
  return (
    <svg
      viewBox="0 0 16 16"
      className={"h-3 w-3 transition-transform " + (open ? "rotate-90" : "")}
      fill="none"
      stroke="currentColor"
      strokeWidth={1.6}
    >
      <path d="M6 3.5 10.5 8 6 12.5" />
    </svg>
  );
}

interface Props {
  group: JointGroup;
  joints: JointMeta[];
  defaultOpen: boolean;
}

export default function GroupSection({ group, joints, defaultOpen }: Props) {
  const [open, setOpen] = useState(defaultOpen);
  const locked = useRobotStore((s) => s.lockedGroups.has(group));
  const toggleLock = useRobotStore((s) => s.toggleLock);
  // A loaded recording drives the pose, so nothing in here is editable.
  const readOnly = useRobotStore((s) => s.readOnly);

  return (
    <section className="border-b border-[#20242c]">
      <div
        className={
          "flex h-8 items-center gap-1.5 px-2 " + (locked ? "bg-amber-500/[0.07]" : "bg-[#151920]")
        }
      >
        <button
          type="button"
          onClick={() => setOpen((v) => !v)}
          className="flex min-w-0 flex-1 items-center gap-1.5 text-left text-zinc-400 hover:text-zinc-200"
        >
          <Chevron open={open} />
          <span className="truncate text-[11px] font-semibold tracking-wide uppercase">
            {GROUP_LABELS[group]}
          </span>
          <span className="text-[10px] text-zinc-600">{joints.length}</span>
        </button>
        <button
          type="button"
          onClick={() => toggleLock(group)}
          disabled={readOnly}
          title={
            locked
              ? "Unlock group (joints become editable again)"
              : "Lock group — pins joints to STANDING_BASE and excludes them from export"
          }
          className={
            "rounded p-1 transition-colors " +
            (locked
              ? "bg-amber-500/15 text-amber-400 hover:bg-amber-500/25"
              : "text-zinc-600 hover:bg-white/5 hover:text-zinc-300")
          }
        >
          <LockIcon locked={locked} />
        </button>
      </div>

      {open && (
        <div className={locked || readOnly ? "opacity-60" : ""}>
          {joints.map((j) => (
            <JointRow key={j.name} meta={j} locked={locked || readOnly} />
          ))}
        </div>
      )}
    </section>
  );
}
