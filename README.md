# g1-actions

MuJoCo simulation for developing and recording scripted arm actions on the Unitree G1 (29-DOF).  Uses classical PD control — no RL.

## Setup

```bash
cd g1-actions
python -m venv venv
source venv/bin/activate
pip install mujoco
```

## Running a scripted action

```bash
python src/main.py <action>
python src/main.py <action> --loop   # repeat indefinitely
```

Press **Q** to quit the viewer at any time.

| Action | Description |
|---|---|
| `salute` | Military salute (scripted keyframes) |
| `wave` | Wrist wave — arm raises then oscillates (scripted) |
| `hands_up` | Both arms raised straight up (scripted) |
| `handshake` | Shake a person's hand — IK, aimed by the depth camera |
| `high_five` | High five a person's palm — IK, aimed by the depth camera |
| `face_wave` | Wave recorded from real robot |
| `hands_up_rec` | Hands-up recorded from real robot |
| `shake_hand` | Handshake recorded from real robot |
| `show_hand` | Show hand recorded from real robot |
| `do_payment` | Payment gesture recorded from real robot |
| `down_payment` | Down payment gesture recorded from real robot |

The viewer closes automatically when the action finishes.  Scripted actions (`PoseAction`) close when the last keyframe is reached; recorded actions (`TrajectoryAction`) close at the end of the recording unless `--loop` is passed.

## Shaking hands with the depth camera

```bash
python src/main.py handshake                          # fixed test target
python src/main.py handshake --camera                 # wait for an offered hand
python src/main.py handshake --camera --track         # follow the hand while reaching
python src/main.py handshake --target 0.45 -0.08 0.14 # explicit pelvis-frame point
```

Extra flags: `--left` / `--right` force an arm, `--shakes N` sets the number of
strokes, `--backend {auto,insta360,realsense,webcam}` and `--rtsp URL` select the
camera.  The same flags work for `high_five`.

How a run proceeds:

1. **Detect.**  MediaPipe finds the hands; `perception/hand_detector.py` decides
   whether one is being *offered* — fingers extended, palm plane vertical, thumb
   up, fingers roughly level.  That last test is what separates an offered hand
   from a high five, where the fingers point up.
2. **Locate.**  The palm centre is deprojected through the depth frame and
   transformed into the pelvis frame by `perception/camera.py`.  Without a depth
   sensor the position falls back to MediaPipe's relative depth, which is good
   enough to aim an arm but not to touch anything.
3. **Plan.**  `ik/handshake.py` sets the clasp point a few centimetres short of
   the measured palm, clamps it into the reachable and safe envelope, picks the
   arm, and solves the hand *pose* — position and orientation — so the palm
   faces across the body with the thumb up.  Without the orientation constraint
   the arm reaches the right point with the wrong hand angle, and the hands
   cannot close on each other.
4. **Execute.**  Either a fully solved keyframe sequence (`HandshakeAction`) or a
   closed loop that re-solves against the newest reading every control step
   (`TrackedHandshakeAction`, `--track`).  Tracking matters because the person is
   still moving their hand while the robot reaches: a plan solved two seconds
   earlier aims at where the hand used to be.

The shake itself pivots the hand about its own palm normal, so the clasp point
stays put while the forearm rocks — the structure measured from
`recordings/shake_hand.json`, a handshake teleoperated on the real robot.

Reachable handshake zone (pelvis frame, metres; the pelvis sits ~0.79 m up):

| Axis | Range | Notes |
|---|---|---|
| X (forward) | 0.22 – 0.40 | max straight-arm reach is 0.451 m from the shoulder |
| Y (left) | ±0.02 – ±0.25 | right arm for Y ≤ 0.08, left arm above it |
| Z (up) | -0.12 – 0.32 | ~0.67 m to ~1.11 m above the floor |

Targets outside the envelope are projected onto it and reported, so the robot
reaches *toward* someone standing too far away instead of failing.

## Inverse kinematics (`src/ik/`)

| Module | Contents |
|---|---|
| `solver.py` | FK, numerical Jacobians, position IK (`solve_ik`), 6-DOF pose IK (`solve_ik_pose`), warm-started tracking (`ArmIK`), reach helpers |
| `orientation.py` | Hand-frame conventions and named target orientations (`handshake_frame`, `facing_frame`, `PALM_FORWARD`) |
| `handshake.py` | Handshake planner and closed-loop state machine |
| `validate.py` | Self-checks against MuJoCo |

The hand rotation returned by `fk_full` has columns `[fingers, palm-ish, thumb]`;
the palm normal is `+col1` for the right hand and `-col1` for the left, so read
it through `ik.orientation.palm_normal(R, side)` rather than indexing.  The
derivation from the mesh geometry is documented at the top of `orientation.py`.

`solve_ik_pose` weights position above orientation (`rot_weight=0.35`): a palm
2 cm off but square to the person still shakes, one that is square but 10 cm off
does not.  It retries from a fixed set of seed postures, so the same target
always yields the same joint solution — these poses get recorded as keyframes.

```bash
cd src
python -m ik.validate               # FK vs MuJoCo, IK accuracy, planned keyframes
python -m perception.test_gestures  # gesture predicates on synthetic hands
python -m perception.visualize      # live camera overlay: position, arm, gesture
```

## Recording a new action

Launch the recorder:

```bash
python src/record.py
```

