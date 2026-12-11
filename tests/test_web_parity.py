"""Garante que o detector JavaScript (docs/js/detector.js) se comporta igual ao Python."""
import json
import shutil
import subprocess
import tempfile
import unittest
from pathlib import Path

from boxing_tracker.detector import FighterPunchCounter
from boxing_tracker.synthetic import default_schedule, simulate

ROOT = Path(__file__).resolve().parent.parent
FPS = 25.0


@unittest.skipUnless(shutil.which("node"), "Node.js não instalado")
class WebParityTests(unittest.TestCase):
    def run_both(self, noise_px, seed):
        frames, py_events, py_debug = [], [], []
        counters = {1: FighterPunchCounter(1), 2: FighterPunchCounter(-1)}
        for t, people in simulate(14.0, FPS, schedule=default_schedule(), noise_px=noise_px, seed=seed):
            entry = {"t": t, "fighters": {}}
            for b, (xy, conf, box) in people.items():
                # Dropout ocasional de confiança para exercitar o caminho "punho perdido".
                if seed and int(t * FPS) % 37 == b:
                    conf = conf.copy()
                    conf[9] = 0.05
                entry["fighters"][str(b)] = {"xy": xy.tolist(), "conf": conf.tolist(), "bbox": box.tolist()}
                punches, diag = counters[b].update(xy, conf, box, FPS)
                py_events += [[t, b, h] for h in punches]
                py_debug += [diag[h]["travel"] for h in ("left", "right")]
            frames.append(entry)
        with tempfile.NamedTemporaryFile("w", suffix=".json", delete=False) as fh:
            json.dump({"fps": FPS, "frames": frames}, fh)
        out = subprocess.run(["node", str(ROOT / "tests/web/run_detector.mjs"), fh.name],
                             capture_output=True, text=True, check=True)
        Path(fh.name).unlink()
        js = json.loads(out.stdout)
        return py_events, py_debug, js

    def test_same_events_and_diagnostics(self):
        for noise, seed in ((1.5, 7), (6.0, 3), (12.0, 11)):
            py_events, py_debug, js = self.run_both(noise, seed)
            self.assertEqual(py_events, [[e[0], e[1], e[2]] for e in js["events"]], f"noise={noise}")
            self.assertEqual(len(py_debug), len(js["debug"]))
            for a, b in zip(py_debug, js["debug"]):
                self.assertAlmostEqual(a, b, places=9)


if __name__ == "__main__":
    unittest.main()


@unittest.skipUnless(shutil.which("node"), "Node.js não instalado")
class WebCameraModeTests(unittest.TestCase):
    def test_shadow_boxing_counter(self):
        """Roda os testes JS do modo câmera (tests/web/shadow.test.mjs)."""
        out = subprocess.run(["node", "--test", str(ROOT / "tests/web/shadow.test.mjs")],
                             capture_output=True, text=True)
        self.assertEqual(out.returncode, 0, out.stdout[-3000:] + out.stderr[-2000:])


class WebCacheVersionTests(unittest.TestCase):
    def test_all_local_imports_share_one_version(self):
        """Evita misturar HTML novo com JS antigo do cache (bug real em produção)."""
        import re
        docs = ROOT / "docs"
        refs = []
        for path in [docs / "index.html", *(docs / "js").glob("*.js")]:
            text = path.read_text(encoding="utf-8")
            refs += [(path.name, m) for m in re.findall(
                r"""["']((?:\./|\.\./|js/|css/)[\w/.-]+?\.(?:js|mjs|css)(?:\?v=[\w.-]+)?)["']""", text)]
        self.assertTrue(refs)
        missing = [r for r in refs if "?v=" not in r[1]]
        self.assertEqual(missing, [], "rode: python scripts/bump_web_version.py")
        self.assertEqual(len({r[1].split("?v=")[1] for r in refs}), 1, "versões diferentes entre arquivos")
