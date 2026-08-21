import { useEffect, useRef } from "react";
import { useRobotStore } from "../store/robotStore";

/** Radians per pixel of horizontal mouse travel. Fine tuning is done in the panel. */
export const DRAG_SENSITIVITY = 0.01;

interface DragState {
  name: string;
  startX: number;
  startValue: number;
}

export type BeginDrag = (name: string, clientX: number) => void;

/**
 * Drag-to-rotate for the selected joint.
 *
 * Pointer-down on a mesh selects that mesh's owning joint and arms a drag;
 * horizontal movement then maps to a joint-angle delta (hard-clamped to range
 * by the store). Orbit controls are suspended for the duration.
 */
export function useJointDrag(): BeginDrag {
  const drag = useRef<DragState | null>(null);

  useEffect(() => {
    const onMove = (e: PointerEvent) => {
      const d = drag.current;
      if (!d) return;
      const delta = (e.clientX - d.startX) * DRAG_SENSITIVITY;
      useRobotStore.getState().setValue(d.name, d.startValue + delta);
    };
    const onEnd = () => {
      if (!drag.current) return;
      drag.current = null;
      useRobotStore.getState().setDragging(false);
    };
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onEnd);
    window.addEventListener("pointercancel", onEnd);
    return () => {
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onEnd);
      window.removeEventListener("pointercancel", onEnd);
    };
  }, []);

  return (name: string, clientX: number) => {
    const s = useRobotStore.getState();
    s.selectJoint(name);
    // Locked groups and recording preview are not draggable.
    if (s.readOnly || s.isJointLocked(name)) return;
    drag.current = { name, startX: clientX, startValue: s.values[name] ?? 0 };
    s.setDragging(true);
  };
}
