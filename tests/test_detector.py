import unittest

import numpy as np

from boxing_tracker.detector import (ArmStroke, DetectorConfig, FighterPunchCounter, elbow_angle,
                                     pick_two_fighters)
from boxing_tracker.pipeline import FighterRegistry
from boxing_tracker.synthetic import ScheduledPunch, default_schedule, simulate


def run_counters(schedule, duration=6.0, fps=25.0):
    counters = {1: FighterPunchCounter(1), 2: FighterPunchCounter(-1)}
    events = []
    for t, frame in simulate(duration, fps, schedule=schedule):
        for boxer, (xy, conf, box) in frame.items():
            for hand in counters[boxer].update(xy, conf, box, fps)[0]:
                events.append((t, boxer, hand))
    return counters, events


class GeometryTests(unittest.TestCase):
    def test_elbow_angle(self):
        self.assertAlmostEqual(elbow_angle((0, 0), (1, 0), (2, 0)), 180.0)
        self.assertAlmostEqual(elbow_angle((0, 0), (1, 0), (1, 1)), 90.0)
        self.assertEqual(elbow_angle((1, 1), (1, 1), (2, 2)), 0.0)

    def test_pick_two_largest_left_to_right(self):
        people = [(7, np.array([500, 0, 700, 400])), (3, np.array([0, 0, 50, 50])),
                  (9, np.array([100, 0, 300, 400]))]
        self.assertEqual(pick_two_fighters(people), [9, 7])
        self.assertEqual(pick_two_fighters(people[:1]), [])


class CountingTests(unittest.TestCase):
    def test_guard_only_counts_nothing(self):
        counters, events = run_counters([], duration=4.0)
        self.assertEqual(events, [])

    def test_each_scheduled_punch_counted_once_on_the_right_hand(self):
        schedule = [ScheduledPunch(1.0, 1, "left"), ScheduledPunch(2.0, 1, "right"),
                    ScheduledPunch(3.0, 2, "left"), ScheduledPunch(4.0, 2, "right")]
        counters, events = run_counters(schedule)
        self.assertEqual(len(events), 4)
        for (t, boxer, hand), planned in zip(events, schedule):
            self.assertEqual((boxer, hand), (planned.boxer, planned.hand))
            self.assertLess(abs(t - planned.time_seconds), 0.24)

    def test_full_demo_schedule(self):
        schedule = default_schedule()
        _, events = run_counters(schedule, duration=14.0)
        self.assertEqual(len(events), len(schedule))

    def test_lost_wrist_does_not_rearm_immediately(self):
        arm = ArmStroke(DetectorConfig())
        fps = 25
        for v in [0.3] * 5 + [0.5, 0.8, 1.1, 1.3]:
            arm.step(v, 170, 1.2, fps)
        self.assertEqual(arm.count, 1)
        for _ in range(3):  # perde o punho por poucos quadros
            arm.step(None, 0, 0, fps)
        for v in [1.3, 1.3]:  # reaparece ainda estendido: não pode contar de novo
            arm.step(v, 170, 1.2, fps)
        self.assertEqual(arm.count, 1)

    def test_bent_arm_is_not_a_punch(self):
        arm = ArmStroke(DetectorConfig())
        for v in [0.3] * 5 + [0.5, 0.8, 1.1, 1.3]:
            arm.step(v, 60, 1.2, 25)  # cotovelo dobrado
        self.assertEqual(arm.count, 0)


class RegistryTests(unittest.TestCase):
    def test_reassigns_lost_track_to_nearest_new_id(self):
        reg = FighterRegistry(DetectorConfig(), reassign_after_frames=3)
        a, b = np.array([100, 0, 200, 300]), np.array([400, 0, 500, 300])
        reg.update(0, [(1, a), (2, b)])
        self.assertEqual((reg.fighters[1].track_id, reg.fighters[2].track_id), (1, 2))
        for f in range(1, 5):  # ID 1 some e aparece o ID 5 perto dele
            reg.update(f, [(5, a + 10), (2, b)])
        self.assertEqual(reg.fighters[1].track_id, 5)
        self.assertEqual(reg.fighters[2].track_id, 2)

    def test_facing_flips_when_fighters_switch_sides(self):
        reg = FighterRegistry(DetectorConfig())
        reg.update(0, [(1, np.array([100, 0, 200, 300])), (2, np.array([400, 0, 500, 300]))])
        self.assertEqual(reg.fighters[1].counter.facing, 1)
        reg.update(1, [(1, np.array([600, 0, 700, 300])), (2, np.array([400, 0, 500, 300]))])
        self.assertEqual(reg.fighters[1].counter.facing, -1)
        self.assertEqual(reg.fighters[2].counter.facing, 1)


if __name__ == "__main__":
    unittest.main()
