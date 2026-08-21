/**
 * "The pose being written is not a user edit" flag.
 *
 * TimelineDock subscribes to robotStore.values and folds every change into the
 * selected keyframe. Some writes must not be captured: the timeline driving the
 * pose (playback, scrubbing, selecting a block) and locking a group, which
 * substitutes STANDING_BASE for display only.
 *
 * It lives in its own module because both stores need it and timelineStore
 * already imports robotStore — putting it in either store would make that
 * dependency circular.
 */
let applyingPose = false;

/** True while a non-user write to robotStore.values is in flight. */
export const isApplyingPose = (): boolean => applyingPose;

/** Run `fn` with the flag raised. Re-entrant and exception-safe. */
export function withApplyingPose<T>(fn: () => T): T {
  const prev = applyingPose;
  applyingPose = true;
  try {
    return fn();
  } finally {
    applyingPose = prev;
  }
}
