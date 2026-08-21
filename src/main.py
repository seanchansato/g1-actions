import sys
from simulator import Simulator
from controller import Controller
from actions.arms_up import ArmsUp
from actions.come_closer import ComeCloser
from actions.come_closer2 import ComeCloser2
from actions.handspin import HandSpin
from actions.heart import Heart
from actions.push import Push
from actions.stop import Stop
from actions.speaking2 import Speaking2
from actions.flexible import Flexible
from actions.salute import Salute
from actions.shrug import Shrug
from actions.t_position import TPosition
from actions.test import Test
from actions.speak import Speak
from actions.wave import Wave
from actions.hands_up import HandsUp
from actions.high_five import HighFiveAction
from actions.handshake import HandshakeAction, TrackedHandshakeAction
from actions.wave_recorded import (
    WaveRecorded,
    HandsUpRecorded,
    ShakeHand,
    ShowHand,
    DoPayment,
    DownPayment,
)

ACTIONS = {
    # Scripted (keyframe)
    "arms_up":       ArmsUp,
    "come_closer":   ComeCloser,
    "come_closer2":  ComeCloser2,
    "handspin":      HandSpin,
    "heart":         Heart,
    "push":          Push,
    "stop":          Stop,
    "speaking2":     Speaking2,
    "flexible":      Flexible,
    "salute":        Salute,
    "shrug":         Shrug,
    "t_position":    TPosition,
    "test":          Test,
    "speak":         Speak,
    "wave":          Wave,
    "hands_up":      HandsUp,
    "high_five":     HighFiveAction,
    # IK + depth camera
    "handshake":     HandshakeAction,
    # Recorded (real robot)
    "face_wave":     WaveRecorded,
    "hands_up_rec":  HandsUpRecorded,
    "shake_hand":    ShakeHand,
    "show_hand":     ShowHand,
    "do_payment":    DoPayment,
    "down_payment":  DownPayment,
}


def _parse_ik_flags(argv):
    """
    Shared CLI flags for the IK-driven, camera-aware actions.

    Flags:
      --target X Y Z   explicit pelvis-frame target position (metres)
      --camera         open the depth camera and scan for the gesture
      --backend NAME   camera backend: auto | insta360 | realsense | webcam
      --rtsp URL       Insta360 RTSP URL
      --left           force left arm
      --right          force right arm
      --shakes N       number of handshake strokes (handshake only)
      --track          follow the hand while reaching (handshake only)
    """
    opts = {"target_pos": None, "camera": None, "side": "auto", "shakes": 3,
            "track": "--track" in argv}

    if "--target" in argv:
        i = argv.index("--target")
        try:
            opts["target_pos"] = [float(argv[i + 1]), float(argv[i + 2]),
                                  float(argv[i + 3])]
        except (IndexError, ValueError):
            print("Usage: --target X Y Z  (three floats, pelvis-frame metres)")
            sys.exit(1)

    if "--shakes" in argv:
        i = argv.index("--shakes")
        try:
            opts["shakes"] = int(argv[i + 1])
        except (IndexError, ValueError):
            print("Usage: --shakes N")
            sys.exit(1)

    if "--camera" in argv:
        from perception.camera import DepthCamera
        kwargs = {"show": True}
        if "--backend" in argv:
            kwargs["backend"] = argv[argv.index("--backend") + 1]
        if "--rtsp" in argv:
            kwargs["rtsp_url"] = argv[argv.index("--rtsp") + 1]
        opts["camera"] = DepthCamera(**kwargs)

    if "--left" in argv:
        opts["side"] = "left"
    elif "--right" in argv:
        opts["side"] = "right"

    return opts


def _build_high_five(argv):
    opts = _parse_ik_flags(argv)
    camera = opts["camera"]
    action = HighFiveAction(target_pos=opts["target_pos"], camera=camera,
                            side=opts["side"])
    # The plan is fully solved by now, so the camera is no longer needed.
    if camera is not None:
        camera.stop()
    return action


def _build_handshake(argv):
    opts = _parse_ik_flags(argv)
    camera = opts["camera"]

    if opts["track"]:
        # The tracked action keeps using the camera for its whole run, so it
        # owns the handle and closes it in main().
        return TrackedHandshakeAction(camera=camera,
                                      target_pos=opts["target_pos"],
                                      side=opts["side"],
                                      shakes=opts["shakes"]), camera

    action = HandshakeAction(target_pos=opts["target_pos"], camera=camera,
                             side=opts["side"], shakes=opts["shakes"])
    if camera is not None:
        camera.stop()
    return action, None


def main():
    name = sys.argv[1] if len(sys.argv) > 1 else "salute"
    loop = "--loop" in sys.argv

    action_cls = ACTIONS.get(name)
    if action_cls is None:
        print(f"Unknown action '{name}'. Available: {list(ACTIONS)}")
        sys.exit(1)

    camera = None
    if name == "high_five":
        action = _build_high_five(sys.argv[2:])
    elif name == "handshake":
        action, camera = _build_handshake(sys.argv[2:])
    else:
        try:
            action = action_cls(loop=loop)
        except TypeError:
            action = action_cls()

    sim = Simulator()
    controller = Controller(sim.model, action)
    # sim.run never returns — see Simulator.run — so hand it the cleanup.
    sim.run(controller, on_close=(camera.stop if camera is not None else None))


if __name__ == "__main__":
    main()
