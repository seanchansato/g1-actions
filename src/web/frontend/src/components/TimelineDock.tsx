/**
 * Docked bottom strip: the keyframe timeline.
 *
 * Owns the playback clock (requestAnimationFrame), the spacebar shortcut and
 * the "editing joints updates the selected keyframe" subscription. Everything
 * numeric lives in lib/keyframes.ts + lib/validate.ts.
 */
import { useEffect, useMemo, useState } from "react";
import { totalDuration } from "../lib/keyframes";
import { validateTimeline, warningsByFrame } from "../lib/validate";
import { useRobotStore } from "../store/robotStore";
import { isApplyingPose, timelineDuration, useTimelineStore } from "../store/timelineStore";
import { usePoseContext } from "../store/usePoseContext";
import KeyframeTrack from "./timeline/KeyframeTrack";
import RecordingLane from "./timeline/RecordingLane";
import TimelineToolbar from "./timeline/TimelineToolbar";
import WarningsList from "./timeline/WarningsList";

const DOCK_H = 220;
const WARNINGS_H = 104;

export default function TimelineDock() {
  const frames = useTimelineStore((s) => s.frames);
  const selectedFrame = useTimelineStore((s) => s.selectedFrame);
  const playhead = useTimelineStore((s) => s.playhead);
  const playing = useTimelineStore((s) => s.playing);
  const looping = useTimelineStore((s) => s.looping);
  const recording = useTimelineStore((s) => s.readOnlyRecording);
  const threshold = useTimelineStore((s) => s.velocityThreshold);
  const ready = useRobotStore((s) => s.status === "ready");
  const { canon, homeCtrl, baseCtrl, lockedIndices } = usePoseContext();

  const [warningsOpen, setWarningsOpen] = useState(false);

  const selected = useMemo(
    () => frames.find((f) => f.id === selectedFrame) ?? null,
    [frames, selectedFrame],
  );

  const warnings = useMemo(() => {
    if (recording || !canon.length) return [];
    return validateTimeline({
      frames,
      joints: canon,
      homeCtrl,
      baseCtrl,
      lockedIndices,
      velocityThreshold: threshold,
    });
  }, [frames, canon, homeCtrl, baseCtrl, lockedIndices, threshold, recording]);

  const perFrame = useMemo(() => warningsByFrame(warnings), [warnings]);

  // Editing a joint rewrites the selected keyframe — unless the timeline is
  // the one driving the pose (playback, scrub, block selection, group lock).
  //
  // Only the joints that actually moved are handed over: robotStore.values is
  // the *live* pose, which after playback or a scrub is a playhead pose rather
  // than the selected frame's, so snapshotting all 29 channels would replace
  // the frame wholesale on the next single-joint tweak.
  useEffect(
    () =>
      useRobotStore.subscribe((state, prev) => {
        if (state.values === prev.values) return;
        if (isApplyingPose()) return;
        const changed: string[] = [];
        for (const name of Object.keys(state.values)) {
          if (state.values[name] !== prev.values[name]) changed.push(name);
        }
        if (!changed.length) return;
        useTimelineStore.getState().captureIntoSelected(changed);
      }),
    [],
  );

  // Real-time playback clock.
  useEffect(() => {
    if (!playing) return;
    let raf = 0;
    let last = performance.now();
    const tick = (now: number) => {
      const dt = (now - last) / 1000;
      last = now;
      const s = useTimelineStore.getState();
      const total = timelineDuration(s);
      if (total <= 0) {
        s.setPlaying(false);
        return;
      }
      let t = s.playhead + dt;
      if (t >= total) {
        if (s.looping) {
          t = t % total;
        } else {
          s.setPlayhead(total);
          s.setPlaying(false);
          return;
        }
      }
      s.setPlayhead(t);
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [playing]);

  // Spacebar toggles playback (unless a text field has focus).
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.code !== "Space" || e.repeat || e.metaKey || e.ctrlKey || e.altKey) return;
      const el = e.target as HTMLElement | null;
      if (
        el &&
        (el.tagName === "INPUT" ||
          el.tagName === "TEXTAREA" ||
          el.tagName === "SELECT" ||
          el.isContentEditable)
      ) {
        return;
      }
      e.preventDefault();
      useTimelineStore.getState().togglePlay();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  const total = recording ? recording.duration_s : totalDuration(frames);
  const showWarnings = warningsOpen && !recording;

  return (
    <footer
      className="flex shrink-0 flex-col border-t border-[var(--border)] bg-[var(--panel-bg)]"
      style={{ height: DOCK_H + (showWarnings ? WARNINGS_H : 0) }}
    >
      {recording ? (
        <>
          <div className="flex h-9 shrink-0 items-center gap-1.5 border-b border-[var(--border)] px-2">
            <span className="text-[10px] font-semibold tracking-wider text-[var(--text-secondary)] uppercase">
              Playback
            </span>
            <div className="ml-auto flex items-center gap-1.5">
              <span className="font-mono text-[11px] text-[var(--text-dim)] tabular-nums">
                {playhead.toFixed(2)} / {total.toFixed(2)} s
              </span>
              <button
                type="button"
                onClick={() => useTimelineStore.getState().setLooping(!looping)}
                className={
                  "rounded border px-2 py-1 text-[11px] " +
                  (looping
                    ? "border-[var(--accent-500)] bg-[var(--accent-fill-strong)] text-[var(--accent-fg)]"
                    : "border-[var(--border-strong)] bg-[var(--panel-raised)] text-[var(--text-body)]")
                }
              >
                loop
              </button>
              <button
                type="button"
                onClick={() => useTimelineStore.getState().togglePlay()}
                className="rounded border border-[var(--accent-edge)] bg-[var(--accent-fill)] px-2 py-1 text-[11px] text-[var(--accent-fg)]"
              >
                {playing ? "pause" : "play"}
              </button>
            </div>
          </div>
          <RecordingLane rec={recording} playhead={playhead} />
        </>
      ) : (
        <>
          <TimelineToolbar
            frames={frames}
            selected={selected}
            playhead={playhead}
            total={total}
            playing={playing}
            looping={looping}
            readOnly={false}
            ready={ready}
            warningCount={warnings.length}
            warningsOpen={warningsOpen}
            onToggleWarnings={() => setWarningsOpen((v) => !v)}
          />
          <KeyframeTrack
            frames={frames}
            selectedFrame={selectedFrame}
            playhead={playhead}
            playing={playing}
            warningsByFrame={perFrame}
          />
          {showWarnings && (
            <WarningsList
              warnings={warnings}
              threshold={threshold}
              frameIds={frames.map((f) => f.id)}
            />
          )}
        </>
      )}
    </footer>
  );
}
