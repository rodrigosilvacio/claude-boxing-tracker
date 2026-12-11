import io
import json
import tempfile
import unittest
from pathlib import Path

import cv2
import numpy as np

from boxing_tracker import jobs


def make_mp4(path: Path, seconds: float = 1.0, fps: int = 10):
    w = cv2.VideoWriter(str(path), cv2.VideoWriter_fourcc(*"mp4v"), fps, (320, 240))
    for _ in range(int(seconds * fps)):
        w.write(np.zeros((240, 320, 3), np.uint8))
    w.release()


class NamedBytes(io.BytesIO):
    name = "../../etc/passwd.mp4"


class JobsTests(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.root = Path(self.tmp.name)

    def tearDown(self):
        self.tmp.cleanup()

    def test_inspect_rejects_empty_and_wrong_extension(self):
        empty = self.root / "a.mp4"
        empty.touch()
        with self.assertRaises(ValueError):
            jobs.inspect_clip(empty)
        txt = self.root / "a.txt"
        txt.write_text("x")
        with self.assertRaises(ValueError):
            jobs.inspect_clip(txt)

    def test_inspect_rejects_long_clip(self):
        clip = self.root / "long.mp4"
        make_mp4(clip, seconds=3)
        self.assertAlmostEqual(jobs.inspect_clip(clip).duration, 3.0, places=1)
        with self.assertRaises(ValueError):
            jobs.inspect_clip(clip, max_seconds=2)

    def test_create_run_ignores_uploaded_filename_as_path(self):
        clip = self.root / "ok.mp4"
        make_mp4(clip)
        upload = NamedBytes(clip.read_bytes())
        run_dir, info = jobs.create_run(upload, self.root / "runs")
        self.assertTrue((run_dir / "input.mp4").is_file())
        self.assertEqual(run_dir.parent, self.root / "runs")
        meta = json.loads((run_dir / "run.json").read_text())
        self.assertEqual(meta["original_name"], "passwd.mp4")

    def test_create_run_cleans_up_invalid_upload(self):
        bad = NamedBytes(b"not a video")
        with self.assertRaises(ValueError):
            jobs.create_run(bad, self.root / "runs")
        self.assertEqual(list((self.root / "runs").iterdir()), [])

    def test_process_run_validates_parameters(self):
        with self.assertRaises(ValueError):
            jobs.process_run(self.root, imgsz=123)
        with self.assertRaises(ValueError):
            jobs.process_run(self.root, min_extension=0.9)

    def test_list_runs_only_complete(self):
        runs = self.root / "runs"
        done = runs / "20261211-100000-aaaaaa" / "outputs"
        done.mkdir(parents=True)
        for name in jobs.OUTPUT_FILES:
            (done / name).write_text("x")
        (done.parent / "run.json").write_text(json.dumps({"original_name": "luta.mp4"}))
        (runs / "20261211-110000-bbbbbb" / "outputs").mkdir(parents=True)
        listed = jobs.list_runs(runs)
        self.assertEqual(len(listed), 1)
        self.assertIn("luta.mp4", listed[0][0])


if __name__ == "__main__":
    unittest.main()
