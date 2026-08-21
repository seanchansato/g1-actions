import { useRobotStore } from "../store/robotStore";
import { useThemeStore } from "../store/theme";

const BUTTON_CLASS =
  "rounded border border-[var(--border-strong)] bg-[var(--panel-raised)] font-medium text-[var(--text-body)] transition-colors hover:border-[var(--border-hover)] hover:bg-[var(--panel-raised-hover)] hover:text-[var(--text-strong)] disabled:cursor-not-allowed disabled:opacity-40";

function Button({
  onClick,
  disabled,
  title,
  children,
}: {
  onClick: () => void;
  disabled?: boolean;
  title?: string;
  children: React.ReactNode;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      disabled={disabled}
      title={title}
      className={BUTTON_CLASS + " px-2.5 py-1 text-[11px]"}
    >
      {children}
    </button>
  );
}

function SunIcon() {
  return (
    <svg
      viewBox="0 0 16 16"
      className="h-3.5 w-3.5"
      fill="none"
      stroke="currentColor"
      strokeWidth={1.4}
      strokeLinecap="round"
    >
      <circle cx="8" cy="8" r="3" />
      <path d="M8 1.5v1.6M8 12.9v1.6M1.5 8h1.6M12.9 8h1.6M3.4 3.4l1.1 1.1M11.5 11.5l1.1 1.1M12.6 3.4l-1.1 1.1M4.5 11.5l-1.1 1.1" />
    </svg>
  );
}

function MoonIcon() {
  return (
    <svg
      viewBox="0 0 16 16"
      className="h-3.5 w-3.5"
      fill="none"
      stroke="currentColor"
      strokeWidth={1.4}
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      <path d="M13.2 9.6A5.6 5.6 0 0 1 6.4 2.8a5.6 5.6 0 1 0 6.8 6.8Z" />
    </svg>
  );
}

function ThemeToggle() {
  const theme = useThemeStore((s) => s.theme);
  const toggleTheme = useThemeStore((s) => s.toggleTheme);
  const dark = theme === "dark";

  return (
    <button
      type="button"
      onClick={toggleTheme}
      title={dark ? "Switch to light mode" : "Switch to dark mode"}
      aria-label={dark ? "Switch to light mode" : "Switch to dark mode"}
      className={BUTTON_CLASS + " flex items-center justify-center p-1.5"}
    >
      {dark ? <SunIcon /> : <MoonIcon />}
    </button>
  );
}

export default function Header() {
  const readOnly = useRobotStore((s) => s.readOnly);
  const ready = useRobotStore((s) => s.status === "ready" && !readOnly);
  const applyPose = useRobotStore((s) => s.applyPose);
  const mirror = useRobotStore((s) => s.mirror);

  return (
    <header className="flex h-11 shrink-0 items-center gap-3 border-b border-[var(--border)] bg-[var(--panel-bg)] px-3">
      <div className="flex items-center gap-2">
        <img src="/openmind-mark.png" alt="OpenMind" className="h-6 w-6" draggable={false} />
        <span className="text-[13px] font-semibold tracking-tight text-[var(--text-strong)]">
          OpenMind Actions
        </span>
        <span className="text-[10px] tracking-wider text-[var(--text-muted)] uppercase">
          G1 · 29-DOF poser
        </span>
      </div>

      <div className="mx-1 h-5 w-px bg-[var(--border)]" />

      <div className="flex items-center gap-1.5">
        <span className="mr-0.5 text-[10px] tracking-wider text-[var(--text-secondary)] uppercase">
          Reset
        </span>
        <Button onClick={() => applyPose("HOME")} disabled={!ready} title="Apply the HOME pose">
          HOME
        </Button>
        <Button
          onClick={() => applyPose("STANDING_BASE")}
          disabled={!ready}
          title="Apply the STANDING_BASE pose"
        >
          STANDING_BASE
        </Button>
      </div>

      <div className="mx-1 h-5 w-px bg-[var(--border)]" />

      <Button
        onClick={mirror}
        disabled={!ready}
        title="Copy right-arm joint values onto the left arm (roll/yaw signs flipped)"
      >
        Mirror R → L
      </Button>

      <div className="ml-auto flex items-center gap-3">
        <ThemeToggle />
        <div className="text-[10px] text-[var(--text-muted)]">
          {readOnly
            ? "Recording preview — exit read-only in the timeline to edit"
            : "Drag a highlighted joint horizontally to rotate it · space plays the timeline"}
        </div>
      </div>
    </header>
  );
}
