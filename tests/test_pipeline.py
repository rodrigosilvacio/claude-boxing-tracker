"""Teste de ponta a ponta do pipeline com um YOLO falso (sem baixar PyTorch/pesos)."""
import sys
import tempfile
import types
import unittest
from pathlib import Path

import cv2
import numpy as np
import pandas as pd

from boxing_tracker.synthetic import ScheduledPunch, simulate

FPS, W, H = 25, 1280, 720
SCHEDULE = [ScheduledPunch(1.0, 1, "left"), ScheduledPunch(2.0, 2, "right"), ScheduledPunch(3.0, 1, "right")]


class _T:
    """Imita um tensor do ultralytics (.cpu().numpy(), .int().tolist())."""

    def __init__(self, a):
        self.a = np.asarray(a)

    def cpu(self):
        return self

    def numpy(self):
        return self.a

    def int(self):
        return _T(self.a.astype(int))

    def tolist(self):
        return self.a.tolist()


class FakeYOLO:
    def __init__(self, _name):
        self.frames = list(simulate(4.0, FPS, W, H, schedule=SCHEDULE))
        self.i = 0

    def track(self, frame, **_kwargs):
        _, people = self.frames[min(self.i, len(self.frames) - 1)]
        self.i += 1
        ids = [11, 22]  # IDs do rastreador diferentes dos números dos lutadores
        xy = [people[1][0], people[2][0]]
        conf = [people[1][1], people[2][1]]
        box = [people[1][2], people[2][2]]
        boxes = types.SimpleNamespace(id=_T(ids), xyxy=_T(box))
        kps = types.SimpleNamespace(xy=_T(xy), conf=_T(conf))
        return [types.SimpleNamespace(boxes=boxes, keypoints=kps)]


class PipelineTests(unittest.TestCase):
    def test_end_to_end_with_fake_model(self):
        sys.modules["ultralytics"] = types.SimpleNamespace(YOLO=FakeYOLO)
        from boxing_tracker import pipeline

        with tempfile.TemporaryDirectory() as tmp:
            src = Path(tmp) / "in.mp4"
            w = cv2.VideoWriter(str(src), cv2.VideoWriter_fourcc(*"mp4v"), FPS, (W, H))
            for _ in range(int(4 * FPS)):
                w.write(np.zeros((H, W, 3), np.uint8))
            w.release()
            out = Path(tmp) / "out"
            counts = pipeline.run(str(src), out)
            self.assertEqual(counts, {1: {"left": 1, "right": 1}, 2: {"left": 0, "right": 1}})
            for name in pipeline.OUTPUT_FILES:
                self.assertTrue((out / name).is_file(), name)
            events = pd.read_csv(out / "events.csv")
            self.assertEqual(list(events["boxer"]), [1, 2, 1])
            self.assertEqual(set(events["tracker_id"]), {11, 22})
            summary = pd.read_csv(out / "summary.csv")
            self.assertEqual(list(summary["total"]), [2, 1])

    def tearDown(self):
        sys.modules.pop("ultralytics", None)


if __name__ == "__main__":
    unittest.main()
