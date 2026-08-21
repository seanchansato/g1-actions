import { useRobotStore } from "../store/robotStore";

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
      className="rounded border border-[#333a45] bg-[#1b1f26] px-2.5 py-1 text-[11px] font-medium text-zinc-300 transition-colors hover:border-[#4a5462] hover:bg-[#242a33] hover:text-zinc-100 disabled:cursor-not-allowed disabled:opacity-40"
    >
      {children}
    </button>
  );
}

export default function Header() {
  const readOnly = useRobotStore((s) => s.readOnly);
  const ready = useRobotStore((s) => s.status === "ready" && !readOnly);
  const applyPose = useRobotStore((s) => s.applyPose);
  const mirror = useRobotStore((s) => s.mirror);

  return (
    <header className="flex h-11 shrink-0 items-center gap-3 border-b border-[#262b34] bg-[#101318] px-3">
      <div className="flex items-center gap-2">
        <img src="/openmind-mark.png" alt="OpenMind" className="h-6 w-6" draggable={false} />
        <span className="text-[13px] font-semibold tracking-tight text-zinc-100">
          OpenMind Actions
        </span>
        <span className="text-[10px] tracking-wider text-zinc-600 uppercase">G1 · 29-DOF poser</span>
      </div>

      <div className="mx-1 h-5 w-px bg-[#262b34]" />

      <div className="flex items-center gap-1.5">
        <span className="mr-0.5 text-[10px] tracking-wider text-zinc-500 uppercase">Reset</span>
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

      <div className="mx-1 h-5 w-px bg-[#262b34]" />

      <Button
        onClick={mirror}
        disabled={!ready}
        title="Copy right-arm joint values onto the left arm (roll/yaw signs flipped)"
      >
        Mirror R → L
      </Button>

      <div className="ml-auto text-[10px] text-zinc-600">
        {readOnly
          ? "Recording preview — exit read-only in the timeline to edit"
          : "Drag a highlighted joint horizontally to rotate it · space plays the timeline"}
      </div>
    </header>
  );
}
