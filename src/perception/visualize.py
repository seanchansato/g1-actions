"""Live camera view with hand detection overlay.

Shows, per hand: the MediaPipe skeleton, the pelvis-frame position of the palm
centre, which arm would be used, and which gesture (if any) is recognised.

Run from src/:
    python -m perception.visualize
    python -m perception.visualize --realsense              # force RealSense
    python -m perception.visualize --insta360               # robot chest cam
    python -m perception.visualize --rtsp rtsp://host:8554/top_camera_raw
"""

import sys
import time

import cv2
import numpy as np

try:
    try:
        import mediapipe.solutions.drawing_utils as _mp_draw
        import mediapipe.solutions.hands as _mp_hands
    except ModuleNotFoundError:
        import mediapipe.python.solutions.drawing_utils as _mp_draw
        import mediapipe.python.solutions.hands as _mp_hands
except ImportError as e:
    print(f"mediapipe not available: {e}")
    sys.exit(1)

from perception.camera import (_Insta360Backend, _RealSenseBackend,
                               _WebcamBackend, cam_to_robot)
from perception.hand_detector import HandDetector
from ik.handshake import choose_arm, grip_point

# Gesture → (label, BGR colour).  Handshake is checked first because it is the
# one the handshake action consumes.
_GESTURES = [
    ("handshake", "HANDSHAKE", (80, 220, 255)),
    ("high_five", "HIGH FIVE", (0, 255, 80)),
]
_FLASH_HOLD = 0.6       # seconds a gesture banner stays up after last detection


def _make_backend(prefer_realsense=False, rtsp_url=None):
    if rtsp_url:
        try:
            print(f"[viz] Insta360 RTSP backend: {rtsp_url}")
            return _Insta360Backend(rtsp_url)
        except Exception as e:
            print(f"[viz] Insta360 failed ({e}), using webcam")
    elif prefer_realsense:
        try:
            backend = _RealSenseBackend()
            print("[viz] RealSense backend")
            return backend
        except Exception as e:
            print(f"[viz] RealSense failed ({e}), using webcam")
    print("[viz] Webcam backend")
    return _WebcamBackend()


def run(prefer_realsense=False, rtsp_url=None):
    backend = _make_backend(prefer_realsense, rtsp_url)
    detector = HandDetector()
    last_seen = {name: 0.0 for name, _, _ in _GESTURES}

    print("[viz] Press Q to quit")

    while True:
        try:
            rgb, depth = backend.read()
        except RuntimeError as e:
            print(f"[viz] Read error: {e}")
            break

        h, w = rgb.shape[:2]
        display = cv2.cvtColor(rgb, cv2.COLOR_RGB2BGR)
        cam_matrix = getattr(backend, "camera_matrix", None)
        hands = detector.detect(rgb, depth_m=depth, camera_matrix=cam_matrix)

        # Depth heatmap thumbnail (RealSense only)
        if depth is not None:
            d_vis = np.clip(depth / 4.0, 0, 1)
            d_color = cv2.applyColorMap((d_vis * 255).astype(np.uint8),
                                        cv2.COLORMAP_TURBO)
            display[0:h // 4, 0:w // 4] = cv2.resize(d_color, (w // 4, h // 4))
            cv2.putText(display, "depth", (4, h // 4 - 4),
                        cv2.FONT_HERSHEY_SIMPLEX, 0.4, (255, 255, 255), 1)

        now = time.monotonic()

        for det in hands:
            side = det["side"]
            gesture = next((g for g, _, _ in _GESTURES if det[g]), None)
            if gesture is not None:
                last_seen[gesture] = now

            color = next((c for g, _, c in _GESTURES if g == gesture), None)
            if color is None:
                color = (0, 200, 255) if side == "left" else (255, 100, 0)

            _mp_draw.draw_landmarks(
                display, det["landmarks"], _mp_hands.HAND_CONNECTIONS,
                _mp_draw.DrawingSpec(color=color, thickness=2, circle_radius=3),
                _mp_draw.DrawingSpec(color=(200, 200, 200), thickness=1),
            )

            wrist = det["landmarks"].landmark[0]
            px = int(np.clip(wrist.x * w, 0, w - 1))
            py = int(np.clip(wrist.y * h, 0, h - 1))

            pos = cam_to_robot(det["position"])
            arm = choose_arm(pos)
            grip, notes = grip_point(pos, arm)
            tag = "" if det["has_depth"] else " (est)"

            cv2.putText(display,
                        f"{side[0].upper()} fwd={pos[0]:.2f} "
                        f"lat={pos[1]:+.2f} up={pos[2]:.2f}m{tag}",
                        (px - 60, py - 18), cv2.FONT_HERSHEY_SIMPLEX, 0.5, color, 2)
            cv2.putText(display, f"{arm.upper()} arm -> grip "
                                 f"({grip[0]:.2f},{grip[1]:+.2f},{grip[2]:.2f})",
                        (px - 60, py + 18), cv2.FONT_HERSHEY_SIMPLEX, 0.42,
                        (180, 255, 180), 1)
            if notes:
                cv2.putText(display, notes[0], (px - 60, py + 36),
                            cv2.FONT_HERSHEY_SIMPLEX, 0.4, (80, 180, 255), 1)
            if gesture is not None:
                cv2.putText(display, "READY", (px - 28, py - 38),
                            cv2.FONT_HERSHEY_SIMPLEX, 0.7, color, 2)

        if not hands:
            cv2.putText(display, "no hands detected", (10, h - 30),
                        cv2.FONT_HERSHEY_SIMPLEX, 0.6, (60, 60, 255), 2)

        # Full-frame banner for whichever gesture fired most recently
        row = 55
        for name, label, color in _GESTURES:
            if now - last_seen[name] < _FLASH_HOLD:
                cv2.rectangle(display, (0, 0), (w - 1, h - 1), color, 6)
                cv2.putText(display, f"{label}!", (w // 2 - 130, row),
                            cv2.FONT_HERSHEY_DUPLEX, 1.4, color, 3)
                row += 55

        cv2.putText(display, f"{w}x{h}  Q=quit", (w - 160, h - 8),
                    cv2.FONT_HERSHEY_SIMPLEX, 0.4, (160, 160, 160), 1)
        cv2.imshow("G1 Hand Perception", display)
        if cv2.waitKey(1) & 0xFF == ord('q'):
            break

    detector.close()
    backend.stop()
    cv2.destroyAllWindows()


if __name__ == "__main__":
    rtsp = None
    if "--rtsp" in sys.argv:
        i = sys.argv.index("--rtsp")
        rtsp = (sys.argv[i + 1] if i + 1 < len(sys.argv)
                else "rtsp://localhost:8554/top_camera_raw")
    elif "--insta360" in sys.argv:
        rtsp = "rtsp://localhost:8554/top_camera_raw"
    run(prefer_realsense="--realsense" in sys.argv, rtsp_url=rtsp)