The robot opens in the MuJoCo viewer at the home position.  Use keyboard controls to pose the arms, then press **K** to latch the current pose as a keyframe.  The arm joints use gravity compensation — they hold wherever placed rather than snapping back.  Close the window when done and enter a name when prompted.

### Recorder keyboard controls

| Key | Action |
|---|---|
| **Tab** | Select next arm joint |
| **`** (backtick) | Select previous arm joint |
| **↑ / ↓** | Nudge selected joint ±0.02 rad (fine) |
| **] / [** | Nudge selected joint ±0.1 rad (coarse) |
| **K** | Record current pose as a keyframe |
| Close window | Finish and save |

The terminal prints the selected joint name and its current angle after every change so you always know where you are.

Keyframes are saved to `keyframes/<name>.json`.

### Home position

The recorder reads `keyframes/home.json` on startup.  If that file exists, the right arm is initialized from the stored home position rather than `poses.HOME`, so the recorder always starts from the robot's actual resting pose.

## Playing back recorded keyframes

```bash
python src/playback.py <action_name>
```

Loads `keyframes/<action_name>.json`, smoothly interpolates between each keyframe using smoothstep easing (200 physics steps × 10 substeps per transition), then holds the final pose until the window is closed.

## Turning a keyframe recording into a runnable action

After previewing with `playback.py`, add the action to the codebase in two steps.

**1. Add a class to `src/actions/wave_recorded.py`:**

```python
class MyAction(TrajectoryAction):
    def __init__(self, loop=False):
        super().__init__(_rec("my_action.json"), pre_roll=1.5, start_pose=HOME, loop=loop)
```

- `pre_roll=1.5` eases the robot from home into the first keyframe over 1.5 s so there is no snap
- `loop=True` repeats the action indefinitely (the viewer will not auto-close)

**2. Register it in `src/main.py`:**

```python
from actions.wave_recorded import ..., MyAction

ACTIONS = {
    ...
    "my_action": MyAction,
}
```

Then run it like any other action:

```bash
python src/main.py my_action
```

## How the simulation works

The robot starts every run in the **home position** — arms hanging naturally at the sides with a slight elbow bend, legs slightly bent for stable standing.  This is defined by two poses in `src/poses.py`:

- **`STANDING_BASE`** — all 29 joints.  Legs are slightly bent for stable standing; arm joints are zero.  Used as the PD fallback for any joint not commanded by the current action.
- **`HOME`** — arm joints only, at the real robot's recorded resting position.  Applied on top of `STANDING_BASE` when seeding the initial physics state, so the arms visually start in the correct position without affecting the leg balance.

The **PD controller** runs every physics step.  For each joint it uses the action's target if provided, otherwise falls back to `STANDING_BASE`.  This means unconstrained joints (e.g. the left arm during a right-arm-only action) are held steady automatically.

Actions set a `duration` property.  When elapsed time exceeds it the viewer closes automatically.  Actions without a duration (or with `loop=True`) run until the window is closed.

## Project structure

```
g1-actions/
├── models/
│   └── g1_29dof.xml        # G1 model (free-floating base, torque actuators)
├── recordings/             # Real-robot arm trajectories (JSON)
├── keyframes/              # Poses recorded with record.py (JSON)
│   ├── home.json           # Saved home / resting position for the recorder
│   └── Salute.json         # Salute recorded as keyframes
└── src/
    ├── main.py             # Entry point — lists all available actions
    ├── record.py           # Interactive keyframe recorder (keyboard-driven)
    ├── playback.py         # Keyframe playback with smoothstep interpolation
    ├── simulator.py        # MuJoCo viewer loop + qpos seeding
    ├── controller.py       # PD controller (all 29 joints)
    ├── poses.py            # Named poses: STANDING_BASE, HOME, NEUTRAL, SALUTE, …
    ├── ik/
    │   ├── solver.py       # FK, Jacobians, position IK, 6-DOF pose IK, ArmIK
    │   ├── orientation.py  # Hand-frame conventions, named orientations
    │   ├── handshake.py    # Handshake planner + closed-loop tracker
    │   └── validate.py     # Self-checks against MuJoCo
    ├── perception/
    │   ├── camera.py       # Backends (Insta360/RealSense/webcam), cam→robot transform
    │   ├── hand_detector.py# MediaPipe landmarks → metric positions + gestures
    │   ├── visualize.py    # Live overlay for tuning
    │   └── test_gestures.py# Gesture predicates on synthetic hands
    └── actions/
        ├── base.py         # PoseAction (keyframe) and TrajectoryAction (recorded)
        ├── handshake.py    # Camera-driven handshake (planned and tracked)
        ├── high_five.py    # Camera-driven high five
        ├── salute.py
        ├── wave.py
        ├── hands_up.py
        └── wave_recorded.py
```

The PD controller adds a `qfrc_bias` feedforward term (the same gravity
compensation `record.py` uses).  Without it an outstretched arm settles ~0.1 rad
below its commanded angle, putting the hand ~8 cm below where the IK aimed it —
enough to miss a handshake.

## Adding a new scripted action

1. Add any new target poses to `src/poses.py`.  Start and end at `HOME` so the robot begins and ends in the natural resting position.
2. Create `src/actions/<name>.py` subclassing `PoseAction` with a list of `(time, pose)` keyframes.
3. Register it in the `ACTIONS` dict in `src/main.py`.
