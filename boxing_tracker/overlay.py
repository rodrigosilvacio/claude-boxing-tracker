"""Desenho do vídeo anotado: esqueletos, caixas dos lutadores e placar (HUD).

Só afeta a visualização. Nada aqui altera a contagem de golpes.
"""
from __future__ import annotations

from functools import lru_cache
from pathlib import Path

import cv2
import numpy as np
from PIL import Image, ImageDraw, ImageFont

from .detector import SKELETON_EDGES

# Cores por lutador. OpenCV usa BGR; Pillow usa RGB.
FIGHTER_BGR = {1: (255, 150, 30), 2: (40, 190, 255)}
FIGHTER_RGB = {n: (c[2], c[1], c[0]) for n, c in FIGHTER_BGR.items()}
PANEL = (10, 17, 30, 220)
WHITE = (240, 245, 252, 255)
MUTED = (150, 165, 186, 255)

_FONT_CANDIDATES = {
    True: ("/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf",
           "C:/Windows/Fonts/arialbd.ttf", "/System/Library/Fonts/Supplemental/Arial Bold.ttf"),
    False: ("/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf",
            "C:/Windows/Fonts/arial.ttf", "/System/Library/Fonts/Supplemental/Arial.ttf"),
}


@lru_cache(maxsize=48)
def font(size: int, bold: bool = True):
    for candidate in _FONT_CANDIDATES[bold]:
        if Path(candidate).is_file():
            return ImageFont.truetype(candidate, max(8, int(size)))
    return ImageFont.load_default()


def _paste_rgba(frame: np.ndarray, layer: Image.Image, top: int) -> None:
    """Combina uma faixa RGBA sobre o quadro BGR, só na região necessária."""
    h = min(layer.height, frame.shape[0] - top)
    if h <= 0:
        return
    region = frame[top:top + h, :layer.width]
    base = Image.fromarray(cv2.cvtColor(region, cv2.COLOR_BGR2RGB)).convert("RGBA")
    base.alpha_composite(layer.crop((0, 0, region.shape[1], h)))
    region[:] = cv2.cvtColor(np.asarray(base.convert("RGB")), cv2.COLOR_RGB2BGR)


def draw_fighter(frame: np.ndarray, xy, conf, bbox, number: int, track_id: int) -> None:
    """Caixa, etiqueta e esqueleto de um lutador."""
    color = FIGHTER_BGR[number]
    h, w = frame.shape[:2]
    x1, y1, x2, y2 = (int(v) for v in bbox)
    x1, y1, x2, y2 = max(0, x1), max(0, y1), min(w - 1, x2), min(h - 1, y2)
    if x2 <= x1 or y2 <= y1:
        return
    thick = max(2, round(w / 900))
    cv2.rectangle(frame, (x1, y1), (x2, y2), color, thick, cv2.LINE_AA)

    label = f"LUTADOR {number} | ID {track_id}"
    scale = max(0.5, min(1.0, w / 2100))
    (tw, th), _ = cv2.getTextSize(label, cv2.FONT_HERSHEY_SIMPLEX, scale, 2)
    pad = max(6, round(8 * w / 1920))
    ty = y1 - th - 2 * pad - 4 if y1 > th + 2 * pad + 4 else y1 + 4
    tx = min(x1, max(0, w - tw - 2 * pad))
    cv2.rectangle(frame, (tx, ty), (tx + tw + 2 * pad, ty + th + 2 * pad), (24, 20, 16), -1)
    cv2.rectangle(frame, (tx, ty + th + 2 * pad - 3), (tx + tw + 2 * pad, ty + th + 2 * pad), color, -1)
    cv2.putText(frame, label, (tx + pad, ty + pad + th), cv2.FONT_HERSHEY_SIMPLEX,
                scale, (255, 255, 255), 2, cv2.LINE_AA)

    for a, b in SKELETON_EDGES:
        if conf[a] >= 0.25 and conf[b] >= 0.25:
            pa = tuple(int(v) for v in xy[a])
            pb = tuple(int(v) for v in xy[b])
            cv2.line(frame, pa, pb, color, thick, cv2.LINE_AA)
    for k in range(5, 11):  # ombros, cotovelos e punhos
        if conf[k] >= 0.25:
            cv2.circle(frame, tuple(int(v) for v in xy[k]), max(3, round(w / 540)),
                       (255, 255, 255), -1, cv2.LINE_AA)


