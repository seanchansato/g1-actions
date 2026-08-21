import { useEffect, useRef, useState } from "react";
import { fmt, radToDeg } from "../lib/math";
import type { JointMeta } from "../lib/types";
import { useRobotStore } from "../store/robotStore";

interface Props {
  meta: JointMeta;
  locked: boolean;
}

export default function JointRow({ meta, locked }: Props) {
  const value = useRobotStore((s) => s.values[meta.name] ?? 0);
  const selected = useRobotStore((s) => s.selected === meta.name);
  const setValue = useRobotStore((s) => s.setValue);
  const selectJoint = useRobotStore((s) => s.selectJoint);

  const [lo, hi] = meta.range;
  const [text, setText] = useState(() => value.toFixed(4));
  const editing = useRef(false);

  // Keep the numeric box in sync with the store unless the user is typing in it.
  useEffect(() => {
    if (!editing.current) setText(value.toFixed(4));
  }, [value]);

  const commit = (raw: string) => {
    const n = Number(raw);
    if (Number.isFinite(n)) setValue(meta.name, n);
  };

  const shortName = meta.name.replace(/^(left|right)_/, "");

  return (
    <div
      onPointerDown={() => selectJoint(meta.name)}
      className={
        "cursor-default border-l-2 px-2.5 py-1.5 transition-colors " +
        (selected
          ? "border-[var(--accent-400)] bg-[var(--accent-fill-soft)]"
          : "border-transparent hover:bg-[var(--hover-overlay-weak)]")
      }
    >
      <div className="flex items-baseline justify-between gap-2">
        <span
          className={
            "truncate font-mono text-[11px] " +
            (selected ? "text-[var(--accent-fg-2)]" : "text-[var(--text-body)]")
          }
          title={meta.joint_name}
        >
          {shortName}
        </span>
        <div className="flex shrink-0 items-baseline gap-1.5">
          <span className="text-[10px] text-[var(--text-secondary)] tabular-nums">
            {fmt(radToDeg(value), 1)}°
          </span>
          <input
            type="number"
            step={0.001}
            min={lo}
            max={hi}
            disabled={locked}
            value={text}
            onFocus={() => (editing.current = true)}
            onBlur={() => {
              editing.current = false;
              commit(text);
              setText((useRobotStore.getState().values[meta.name] ?? 0).toFixed(4));
            }}
            onChange={(e) => {
              setText(e.target.value);
              commit(e.target.value);
            }}
            onKeyDown={(e) => {
              if (e.key === "Enter") (e.target as HTMLInputElement).blur();
            }}
            className="w-[68px] rounded border border-[var(--border-strong)] bg-[var(--input-bg)] px-1 py-0.5 text-right font-mono text-[11px] text-[var(--text-primary)] tabular-nums outline-none focus:border-[var(--accent-500)] disabled:opacity-40"
          />
        </div>
      </div>

      <div className="mt-1 flex items-center gap-1.5">
        <span className="w-[42px] shrink-0 text-right font-mono text-[9px] text-[var(--text-muted)] tabular-nums">
          {lo.toFixed(2)}
        </span>
        <input
          type="range"
          min={lo}
          max={hi}
          step={0.001}
          value={value}
          disabled={locked}
          onChange={(e) => setValue(meta.name, Number(e.target.value))}
          className="min-w-0 flex-1"
        />
        <span className="w-[42px] shrink-0 font-mono text-[9px] text-[var(--text-muted)] tabular-nums">
          {hi.toFixed(2)}
        </span>
      </div>
    </div>
  );
}
