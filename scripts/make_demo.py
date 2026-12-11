"""Gera a demo embarcada em outputs/demo a partir de uma luta sintética.

Usa o MESMO detector e o MESMO HUD do pipeline real; só a pose vem de um
gerador em vez do YOLO. Também grava ground_truth.csv com os golpes programados.

    python scripts/make_demo.py
"""
from __future__ import annotations

import csv
from pathlib import Path
import shutil
import sys

import cv2
import numpy as np

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT))

from boxing_tracker.detector import DetectorConfig, FighterPunchCounter  # noqa: E402
from boxing_tracker.media import browser_video  # noqa: E402
from boxing_tracker.overlay import draw_fighter, draw_hud  # noqa: E402
from boxing_tracker.pipeline import DEBUG_COLUMNS, EVENT_COLUMNS, SUMMARY_COLUMNS  # noqa: E402
from boxing_tracker.synthetic import default_schedule, simulate  # noqa: E402

FPS, W, H, DURATION = 25.0, 1280, 720, 14.0


def ring_background() -> np.ndarray:
    bg = np.zeros((H, W, 3), np.uint8)
    for y in range(H):  # gradiente escuro
        bg[y] = (38 + y // 30, 26 + y // 40, 20 + y // 60)
    cv2.rectangle(bg, (0, H - 185), (W, H), (60, 70, 90), -1)
    for i, y in enumerate((230, 320, 410)):  # cordas
        cv2.line(bg, (0, y), (W, y - 20), (60, 60, 200) if i != 1 else (220, 220, 220), 4, cv2.LINE_AA)
    cv2.putText(bg, "DEMO SINTETICA", (W // 2 - 105, 110), cv2.FONT_HERSHEY_SIMPLEX, 0.7, (120, 130, 150), 2, cv2.LINE_AA)
    return bg


def main() -> None:
    out = ROOT / "outputs" / "demo"
    out.mkdir(parents=True, exist_ok=True)
    raw = out / "annotated.mp4"
    writer = cv2.VideoWriter(str(raw), cv2.VideoWriter_fourcc(*"mp4v"), FPS, (W, H))
    counters = {1: FighterPunchCounter(1, DetectorConfig()), 2: FighterPunchCounter(-1, DetectorConfig())}
    events, debug = [], []
    flash = None
    background = ring_background()
    for i, (t, fighters) in enumerate(simulate(DURATION, FPS, W, H)):
        frame = background.copy()
        for boxer, (xy, conf, box) in fighters.items():
            draw_fighter(frame, xy, conf, box, boxer, boxer)
            punches, diag = counters[boxer].update(xy, conf, box, FPS)
            for hand in punches:
                events.append({"time_seconds": round(t, 3), "boxer": boxer, "tracker_id": boxer, "hand": hand})
                flash = (boxer, hand, i)
            for hand, d in diag.items():
                debug.append({"time_seconds": round(t, 3), "boxer": boxer, "hand": hand,
                              **{k: ("" if v is None else round(float(v), 4)) for k, v in d.items()}})
        show = flash[:2] if flash and i - flash[2] <= int(FPS * 0.55) else None
        draw_hud(frame, {b: c.counts for b, c in counters.items()}, t, show)
        writer.write(frame)
    writer.release()

    def dump(name, cols, rows):
        with (out / name).open("w", encoding="utf-8", newline="") as fh:
            w = csv.DictWriter(fh, fieldnames=cols)
            w.writeheader()
            w.writerows(rows)

    dump("events.csv", EVENT_COLUMNS, events)
    dump("debug.csv", DEBUG_COLUMNS, debug)
    dump("summary.csv", SUMMARY_COLUMNS, [
        {"boxer": b, "tracker_id": b, "left": c.counts["left"], "right": c.counts["right"],
         "total": c.counts["left"] + c.counts["right"]} for b, c in counters.items()])
    dump("ground_truth.csv", ["time_seconds", "boxer", "hand"],
         [{"time_seconds": p.time_seconds, "boxer": p.boxer, "hand": p.hand} for p in default_schedule()])

    web, warning = browser_video(raw)
    if warning:
        print(warning)
    elif web != raw:
        raw.unlink()  # mantém só a versão H.264 no repositório
        web.rename(raw.with_name("annotated_web.mp4"))
    # A versão web (GitHub Pages, pasta docs/) usa os mesmos arquivos.
    web_demo = ROOT / "docs" / "demo"
    web_demo.mkdir(parents=True, exist_ok=True)
    for name in ("annotated_web.mp4", "events.csv", "debug.csv", "summary.csv", "ground_truth.csv"):
        if (out / name).is_file():
            shutil.copy2(out / name, web_demo / name)
    print(f"Demo gerada em {out}: {len(events)} detecções, {len(default_schedule())} golpes programados")


if __name__ == "__main__":
    main()
