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
      ? "border-[var(--accent-edge)] bg-[var(--accent-fill)] text-[var(--accent-fg)] hover:border-[var(--accent-500)] hover:bg-[var(--accent-fill-hover)]"
      : tone === "danger"
        ? "border-[var(--border-strong)] bg-[var(--panel-raised)] text-[var(--text-body)] hover:border-[var(--danger-edge)] hover:bg-[var(--danger-fill)] hover:text-[var(--danger-fg-2)]"
        : "border-[var(--border-strong)] bg-[var(--panel-raised)] text-[var(--text-body)] hover:border-[var(--border-hover)] hover:bg-[var(--panel-raised-hover)] hover:text-[var(--text-strong)]";
  const activeClass = active
    ? " border-[var(--accent-500)] bg-[var(--accent-fill-strong)] text-[var(--accent-fg)]"
    : "";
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
    <span className="text-[10px] font-semibold tracking-wider text-[var(--text-secondary)] uppercase">
      {children}
    </span>
  );
}

export const inputClass =
  "rounded border border-[var(--border-strong)] bg-[var(--input-bg)] px-1.5 py-1 text-[11px] text-[var(--text-primary)] outline-none focus:border-[var(--accent-500)] disabled:opacity-40";
