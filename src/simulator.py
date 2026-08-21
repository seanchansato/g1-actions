import os
import sys
import mujoco
import mujoco.viewer
from poses import STANDING_BASE

_HERE = os.path.dirname(os.path.abspath(__file__))
MODEL_PATH = os.path.join(_HERE, "..", "models", "g1_29dof.xml")

# Physics steps per render frame.  At timestep=0.001 this gives 10ms
# per render frame (~100 Hz physics, ~60 Hz visual).
N_SUBSTEPS = 10


class Simulator:

    def __init__(self):

        self.model = mujoco.MjModel.from_xml_path(MODEL_PATH)
        self.data = mujoco.MjData(self.model)
        self._seed_qpos()

    def _seed_qpos(self):
        """Set initial joint positions from STANDING_BASE so physics starts
        in the correct pose rather than settling from the zero state."""
        for i in range(self.model.nu):
            act_name = mujoco.mj_id2name(
                self.model, mujoco.mjtObj.mjOBJ_ACTUATOR, i
            )
            if act_name not in STANDING_BASE:
                continue
            joint_id = int(self.model.actuator_trnid[i, 0])
            if joint_id < 0:
                continue
            self.data.qpos[int(self.model.jnt_qposadr[joint_id])] = (
                STANDING_BASE[act_name]
            )
        mujoco.mj_forward(self.model, self.data)

    def run(self, controller, on_close=None):
        """
        Run the viewer loop until the window closes, Q is pressed, or the action
        reports that it has finished.

        on_close : optional callable run just before the process exits, for
                   resources the action still owns (e.g. an open camera).
        """
        duration = controller.action.duration
        quit_requested = [False]

        def on_key(keycode):
            if keycode in (ord('q'), ord('Q')):
                quit_requested[0] = True

        with mujoco.viewer.launch_passive(
            self.model,
            self.data,
            key_callback=on_key,
        ) as viewer:

            while viewer.is_running() and not quit_requested[0]:

                if duration is None or controller.elapsed() <= duration:
                    controller.update(self.data)
                else:
                    controller.hold_home(self.data)

                # Actions whose length is not known up front (e.g. a
                # camera-tracked handshake) report completion instead.
                if getattr(controller.action, "finished", False):
                    break

                for _ in range(N_SUBSTEPS):
                    mujoco.mj_step(self.model, self.data)

                viewer.sync()

            # MuJoCo 3.8's passive viewer aborts inside its destructor when the
            # script — rather than the user — ends the session (reproducible with
            # a bare launch_passive/break/exit script, and it also hit the Q-key
            # path before this).  Clean up what we own and leave without
            # unwinding the viewer.
            if on_close is not None:
                on_close()
            sys.stdout.flush()
            sys.stderr.flush()
            os._exit(0)
