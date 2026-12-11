"""Conversão do vídeo anotado para H.264, compatível com o player do navegador."""
from __future__ import annotations

from pathlib import Path
import shutil
import subprocess


def video_meta(path: str | Path) -> tuple[float, float]:
    """(duração em segundos, fps). Retorna (0, 0) se não conseguir ler."""
    import cv2

    cap = cv2.VideoCapture(str(path))
    if not cap.isOpened():
        return 0.0, 0.0
    try:
        fps = float(cap.get(cv2.CAP_PROP_FPS) or 0.0)
        frames = int(cap.get(cv2.CAP_PROP_FRAME_COUNT) or 0)
        return (frames / fps if fps > 0 else 0.0), fps
    finally:
        cap.release()


def ffmpeg_path() -> str | None:
    exe = shutil.which("ffmpeg")
    if exe:
        return exe
    try:
        import imageio_ffmpeg
        return imageio_ffmpeg.get_ffmpeg_exe()
    except (ImportError, RuntimeError, FileNotFoundError):
        return None


def browser_video(path: str | Path) -> tuple[Path, str | None]:
    """Gera (com cache) uma cópia H.264 com uma faixa escura embaixo.

    O OpenCV grava MP4 em mp4v, que muitos navegadores não tocam. A faixa extra
    evita que os controles do player cubram o placar do rodapé.
    Retorna (caminho_para_exibir, aviso_ou_None).
    """
    src = Path(path)
    if src.stem.endswith("_web"):
        return src, None
    dst = src.with_name(src.stem + "_web.mp4")
    if dst.is_file() and dst.stat().st_size > 0 and dst.stat().st_mtime >= src.stat().st_mtime:
        return dst, None
    exe = ffmpeg_path()
    if not exe:
        return src, "FFmpeg não encontrado: instale imageio-ffmpeg para tocar o vídeo no navegador."
    cmd = [exe, "-nostdin", "-y", "-v", "error", "-i", str(src), "-an",
           "-vf", "scale='min(1280,iw)':-2,pad=iw:ih+80:0:0:color=0x0A111E",
           "-c:v", "libx264", "-preset", "veryfast", "-crf", "25", "-pix_fmt", "yuv420p",
           "-movflags", "+faststart", str(dst)]
    try:
        proc = subprocess.run(cmd, capture_output=True, text=True, timeout=360, shell=False)
    except (OSError, subprocess.TimeoutExpired) as exc:
        dst.unlink(missing_ok=True)
        return src, f"Falha na conversão H.264: {exc}"
    if proc.returncode != 0 or not dst.is_file() or dst.stat().st_size == 0:
        dst.unlink(missing_ok=True)
        return src, f"Falha na conversão H.264: {(proc.stderr or '')[-400:]}"
    return dst, None
