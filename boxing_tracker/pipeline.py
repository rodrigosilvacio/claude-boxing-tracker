"""Pipeline de vídeo: YOLO Pose + ByteTrack -> contagem de golpes -> MP4 anotado + CSVs.

Uso:
    python -m boxing_tracker.pipeline --source videos/luta.mp4 --output-dir outputs/minha_luta
"""
from __future__ import annotations

import argparse
import csv
from dataclasses import dataclass, field
from pathlib import Path

import numpy as np

from .detector import DetectorConfig, FighterPunchCounter, pick_two_fighters

EVENT_COLUMNS = ["time_seconds", "boxer", "tracker_id", "hand"]
DEBUG_COLUMNS = ["time_seconds", "boxer", "hand", "forward", "travel", "speed", "angle", "confidence", "counted"]
SUMMARY_COLUMNS = ["boxer", "tracker_id", "left", "right", "total"]
OUTPUT_FILES = ("events.csv", "debug.csv", "summary.csv", "annotated.mp4")


@dataclass
class Fighter:
    number: int
    track_id: int
    counter: FighterPunchCounter
    center: tuple[float, float] = (0.0, 0.0)
    last_seen: int = 0


@dataclass
class FighterRegistry:
    """Associa IDs do rastreador aos Lutadores 1 e 2 e recupera trocas de ID.

    O ByteTrack pode trocar o ID de uma pessoa depois de uma oclusão (clinch).
    Se um lutador some por alguns quadros e aparece um ID novo, adotamos o ID
    novo mais próximo da última posição conhecida desse lutador.
    """

    config: DetectorConfig
    reassign_after_frames: int = 8
    fighters: dict[int, Fighter] = field(default_factory=dict)

    def by_track(self, track_id: int) -> Fighter | None:
        for fighter in self.fighters.values():
            if fighter.track_id == track_id:
                return fighter
        return None

    def update(self, frame_idx: int, people: list[tuple[int, np.ndarray]]) -> None:
        if not self.fighters:
            ids = pick_two_fighters(people)
            if ids:
                for number, tid in enumerate(ids, start=1):
                    self.fighters[number] = Fighter(number, tid, FighterPunchCounter(1 if number == 1 else -1, self.config))
            else:
                return

        known = {f.track_id for f in self.fighters.values()}
        boxes = {tid: box for tid, box in people}
        for fighter in self.fighters.values():
            if fighter.track_id in boxes:
                box = boxes[fighter.track_id]
                fighter.center = ((box[0] + box[2]) / 2.0, (box[1] + box[3]) / 2.0)
                fighter.last_seen = frame_idx
            elif frame_idx - fighter.last_seen >= self.reassign_after_frames:
                candidates = [(tid, b) for tid, b in people if tid not in known]
                if candidates:
                    def dist(item):
                        b = item[1]
                        return np.hypot((b[0] + b[2]) / 2.0 - fighter.center[0], (b[1] + b[3]) / 2.0 - fighter.center[1])
                    new_tid, box = min(candidates, key=dist)
                    fighter.track_id = int(new_tid)
                    known.add(fighter.track_id)
                    fighter.center = ((box[0] + box[2]) / 2.0, (box[1] + box[3]) / 2.0)
                    fighter.last_seen = frame_idx

        # Atualiza a direção do oponente (os lutadores podem trocar de lado no ringue).
        if len(self.fighters) == 2:
            f1, f2 = self.fighters[1], self.fighters[2]
            if abs(f1.center[0] - f2.center[0]) > 1.0:
                f1.counter.facing = 1 if f2.center[0] > f1.center[0] else -1
                f2.counter.facing = -f1.counter.facing


def _write_csv(path: Path, columns: list[str], rows: list[dict]) -> None:
    with path.open("w", encoding="utf-8", newline="") as fh:
        writer = csv.DictWriter(fh, fieldnames=columns)
        writer.writeheader()
        writer.writerows(rows)


def _round(value):
    return "" if value is None else round(float(value), 4)


