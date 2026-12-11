import tempfile
import unittest
from pathlib import Path

import pandas as pd

from boxing_tracker.analytics import clean_labels, evaluate, load_result, per_second

ROOT = Path(__file__).resolve().parent.parent


class AnalyticsTests(unittest.TestCase):
    def test_per_second_keeps_empty_bins(self):
        ev = pd.DataFrame({"time_seconds": [0.2, 0.9, 2.5], "boxer": [1, 1, 2], "hand": ["left"] * 3})
        df = per_second(ev, 3.2)
        self.assertEqual(len(df), 8)  # 4 segundos x 2 lutadores
        got = {(r.second, r.boxer): r.count for r in df.itertuples()}
        self.assertEqual(got[(0, 1)], 2)
        self.assertEqual(got[(1, 1)], 0)
        self.assertEqual(got[(2, 2)], 1)

    def test_labels_accept_portuguese_and_reject_bad_rows(self):
        df = clean_labels(pd.DataFrame({"time_seconds": [1.0], "boxer": ["2"], "hand": ["Esquerda"]}))
        self.assertEqual(df.iloc[0].to_dict(), {"time_seconds": 1.0, "boxer": 2, "hand": "left"})
        with self.assertRaises(ValueError):
            clean_labels(pd.DataFrame({"time_seconds": [1.0], "boxer": [3], "hand": ["left"]}))
        with self.assertRaises(ValueError):
            clean_labels(pd.DataFrame({"time_seconds": [-1.0], "boxer": [1], "hand": ["left"]}))

    def test_evaluate_one_to_one_matching(self):
        pred = pd.DataFrame({"time_seconds": [1.0, 1.1, 3.0, 5.0], "boxer": [1, 1, 1, 2],
                             "hand": ["left", "left", "right", "left"]})
        truth = pd.DataFrame({"time_seconds": [1.05, 3.1, 7.0], "boxer": [1, 1, 2],
                              "hand": ["left", "right", "left"]})
        rep = evaluate(pred, truth, tolerance=0.24)
        self.assertEqual((rep["tp"], rep["fp"], rep["fn"]), (2, 2, 1))
        self.assertAlmostEqual(rep["precision"], 0.5)
        self.assertAlmostEqual(rep["recall"], 2 / 3)

    def test_wrong_hand_never_matches(self):
        rep = evaluate(pd.DataFrame({"time_seconds": [1.0], "boxer": [1], "hand": ["left"]}),
                       pd.DataFrame({"time_seconds": [1.0], "boxer": [1], "hand": ["right"]}))
        self.assertEqual(rep["tp"], 0)

    def test_bundled_demo_loads_and_scores(self):
        result = load_result(ROOT / "outputs" / "demo")
        self.assertEqual(result.total, len(result.events))
        self.assertTrue(result.events["confidence"].notna().all())
        truth = pd.read_csv(ROOT / "outputs" / "demo" / "ground_truth.csv")
        rep = evaluate(result.events, truth)
        self.assertGreaterEqual(rep["f1"], 0.9)

    def test_missing_file_is_reported(self):
        with tempfile.TemporaryDirectory() as tmp, self.assertRaises(FileNotFoundError):
            load_result(tmp)


if __name__ == "__main__":
    unittest.main()
