/** Shared compact controls for the timeline and action panels. */
import type { ReactNode } from "react";

export function TinyButton({
  onClick,
  disabled,
  title,
  active,
  tone = "default",
  className = "",
  children,
}: {
  onClick?: () => void;
  disabled?: boolean;
  title?: string;
  active?: boolean;
  tone?: "default" | "primary" | "danger";
  className?: string;
  children: ReactNode;
}) {
  const toneClass =
    tone === "primary"
      ? "border-sky-600/60 bg-sky-500/15 text-sky-200 hover:border-sky-500 hover:bg-sky-500/25"
      : tone === "danger"
        ? "border-[#333a45] bg-[#1b1f26] text-zinc-300 hover:border-red-500/60 hover:bg-red-500/15 hover:text-red-300"
        : "border-[#333a45] bg-[#1b1f26] text-zinc-300 hover:border-[#4a5462] hover:bg-[#242a33] hover:text-zinc-100";
  const activeClass = active ? " border-sky-500 bg-sky-500/20 text-sky-200" : "";
  return (
    <button
      type="button"
      onClick={onClick}
      disabled={disabled}
      title={title}
      className={
        "rounded border px-2 py-1 text-[11px] font-medium whitespace-nowrap transition-colors disabled:cursor-not-allowed disabled:opacity-40 " +
        toneClass +
        activeClass +
        " " +
        className
      }
    >
      {children}
    </button>
  );
}

export function PanelLabel({ children }: { children: ReactNode }) {
  return (
    <span className="text-[10px] font-semibold tracking-wider text-zinc-500 uppercase">
      {children}
    </span>
  );
}

export const inputClass =
  "rounded border border-[#333a45] bg-[#0f1216] px-1.5 py-1 text-[11px] text-zinc-200 outline-none focus:border-sky-500 disabled:opacity-40";