def run(source: str, output_dir: str | Path, model_name: str = "yolo11n-pose.pt",
        tracker: str = "bytetrack.yaml", imgsz: int = 960, min_extension: float = 0.34,
        show: bool = False) -> dict[int, dict[str, int]]:
    import cv2  # importado aqui para que o módulo seja importável sem OpenCV
    from ultralytics import YOLO

    from .overlay import draw_fighter, draw_hud

    out = Path(output_dir)
    out.mkdir(parents=True, exist_ok=True)
    cap = cv2.VideoCapture(source)
    if not cap.isOpened():
        raise SystemExit(f"Não foi possível abrir o vídeo: {source}")
    fps = cap.get(cv2.CAP_PROP_FPS)
    fps = fps if np.isfinite(fps) and fps >= 1 else 25.0
    width = int(cap.get(cv2.CAP_PROP_FRAME_WIDTH))
    height = int(cap.get(cv2.CAP_PROP_FRAME_HEIGHT))
    writer = cv2.VideoWriter(str(out / "annotated.mp4"), cv2.VideoWriter_fourcc(*"mp4v"), fps, (width, height))
    if not writer.isOpened():
        raise SystemExit("Não foi possível criar o vídeo de saída")

    model = YOLO(model_name)
    registry = FighterRegistry(DetectorConfig(min_extension=min_extension))
    events: list[dict] = []
    debug: list[dict] = []
    flash: tuple[int, str, int] | None = None
    frame_idx = 0
    try:
        while True:
            ok, frame = cap.read()
            if not ok:
                break
            t = frame_idx / fps
            result = model.track(frame, persist=True, tracker=tracker, conf=0.25, imgsz=imgsz, verbose=False)[0]
            poses: dict[int, tuple[np.ndarray, np.ndarray, np.ndarray]] = {}
            if result.boxes is not None and result.boxes.id is not None and result.keypoints is not None:
                ids = result.boxes.id.int().cpu().tolist()
                boxes = result.boxes.xyxy.cpu().numpy()
                kxy = result.keypoints.xy.cpu().numpy()
                kconf = (result.keypoints.conf.cpu().numpy() if result.keypoints.conf is not None
                         else np.ones((len(ids), 17)))
                for tid, box, xy, conf in zip(ids, boxes, kxy, kconf):
                    if len(xy) >= 17:
                        poses[int(tid)] = (box, xy, conf)

            registry.update(frame_idx, [(tid, p[0]) for tid, p in poses.items()])
            for tid, (box, xy, conf) in poses.items():
                fighter = registry.by_track(tid)
                if fighter is None:
                    continue
                draw_fighter(frame, xy, conf, box, fighter.number, tid)
                punches, diag = fighter.counter.update(xy, conf, box, fps)
                for hand in punches:
                    events.append({"time_seconds": round(t, 3), "boxer": fighter.number, "tracker_id": tid, "hand": hand})
                    flash = (fighter.number, hand, frame_idx)
                    print(f"{t:7.2f}s  Lutador {fighter.number}: {hand}")
                for hand, d in diag.items():
                    debug.append({"time_seconds": round(t, 3), "boxer": fighter.number, "hand": hand,
                                  **{k: _round(v) for k, v in d.items()}})

            counts = {n: f.counter.counts for n, f in registry.fighters.items()}
            show_flash = flash[:2] if flash and frame_idx - flash[2] <= int(fps * 0.55) else None
            draw_hud(frame, counts, t, show_flash)
            writer.write(frame)
            if show:
                cv2.imshow("Boxing Tracker", cv2.resize(frame, (960, max(1, round(height * 960 / width)))))
                if cv2.waitKey(1) & 0xFF == ord("q"):
                    break
            frame_idx += 1
            if frame_idx % 150 == 0:
                print(f"{frame_idx} quadros processados")
    finally:
        cap.release()
        writer.release()
        if show:
            cv2.destroyAllWindows()

    summary = []
    for number, fighter in sorted(registry.fighters.items()):
        c = fighter.counter.counts
        summary.append({"boxer": number, "tracker_id": fighter.track_id, "left": c["left"],
                        "right": c["right"], "total": c["left"] + c["right"]})
    _write_csv(out / "events.csv", EVENT_COLUMNS, events)
    _write_csv(out / "debug.csv", DEBUG_COLUMNS, debug)
    _write_csv(out / "summary.csv", SUMMARY_COLUMNS, summary)
    print(f"Concluído. Resultados em {out.resolve()}")
    print("ATENÇÃO: contagens heurísticas de TENTATIVAS de golpe, não validadas.")
    return {n: f.counter.counts for n, f in registry.fighters.items()}


def main(argv: list[str] | None = None) -> None:
    p = argparse.ArgumentParser(description="Boxing Tracker: contagem de tentativas de golpe para dois lutadores")
    p.add_argument("--source", default="videos/luta.mp4", help="Caminho do vídeo MP4")
    p.add_argument("--output-dir", default="outputs/local")
    p.add_argument("--model", default="yolo11n-pose.pt")
    p.add_argument("--tracker", default="bytetrack.yaml")
    p.add_argument("--imgsz", type=int, default=960, help="Resolução da inferência de pose (640, 960, 1280)")
    p.add_argument("--min-extension", type=float, default=0.34,
                   help="Avanço mínimo do punho em comprimentos de tronco")
    p.add_argument("--show", action="store_true", help="Mostra uma janela de preview (q para sair)")
    args = p.parse_args(argv)
    run(args.source, args.output_dir, args.model, args.tracker, args.imgsz, args.min_extension, args.show)


if __name__ == "__main__":
    main()
