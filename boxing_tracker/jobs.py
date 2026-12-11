"""Gestão de execuções: validação de upload, pasta por execução e processamento isolado.

O detector roda em um subprocesso (sem shell) para que uma falha do YOLO
não derrube o dashboard e para permitir timeout.
"""
from __future__ import annotations

from dataclasses import dataclass
from datetime import datetime, timezone
from pathlib import Path
import json
import math
import shutil
import subprocess
import sys
import uuid

from .pipeline import OUTPUT_FILES

MAX_UPLOAD_MB = 150
MAX_UPLOAD_BYTES = MAX_UPLOAD_MB * 1024 * 1024
MAX_SECONDS = 60.0
ALLOWED_IMGSZ = (640, 960, 1280)
EXTENSION_RANGE = (0.20, 0.60)


@dataclass(frozen=True)
class ClipInfo:
    duration: float
    fps: float
    frames: int
    width: int
    height: int


@dataclass(frozen=True)
class JobResult:
    ok: bool
    output_dir: Path
    message: str
    log: str


def inspect_clip(path: str | Path, max_seconds: float = MAX_SECONDS) -> ClipInfo:
    """Rejeita cedo vídeos vazios, corrompidos, longos demais ou fora do padrão."""
    import cv2

    path = Path(path)
    if not path.is_file() or path.stat().st_size == 0:
        raise ValueError("O vídeo está vazio ou não foi encontrado.")
    if path.stat().st_size > MAX_UPLOAD_BYTES:
        raise ValueError(f"O vídeo passa do limite de {MAX_UPLOAD_MB} MB.")
    if path.suffix.lower() != ".mp4":
        raise ValueError("Envie um arquivo MP4.")
    cap = cv2.VideoCapture(str(path))
    if not cap.isOpened():
        raise ValueError("Não foi possível ler o MP4. Tente reexportar em H.264.")
    try:
        fps = float(cap.get(cv2.CAP_PROP_FPS))
        frames = int(cap.get(cv2.CAP_PROP_FRAME_COUNT))
        width = int(cap.get(cv2.CAP_PROP_FRAME_WIDTH))
        height = int(cap.get(cv2.CAP_PROP_FRAME_HEIGHT))
        ok, first = cap.read()
    finally:
        cap.release()
    if not (ok and first is not None and math.isfinite(fps) and 1 <= fps <= 240
            and frames > 0 and width >= 160 and height >= 120):
        raise ValueError("Vídeo inválido: não foi possível decodificar quadros, resolução ou FPS.")
    duration = frames / fps
    if duration > max_seconds:
        raise ValueError(f"O clipe tem {duration:.1f}s. O limite é {int(max_seconds)}s.")
    return ClipInfo(duration, fps, frames, width, height)


def _update_manifest(run_dir: Path, **fields) -> dict:
    path = run_dir / "run.json"
    try:
        data = json.loads(path.read_text(encoding="utf-8")) if path.is_file() else {}
    except (OSError, ValueError):
        data = {}
    data.update(fields)
    path.write_text(json.dumps(data, indent=2, ensure_ascii=False), encoding="utf-8")
    return data


def create_run(upload, runs_root: str | Path) -> tuple[Path, ClipInfo]:
    """Salva um upload (Streamlit UploadedFile ou arquivo binário) numa pasta nova.

    O nome enviado pelo usuário nunca é usado como caminho, só como metadado.
    """
    runs_root = Path(runs_root)
    runs_root.mkdir(parents=True, exist_ok=True)
    run_id = datetime.now(timezone.utc).strftime("%Y%m%d-%H%M%S") + "-" + uuid.uuid4().hex[:6]
    run_dir = runs_root / run_id
    run_dir.mkdir()
    video = run_dir / "input.mp4"
    try:
        upload.seek(0)
        with video.open("wb") as fh:
            shutil.copyfileobj(upload, fh, length=1 << 20)
        info = inspect_clip(video)
        _update_manifest(run_dir, run_id=run_id, status="enviado",
                         original_name=Path(getattr(upload, "name", "video.mp4")).name,
                         created_at=datetime.now(timezone.utc).isoformat(timespec="seconds"),
                         duration_s=round(info.duration, 2), fps=round(info.fps, 2),
                         resolution=f"{info.width}x{info.height}")
        return run_dir, info
    except Exception:
        shutil.rmtree(run_dir, ignore_errors=True)
        raise


def process_run(run_dir: str | Path, imgsz: int = 960, min_extension: float = 0.34,
                timeout_s: int = 1800, python: str | None = None) -> JobResult:
    run_dir = Path(run_dir)
    if imgsz not in ALLOWED_IMGSZ:
        raise ValueError(f"imgsz deve ser um de {ALLOWED_IMGSZ}")
    if not EXTENSION_RANGE[0] <= min_extension <= EXTENSION_RANGE[1]:
        raise ValueError(f"min_extension deve estar entre {EXTENSION_RANGE[0]} e {EXTENSION_RANGE[1]}")
    video = run_dir / "input.mp4"
    inspect_clip(video)
    out = run_dir / "outputs"
    out.mkdir(exist_ok=True)
    project_root = Path(__file__).resolve().parent.parent
    cmd = [python or sys.executable, "-m", "boxing_tracker.pipeline", "--source", str(video),
           "--output-dir", str(out), "--imgsz", str(imgsz), "--min-extension", str(min_extension)]
    _update_manifest(run_dir, status="processando", imgsz=imgsz, min_extension=min_extension)
    try:
        proc = subprocess.run(cmd, cwd=project_root, capture_output=True, text=True,
                              timeout=timeout_s, shell=False)
    except subprocess.TimeoutExpired:
        _update_manifest(run_dir, status="falhou")
        return JobResult(False, out, "Tempo esgotado. Use um clipe menor ou resolução 640.", "timeout")
    except OSError as exc:
        _update_manifest(run_dir, status="falhou")
        return JobResult(False, out, "Não foi possível iniciar o processo de detecção.", str(exc))
    log = f"{proc.stdout or ''}\n{proc.stderr or ''}"[-8000:]
    complete = all((out / name).is_file() for name in OUTPUT_FILES)
    ok = proc.returncode == 0 and complete
    _update_manifest(run_dir, status="concluido" if ok else "falhou")
    if proc.returncode != 0:
        message = "A detecção falhou. Veja o log para detalhes."
    elif not complete:
        message = "O processo terminou, mas faltaram arquivos de resultado."
    else:
        message = "Processamento concluído."
    return JobResult(ok, out, message, log)


def list_runs(runs_root: str | Path, limit: int = 20) -> list[tuple[str, Path]]:
    """Execuções concluídas, mais recentes primeiro: [(rótulo, pasta_de_resultados)]."""
    runs_root = Path(runs_root)
    if not runs_root.is_dir():
        return []
    found = []
    for run in sorted((p for p in runs_root.iterdir() if p.is_dir()), key=lambda p: p.name, reverse=True):
        out = run / "outputs"
        if not all((out / name).is_file() for name in OUTPUT_FILES):
            continue
        try:
            name = json.loads((run / "run.json").read_text(encoding="utf-8")).get("original_name", "video.mp4")
        except (OSError, ValueError):
            name = "video.mp4"
        name = name if len(name) <= 24 else name[:21] + "..."
        found.append((f"{run.name[:15]} · {name}", out))
        if len(found) >= limit:
            break
    return found
