"""MediaPipe-based hand detection.

Returns hand positions in the camera's optical frame:
  X right, Y down, Z forward (standard pinhole convention).

With a depth frame the positions are metric (metres).
Without depth, the Z axis is MediaPipe's relative estimate and
XY are scaled to a rough metric approximation.

Two gestures are recognised:

  high_five  open palm facing the camera, fingers up and spread
  handshake  hand held out edge-on with the thumb up and the fingers roughly
             level — what a person actually offers for a handshake

They are deliberately mutually exclusive: the discriminator is which way the
fingers point (up for a high five, level/toward the camera for a handshake),
because the palm normal alone looks similar in both when seen from the front.
"""

import numpy as np

try:
    import mediapipe as mp
    try:
        import mediapipe.solutions.hands as _mp_hands
    except ModuleNotFoundError:
        import mediapipe.python.solutions.hands as _mp_hands
    _HAS_MP = True
except ImportError:
    _HAS_MP = False


# Landmark indices
_WRIST = 0
_FINGER_TIPS = [4, 8, 12, 16, 20]   # thumb, index, middle, ring, pinky tips
_FINGER_MCPS = [2, 5,  9, 13, 17]   # corresponding base knuckles
_FINGER_PIPS = [3, 6, 10, 14, 18]   # first interphalangeal joints
_THUMB_TIP = 4
_INDEX_MCP = 5
_MIDDLE_MCP = 9
_PINKY_MCP = 17
# Landmarks that lie on the palm — their centroid is a good palm-centre estimate
# and a far more reliable place to sample depth than the wrist, which sits on
# the edge of the hand next to the forearm.
_PALM_LANDMARKS = [_WRIST, _INDEX_MCP, _MIDDLE_MCP, _PINKY_MCP]


def _xyz(lm, idx):
    p = lm[idx]
    return np.array([p.x, p.y, p.z], dtype=float)


def _unit(v):
    n = float(np.linalg.norm(v))
    return v / n if n > 1e-9 else np.zeros(3)


def hand_axes(landmarks):
    """
    Local hand frame from the palm landmarks, in MediaPipe's normalised
    coordinates (x right, y down, z toward the camera negative).

    Returns (fingers, palm_normal) as unit vectors.  `fingers` runs from the
    wrist to the middle knuckle; `palm_normal` is perpendicular to the palm
    plane with an arbitrary (handedness-dependent) sign, so only use it through
    sign-free tests or after resolving the sign against something known.
    """
    lm = landmarks.landmark
    wrist = _xyz(lm, _WRIST)
    fingers = _unit(_xyz(lm, _MIDDLE_MCP) - wrist)
    normal = _unit(np.cross(_xyz(lm, _INDEX_MCP) - wrist,
                            _xyz(lm, _PINKY_MCP) - wrist))
    return fingers, normal


# Minimum upward component of the finger axis for a high five.  Without it, a
# hand offered for a handshake also passes the "fingertips in front of the
# wrist" test — its fingers point straight at the camera, which puts every tip
# well forward of the wrist.  A high five is given fingers-up, so requiring that
# separates the two gestures cleanly (image Y grows downward, hence negative).
_HIGH_FIVE_MIN_FINGER_RISE = -0.50