def draw_hud(frame: np.ndarray, counts: dict[int, dict[str, int]], t: float,
             flash: tuple[int, str] | None = None) -> np.ndarray:
    """Placar estilo transmissão: cabeçalho com tempo e alerta, rodapé com contagens.

    `counts` = {1: {"left": n, "right": n}, 2: {...}}
    `flash`  = (lutador, mão) do golpe mais recente, enquanto deve aparecer.
    """
    h, w = frame.shape[:2]
    s = max(0.45, min(w / 1920, h / 1080))
    pad, radius = round(22 * s), max(6, round(14 * s))
    pill = round(50 * s)

    # Cabeçalho
    top = Image.new("RGBA", (w, pad + pill + 4), (0, 0, 0, 0))
    d = ImageDraw.Draw(top)
    d.rounded_rectangle((pad, pad, pad + round(320 * s), pad + pill), radius, fill=PANEL)
    d.text((pad + round(18 * s), pad + round(12 * s)), "BOXING TRACKER", font=font(round(23 * s)), fill=WHITE)
    clock = f"{int(t // 60):02d}:{t % 60:04.1f}"
    cw = round(150 * s)
    d.rounded_rectangle((w - pad - cw, pad, w - pad, pad + pill), radius, fill=PANEL)
    d.text((w - pad - cw + round(20 * s), pad + round(9 * s)), clock, font=font(round(28 * s)), fill=WHITE)
    if flash:
        number, hand = flash
        text = f"LUTADOR {number} · {'ESQUERDA' if hand == 'left' else 'DIREITA'}"
        aw = round(400 * s)
        ax = (w - aw) // 2
        d.rounded_rectangle((ax, pad, ax + aw, pad + pill), radius, fill=PANEL,
                            outline=FIGHTER_RGB[number] + (255,), width=max(2, round(2 * s)))
        d.text((ax + round(20 * s), pad + round(13 * s)), text, font=font(round(20 * s)), fill=WHITE)
    _paste_rgba(frame, top, 0)

    # Rodapé com um cartão por lutador
    card_h = round(150 * s)
    y0 = max(0, h - pad - card_h)
    bottom = Image.new("RGBA", (w, h - y0), (0, 0, 0, 0))
    d = ImageDraw.Draw(bottom)
    gap = round(16 * s)
    card_w = (w - 2 * pad - gap) // 2
    for number in (1, 2):
        x = pad + (number - 1) * (card_w + gap)
        accent = FIGHTER_RGB[number] + (255,)
        c = counts.get(number, {})
        left, right = int(c.get("left", 0)), int(c.get("right", 0))
        d.rounded_rectangle((x, 0, x + card_w, card_h), radius, fill=PANEL, outline=accent, width=max(1, round(2 * s)))
        d.text((x + round(22 * s), round(12 * s)), f"LUTADOR {number}", font=font(round(22 * s)), fill=accent)
        cols = (("ESQUERDA", left, WHITE), ("DIREITA", right, WHITE), ("TOTAL", left + right, accent))
        col_w = (card_w - round(44 * s)) // 3
        for i, (label, value, color) in enumerate(cols):
            cx = x + round(22 * s) + i * col_w
            d.text((cx, round(52 * s)), label, font=font(round(15 * s)), fill=MUTED)
            d.text((cx, round(72 * s)), f"{value:02d}", font=font(round(56 * s)), fill=color)
    _paste_rgba(frame, bottom, y0)
    return frame
