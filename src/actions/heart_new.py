from actions.base import PoseAction
from poses import HOME, HEART_NEW


class HeartNew(PoseAction):

    def __init__(self):
        super().__init__([
            (0.0, HOME),
            (2.0, HEART_NEW),
            (4.0, HEART_NEW),
            (6.0, HOME),
        ])