def _is_high_five_pose(landmarks):
    """
    Return True only when the hand shows clear, deliberate high-five intent:
      1. All 4 fingers (excl. thumb) extended past both MCP and PIP joints.
      2. Thumb extended past its MCP.
      3. Palm squarely facing the camera (strict depth threshold).
      4. Fingers spread — adjacent fingertip pairs are not bunched together.
      5. Fingers pointing up, which is what distinguishes a high five from a
         hand held out for a handshake.

    Uses only MediaPipe's normalised 3-D landmarks.
    """
    lm = landmarks.landmark
    wrist = np.array([lm[_WRIST].x, lm[_WRIST].y, lm[_WRIST].z])

    # ── 1. Non-thumb fingers: tip must clear both MCP and PIP ────────────────
    # Checking against PIP (not just MCP) rejects a loosely-open hand.
    for tip_idx, mcp_idx, pip_idx in zip(_FINGER_TIPS[1:], _FINGER_MCPS[1:], _FINGER_PIPS[1:]):
        tip = np.array([lm[tip_idx].x, lm[tip_idx].y, lm[tip_idx].z])
        mcp = np.array([lm[mcp_idx].x, lm[mcp_idx].y, lm[mcp_idx].z])
        pip = np.array([lm[pip_idx].x, lm[pip_idx].y, lm[pip_idx].z])
        d_wrist = np.linalg.norm(tip - wrist)
        if d_wrist <= np.linalg.norm(mcp - wrist):
            return False
        if d_wrist <= np.linalg.norm(pip - wrist):
            return False

    # ── 2. Thumb: tip must clear its MCP ─────────────────────────────────────
    thumb_tip = np.array([lm[4].x, lm[4].y, lm[4].z])
    thumb_mcp = np.array([lm[2].x, lm[2].y, lm[2].z])
    if np.linalg.norm(thumb_tip - wrist) <= np.linalg.norm(thumb_mcp - wrist):
        return False

    # ── 3. Palm facing camera — strict threshold ──────────────────────────────
    # All four non-thumb fingertips must individually be in front (negative Z).
    tip_zs = [lm[i].z for i in _FINGER_TIPS[1:]]  # index, middle, ring, pinky
    if any(z >= -0.05 for z in tip_zs):
        return False

    # ── 4. Fingers spread (not bunched) ──────────────────────────────────────
    # Adjacent non-thumb fingertip pairs must be at least 3 % of image width apart.
    tips_xy = [np.array([lm[i].x, lm[i].y]) for i in _FINGER_TIPS[1:]]
    for a, b in zip(tips_xy, tips_xy[1:]):
        if np.linalg.norm(a - b) < 0.03:
            return False

    # ── 5. Fingers pointing up ───────────────────────────────────────────────
    fingers, _ = hand_axes(landmarks)
    if fingers[1] > _HIGH_FIVE_MIN_FINGER_RISE:
        return False

    return True


# Thresholds for _is_handshake_pose, all on unit vectors in MediaPipe's
# normalised landmark space where +Y is image-down.
_HANDSHAKE_MAX_PALM_TILT = 0.55    # |normal_y| — palm plane must be near-vertical
# |fingers_y| — fingers must be near-level.  Kept below the high-five threshold
# so no hand pose can satisfy both gestures at once.
_HANDSHAKE_MAX_FINGER_TILT = 0.45


def _is_handshake_pose(landmarks):
    """
    Return True when the hand is held out the way a person offers it for a
    handshake:

      1. Index/middle/ring fingers extended (tip past the PIP joint).  Looser
         than the high-five test — an offered hand is relaxed, not splayed.
      2. The palm plane is close to vertical, i.e. its normal is close to
         horizontal.  Sign-free, so it works for either hand.
      3. The thumb sits above the knuckles in the image — a handshake hand is
         rotated thumb-up, which is the clearest single cue.
      4. The fingers are roughly level: not pointing up (that is a high five or
         a wave) and not hanging down (that is a hand at rest).

    Steps 3 and 4 are what separate this from `_is_high_five_pose`; the palm
    normal looks similar in both when the person faces the camera.
    """
    lm = landmarks.landmark
    wrist = _xyz(lm, _WRIST)

    # ── 1. Fingers extended past the PIP joint ───────────────────────────────
    for tip_idx, pip_idx in zip(_FINGER_TIPS[1:4], _FINGER_PIPS[1:4]):
        if (np.linalg.norm(_xyz(lm, tip_idx) - wrist)
                <= np.linalg.norm(_xyz(lm, pip_idx) - wrist)):
            return False

    fingers, normal = hand_axes(landmarks)
    if not fingers.any() or not normal.any():
        return False

    # ── 2. Palm plane near-vertical ──────────────────────────────────────────
    if abs(normal[1]) > _HANDSHAKE_MAX_PALM_TILT:
        return False

    # ── 3. Thumb above the knuckles (image Y grows downward) ─────────────────
    thumb_y = lm[_THUMB_TIP].y
    if thumb_y >= min(lm[_INDEX_MCP].y, lm[_PINKY_MCP].y):
        return False

    # ── 4. Fingers roughly level ─────────────────────────────────────────────
    if abs(fingers[1]) > _HANDSHAKE_MAX_FINGER_TILT:
        return False

    return True


# Gesture name → predicate, so callers can scan for a gesture by name.
GESTURES = {
    "high_five": _is_high_five_pose,
    "handshake": _is_handshake_pose,
}


