import { useEffect } from "react";
import ActionPanel from "./components/ActionPanel";
import Header from "./components/Header";
import JointPanel from "./components/JointPanel";
import TimelineDock from "./components/TimelineDock";
import Viewport from "./components/Viewport";
import { useRobotStore } from "./store/robotStore";

export default function App() {
  const load = useRobotStore((s) => s.load);
  const status = useRobotStore((s) => s.status);
  const error = useRobotStore((s) => s.error);
  const readOnly = useRobotStore((s) => s.readOnly);

  useEffect(() => {
    void load();
  }, [load]);

  return (
    <div className="flex h-full flex-col overflow-hidden bg-[var(--app-bg)] text-[var(--text-body)]">
      <Header />
      <div className="flex min-h-0 flex-1">
        <main className="relative min-w-0 flex-1">
          {readOnly && (
            <div className="pointer-events-none absolute top-2 left-1/2 z-10 -translate-x-1/2 rounded border border-[var(--warn-edge)] bg-[var(--warn-fill)] px-2 py-1 text-[11px] font-medium text-[var(--warn-fg)] backdrop-blur-sm">
              recording — read-only
            </div>
          )}
          {status === "ready" ? (
            <Viewport />
          ) : (
            <div className="flex h-full items-center justify-center text-xs text-[var(--text-secondary)]">
              {status === "error" ? (
                <div className="max-w-md text-center">
                  <div className="mb-1 font-medium text-[var(--danger-fg)]">
                    Failed to load robot model
                  </div>
                  <div className="font-mono text-[11px] break-all text-[var(--text-secondary)]">
                    {error}
                  </div>
                  <div className="mt-2 text-[var(--text-muted)]">
                    Is the backend running on http://127.0.0.1:8410?
                  </div>
                </div>
              ) : (
                "Loading model…"
              )}
            </div>
          )}
        </main>
        <aside className="flex w-[340px] shrink-0 flex-col border-l border-[var(--border)] bg-[var(--panel-alt)]">
          <JointPanel />
          <ActionPanel />
        </aside>
      </div>
      <TimelineDock />
    </div>
  );
}
