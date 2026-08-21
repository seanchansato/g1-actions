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
| `face_wave` | Wave recorded from real robot |
| `hands_up_rec` | Hands-up recorded from real robot |
| `shake_hand` | Handshake recorded from real robot |
| `show_hand` | Show hand recorded from real robot |
| `do_payment` | Payment gesture recorded from real robot |
| `down_payment` | Down payment gesture recorded from real robot |

The viewer closes automatically when the action finishes.  Scripted actions (`PoseAction`) close when the last keyframe is reached; recorded actions (`TrajectoryAction`) close at the end of the recording unless `--loop` is passed.

## Recording a new action

For new work, prefer **G1 Action Studio** (below) — it supersedes the keyboard recorder.  The recorder is still supported and its keyframe files remain fully compatible.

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

## G1 Action Studio

G1 Action Studio is a local web app for authoring arm actions without the MuJoCo viewer or the keyboard recorder.  It serves a 3D forward-kinematics view of the G1 next to a joint panel and a timeline, so a whole action — poses, ordering and per-transition timing — can be built and previewed in the browser, then written straight into `keyframes/` or baked into `recordings/`.  The backend is a small Flask app bound to `127.0.0.1`; joint names, ranges and axes are read from `models/g1_29dof.xml` through MuJoCo, so the model stays the single source of truth.

### Setup and launch

Install the web dependencies into the same venv as MuJoCo, copy the meshes into the frontend's public directory (one time only), and build the frontend:

```bash
pip install -r requirements-web.txt
python src/web/tools/convert_meshes.py
cd src/web/frontend && npm install && npm run build
```

After that a single command serves the API and the built frontend:

```bash
python src/web/server.py            # http://127.0.0.1:8410
python src/web/server.py --port 8410
```

### Features

- **Viewport** — 3D forward-kinematics view of the robot.  Click a joint and drag to rotate it; values are clamped to the limits declared in the model.
- **Joint panel** — all 29 joints grouped by chain, with numeric entry per joint.  Groups can be locked: a locked group is held at `STANDING_BASE` and excluded from the export.
- **Mirror and resets** — mirror the right arm onto the left, or reset to `HOME` or `STANDING_BASE`.
- **Timeline** — one block per keyframe, sized by its `duration_s`.  Drag to reorder, drag an edge to resize, scrub to preview.  Scrubbing uses the same easing math as the Python side, so the preview matches playback.  Play, pause and loop are available.
- **Validation** — warns about peak joint velocity per transition, actions that do not start and end at `HOME`, and joints sitting close to their limits.  Warnings are advisory and never block an export.
- **Export, bake and import** — write the action to `keyframes/<name>.json`, or bake it to `recordings/<name>.json` (densified to 20 Hz over the 14 arm joints, byte-compatible with `src/export_action.py`).  Both can also be downloaded through the browser.  Existing keyframes and recordings can be imported; recordings open read-only, with an explicit "extract N keyframes" action to turn one back into an editable timeline.

### Keyframe format v2

Studio writes version 2 keyframe files.  Version 1 files — everything recorded before the studio, identified by the absence of a `version` field — look like this:

```json
{
  "joint_names": ["left_hip_pitch", "...", "right_wrist_yaw"],
  "frames": [
    { "label": "frame_0", "ctrl": [0.0, "...", 0.0] }
  ]
}
```

`joint_names` is the 29 actuator names in model order and each `ctrl` is 29 target angles in radians.  Version 1 carries no timing: `playback.py` gives every transition a fixed 2.0 s (200 steps × 10 substeps × 0.001 s timestep) with smoothstep easing, starting from the home pose.

Version 2 adds a top-level `"version": 2` and two optional per-frame fields:

| Field | Type | Meaning |
|---|---|---|
| `duration_s` | float | Seconds to transition *into* this frame from the previous one.  For frame 0, from the home pose.  Defaults to 2.0. |
| `easing` | string | One of `smoothstep`, `linear`, `ease_in`, `ease_out`, `cosine`.  Defaults to `smoothstep`. |

Both fields are optional and both fall back to the version 1 behaviour, so old files play back identically.

```json
{
  "version": 2,
  "joint_names": ["left_hip_pitch", "...", "right_wrist_yaw"],
  "frames": [
    {
      "label": "wave_raised",
      "duration_s": 1.2,
      "easing": "ease_out",
      "ctrl": [-0.1, "...", 0.0]
    },
    {
      "label": "salute",
      "duration_s": 1.8,
      "easing": "smoothstep",
      "ctrl": [-0.1, "...", 0.2513]
    }
  ]
}
```

`keyframes/studio_demo.json` is the full worked example — four frames (raise, salute, hold, return to home) with every joint and every timing field filled in.

#### Easing curves

`t` is the normalised progress through a transition, from 0 to 1.

| Name | Formula | Notes |
|---|---|---|
| `linear` | `t` | Constant speed. |
| `smoothstep` | `t² (3 − 2t)` | Default.  The curve `playback.py` has always used. |
| `cosine` | `(1 − cos πt) / 2` | The curve `PoseAction` and `export_action.py` have always used. |
| `ease_in` | `t²` | Slow start, fast finish. |
| `ease_out` | `1 − (1 − t)²` | Fast start, slow finish. |

## Playing back recorded keyframes

```bash
python src/playback.py <action_name>
```

Loads `keyframes/<action_name>.json`, smoothly interpolates between each keyframe, then holds the final pose until the window is closed.

Playback honours the optional per-frame `duration_s` and `easing` fields described under [Keyframe format v2](#keyframe-format-v2).  A frame without them gets the original behaviour — 2.0 s (200 physics steps × 10 substeps per transition) with smoothstep easing — so files recorded before the studio play back exactly as they always did.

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
├── keyframes/              # Poses recorded with record.py or the studio (JSON)
│   ├── home.json           # Saved home / resting position for the recorder
│   ├── Salute.json         # Salute recorded as keyframes
│   └── studio_demo.json    # Worked example of the v2 keyframe format
├── requirements-web.txt    # Extra dependencies for G1 Action Studio
└── src/
    ├── main.py             # Entry point — lists all available actions
    ├── record.py           # Interactive keyframe recorder (keyboard-driven)
    ├── playback.py         # Keyframe playback with per-frame duration/easing
    ├── simulator.py        # MuJoCo viewer loop + qpos seeding
    ├── controller.py       # PD controller (all 29 joints)
    ├── poses.py            # Named poses: STANDING_BASE, HOME, NEUTRAL, SALUTE, …
    ├── actions/
    │   ├── base.py         # PoseAction (keyframe) and TrajectoryAction (recorded)
    │   ├── salute.py
    │   ├── wave.py
    │   ├── hands_up.py
    │   └── wave_recorded.py
    └── web/                # G1 Action Studio
        ├── server.py       # Flask API + serves the built frontend
        ├── tools/          # One-off helpers (mesh conversion, joint dump)
        └── frontend/       # Vite + React + TypeScript source
```

## Adding a new scripted action

1. Add any new target poses to `src/poses.py`.  Start and end at `HOME` so the robot begins and ends in the natural resting position.
2. Create `src/actions/<name>.py` subclassing `PoseAction` with a list of `(time, pose)` keyframes.
3. Register it in the `ACTIONS` dict in `src/main.py`.