class HandDetector:
    """
    Detect hands and return their 3-D camera-frame positions.

    Parameters
    ----------
    max_hands : int
        Maximum number of hands to track simultaneously.
    min_detection_confidence : float
    min_tracking_confidence : float
    """

    _DEPTH_PATCH = 4

    def __init__(self, max_hands=2, min_detection_confidence=0.7,
                 min_tracking_confidence=0.5):
        if not _HAS_MP:
            raise ImportError(
                "mediapipe is required.  Install with:  pip install mediapipe"
            )
        self._hands = _mp_hands.Hands(
            static_image_mode=False,
            max_num_hands=max_hands,
            min_detection_confidence=min_detection_confidence,
            min_tracking_confidence=min_tracking_confidence,
        )

    def detect(self, rgb_frame, depth_m=None, camera_matrix=None):
        """
        Detect hands in an RGB frame and return metric 3-D positions.

        Parameters
        ----------
        rgb_frame : np.ndarray, shape (H, W, 3), dtype uint8
        depth_m : np.ndarray, shape (H, W), dtype float32  (optional)
            Depth image aligned to rgb_frame, values in metres.
        camera_matrix : np.ndarray, shape (3, 3)  (optional)
            Intrinsics [[fx,0,cx],[0,fy,cy],[0,0,1]].

        Returns
        -------
        list of dicts, each with:
          'position'     : np.ndarray (3,) – palm centre, [x,y,z] cam, metres
          'wrist'        : np.ndarray (3,) – wrist landmark, same frame
          'has_depth'    : bool – True when 'position' came from real depth
          'side'         : 'left' | 'right'  (from the *person's* perspective)
          'high_five'    : bool – open palm facing camera, fingers up
          'handshake'    : bool – hand offered edge-on, thumb up
          'landmarks'    : raw MediaPipe NormalizedLandmarkList

        'position' is the palm centre rather than the wrist: it is where two
        hands actually meet, and it is a much better place to sample depth
        because the wrist landmark sits on the boundary between hand and
        forearm, where the depth patch straddles a discontinuity.
        """
        h, w = rgb_frame.shape[:2]
        results = self._hands.process(rgb_frame)

        if not results.multi_hand_landmarks:
            return []

        has_depth = depth_m is not None and camera_matrix is not None

        detected = []
        for lm, handedness in zip(results.multi_hand_landmarks,
                                   results.multi_handedness):
            side = handedness.classification[0].label.lower()
            palm_uv = np.mean([[lm.landmark[i].x, lm.landmark[i].y]
                               for i in _PALM_LANDMARKS], axis=0)

            if has_depth:
                pos = self._deproject(palm_uv, depth_m, camera_matrix, w, h)
                if pos is None:
                    continue
                wrist_uv = (lm.landmark[_WRIST].x, lm.landmark[_WRIST].y)
                wrist_pos = self._deproject(wrist_uv, depth_m, camera_matrix, w, h)
                if wrist_pos is None:
                    wrist_pos = pos
            else:
                pos = self._estimate(palm_uv, lm.landmark[_MIDDLE_MCP].z)
                wrist_pos = self._estimate((lm.landmark[_WRIST].x,
                                            lm.landmark[_WRIST].y),
                                           lm.landmark[_WRIST].z)

            detected.append({
                "position":  pos,
                "wrist":     wrist_pos,
                "has_depth": has_depth,
                "side":      side,
                "high_five": _is_high_five_pose(lm),
                "handshake": _is_handshake_pose(lm),
                "landmarks": lm,
            })

        return detected

    # ── Pixel → 3-D helpers ───────────────────────────────────────────────────

    def _deproject(self, uv, depth_m, camera_matrix, w, h):
        """Metric camera-frame point for a normalised (u, v), or None if the
        depth patch has no valid samples."""
        px = int(np.clip(uv[0] * w, 0, w - 1))
        py = int(np.clip(uv[1] * h, 0, h - 1))
        p = self._DEPTH_PATCH
        patch = depth_m[max(0, py - p):py + p + 1, max(0, px - p):px + p + 1]
        valid = patch[patch > 0.05]
        if valid.size == 0:
            return None
        z = float(np.median(valid))
        fx, fy = camera_matrix[0, 0], camera_matrix[1, 1]
        cx, cy = camera_matrix[0, 2], camera_matrix[1, 2]
        return np.array([(px - cx) * z / fx, (py - cy) * z / fy, z], dtype=float)

    @staticmethod
    def _estimate(uv, lm_z):
        """Rough metric point with no depth sensor, from MediaPipe's relative z.
        Good enough to aim an arm, not good enough to touch anything."""
        z = max(0.3, 0.8 - lm_z)
        return np.array([(uv[0] - 0.5) * z * 1.5,
                         (uv[1] - 0.5) * z * 1.2,
                         z], dtype=float)

    def close(self):
        self._hands.close()
