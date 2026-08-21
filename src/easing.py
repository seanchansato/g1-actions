"""
Easing curves for keyframe transitions.

This module is the single Python source of truth for the v2 keyframe
schema's "easing" field — playback, baking and the studio frontend must
all agree, so the formulas below are mirrored verbatim by the TypeScript
twin in the frontend.  Every curve maps t in [0, 1] to [0, 1] with
f(0) = 0 and f(1) = 1.

    from easing import get_easing
    fn = get_easing("smoothstep")
    alpha = fn(step / steps)
"""
import math
import sys


def linear(t):
    """No easing — constant velocity."""
    return t


def smoothstep(t):
    """Classic 3t^2 - 2t^3 ease-in-out.  The default everywhere."""
    return t * t * (3.0 - 2.0 * t)


def cosine(t):
    """Cosine ease-in-out — slightly softer ends than smoothstep."""
    return (1 - math.cos(math.pi * t)) / 2


def ease_in(t):
    """Quadratic ease-in — starts slow, ends at full speed."""
    return t * t


def ease_out(t):
    """Quadratic ease-out — starts at full speed, settles gently."""
    return 1 - (1 - t) ** 2


EASINGS = {
    "linear":     linear,
    "smoothstep": smoothstep,
    "cosine":     cosine,
    "ease_in":    ease_in,
    "ease_out":   ease_out,
}

DEFAULT_EASING = "smoothstep"


def get_easing(name=None):
    """Return the easing function for name.

    None (the field was omitted) yields the default, smoothstep.  An
    unknown name also yields smoothstep but complains on stderr — a typo
    in a keyframe file should be visible without aborting playback.
    """
    if name is None:
        return EASINGS[DEFAULT_EASING]
    fn = EASINGS.get(name)
    if fn is None:
        print(f"easing: unknown easing '{name}', using {DEFAULT_EASING}",
              file=sys.stderr)
        return EASINGS[DEFAULT_EASING]
    return fn
