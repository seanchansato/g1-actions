/**
 * Snapshot undo/redo for the keyframe timeline.
 *
 * The undoable document is tiny — `{frames, selectedFrame}` — so every entry is
 * a plain structural snapshot rather than a diff. Frame objects and their `ctrl`
 * arrays are shared by reference: every mutation in timelineStore replaces them
 * (`[...frames]`, `{...f, ...patch}`, `canon.map(...)`, `ctrl.slice()`), so a
 * stored snapshot can never be edited out from under the stack. Only the frames
 * *array* is copied, as cheap insurance against a caller of `setFrames` holding
 * on to the array it handed in.
 *
 * Coalescing: joint drags (slider or viewport) stream a `captureIntoSelected`
 * per pointer-move, and edge-resizing a block streams a `updateFrame` duration
 * per pointer-move. Pushing an entry each time would make one gesture cost
 * dozens of undos. Consecutive pushes carrying the same non-null `key` within
 * COALESCE_MS of the previous one fold into the entry already on the stack: the
 * timestamp advances (so a continuous gesture keeps merging) but the snapshot
 * stays the ORIGINAL pre-gesture state, which is what a single undo must
 * restore. Discrete ops push with `key = null` and never merge.
 */
import type { TimelineFrame } from "../lib/keyframes";

/** The slice of timeline state undo/redo restores. */
export interface TimelineSnapshot {
  frames: TimelineFrame[];
  selectedFrame: string | null;
}

/** Maximum number of undo steps kept; the oldest is dropped past this. */
export const MAX_HISTORY = 100;

/** Pushes with the same key inside this window merge into one entry. */
export const COALESCE_MS = 800;

interface Entry {
  snap: TimelineSnapshot;
  /** Coalescing key, or null for a discrete op that never merges. */
  key: string | null;
  /** Timestamp of the most recent push that landed on this entry. */
  t: number;
}

export class TimelineHistory {
  private undoStack: Entry[] = [];
  private redoStack: Entry[] = [];

  get canUndo(): boolean {
    return this.undoStack.length > 0;
  }

  get canRedo(): boolean {
    return this.redoStack.length > 0;
  }

  /** Number of undo entries — exposed for tests and debugging. */
  get depth(): number {
    return this.undoStack.length;
  }

  get redoDepth(): number {
    return this.redoStack.length;
  }

  /**
   * Record the state that existed *before* a mutation. Call this from the
   * mutating action, after its early-out guards and before its `set`.
   */
  push(snap: TimelineSnapshot, key: string | null = null): void {
    const now = Date.now();
    const last = this.undoStack[this.undoStack.length - 1];
    if (key !== null && last && last.key === key && now - last.t <= COALESCE_MS) {
      // Same gesture still running: keep its original pre-gesture snapshot.
      last.t = now;
      this.redoStack.length = 0;
      return;
    }
    this.undoStack.push({
      snap: { frames: snap.frames.slice(), selectedFrame: snap.selectedFrame },
      key,
      t: now,
    });
    if (this.undoStack.length > MAX_HISTORY) this.undoStack.shift();
    this.redoStack.length = 0;
  }

  /**
   * Pop the previous state, banking `current` for redo. Returns null when the
   * stack is empty (the caller must then leave the store untouched).
   */
  undo(current: TimelineSnapshot): TimelineSnapshot | null {
    const entry = this.undoStack.pop();
    if (!entry) return null;
    // Banked entries carry no key: a gesture must never merge across a restore.
    this.redoStack.push({ snap: current, key: null, t: 0 });
    return entry.snap;
  }

  redo(current: TimelineSnapshot): TimelineSnapshot | null {
    const entry = this.redoStack.pop();
    if (!entry) return null;
    this.undoStack.push({ snap: current, key: null, t: 0 });
    return entry.snap;
  }

  clear(): void {
    this.undoStack.length = 0;
    this.redoStack.length = 0;
  }
}

/** The timeline's history. Single document, so a single module-level stack. */
export const timelineHistory = new TimelineHistory();
