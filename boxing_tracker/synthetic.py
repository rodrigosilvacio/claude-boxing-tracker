"""Gerador de lutas sintéticas (poses COCO) para demo e testes.

Cria dois "bonecos" em guarda que soltam golpes em instantes conhecidos.
Como sabemos exatamente quando cada golpe acontece, a demo já vem com um
gabarito (ground truth) para exercitar o laboratório de acurácia.
"""
from __future__ import annotations

from dataclasses import dataclass
import math

import numpy as np

TORSO = 120.0  # pixels entre ombros e quadris


@dataclass(frozen=True)
class ScheduledPunch:
    time_seconds: float
    boxer: int
    hand: str  # "left" | "right"


def default_schedule() -> list[ScheduledPunch]:
    """Roteiro de ~14 s com jabs, diretos, combinações e momentos de pausa."""
    plan = [
        (0.9, 1, "left"), (1.6, 2, "left"), (2.1, 2, "right"), (2.8, 1, "left"), (3.25, 1, "right"),
        (4.0, 2, "left"), (4.9, 1, "left"), (5.3, 1, "left"), (5.75, 1, "right"), (6.6, 2, "right"),
        (7.2, 2, "left"), (7.65, 2, "right"), (8.1, 2, "left"), (9.0, 1, "right"), (9.8, 2, "left"),
        (10.4, 1, "left"), (10.85, 1, "right"), (11.5, 2, "right"), (12.3, 1, "left"), (12.8, 2, "left"),
        (13.3, 2, "right"),
    ]
    return [ScheduledPunch(t, b, h) for t, b, h in plan]


def _punch_profile(dt: float, duration: float = 0.36) -> float:
    """0 -> 1 -> 0 ao longo do golpe (extensão rápida, retorno um pouco mais lento)."""
    if dt < 0 or dt > duration:
        return 0.0
    peak = duration * 0.4
    if dt <= peak:
        return math.sin(0.5 * math.pi * dt / peak)
    return math.cos(0.5 * math.pi * (dt - peak) / (duration - peak))


def fighter_pose(center_x: float, ground_y: float, facing: int, extension: dict[str, float],
                 sway: float = 0.0) -> np.ndarray:
    """Retorna 17 keypoints COCO (x, y) para um lutador em guarda.

    `extension[hand]` em [0, 1]: 0 = guarda, 1 = braço totalmente estendido.
    """
    xy = np.zeros((17, 2), float)
    hip_y = ground_y - 1.6 * TORSO
    sh_y = hip_y - TORSO
    cx = center_x + sway
    half = 0.32 * TORSO
    # Em perfil, o ombro da frente fica mais perto do oponente.
    shoulders = {"left": np.array([cx + facing * half * 0.4, sh_y]),
                 "right": np.array([cx - facing * half * 0.4, sh_y + 4])}
    xy[0] = [cx + facing * 0.15 * TORSO, sh_y - 0.45 * TORSO]          # nariz
    xy[1] = xy[2] = xy[0] + [0, -6]                                    # olhos
    xy[3] = xy[4] = xy[0] + [-facing * 12, 0]                          # orelhas
    for hand, s_idx, e_idx, w_idx in (("left", 5, 7, 9), ("right", 6, 8, 10)):
        s = shoulders[hand]
        e_val = float(np.clip(extension.get(hand, 0.0), 0.0, 1.0))
        guard_elbow = s + [facing * 0.12 * TORSO, 0.42 * TORSO]
        guard_wrist = s + [facing * 0.36 * TORSO, -0.12 * TORSO]
        full_elbow = s + [facing * 0.55 * TORSO, -0.02 * TORSO]
        full_wrist = s + [facing * 1.12 * TORSO, -0.05 * TORSO]
        xy[s_idx] = s
        xy[e_idx] = guard_elbow + e_val * (full_elbow - guard_elbow)
        xy[w_idx] = guard_wrist + e_val * (full_wrist - guard_wrist)
    xy[11] = [cx + facing * half * 0.3, hip_y]
    xy[12] = [cx - facing * half * 0.3, hip_y + 3]
    xy[13] = [cx + facing * 0.35 * TORSO, hip_y + 0.8 * TORSO]
    xy[14] = [cx - facing * 0.30 * TORSO, hip_y + 0.8 * TORSO]
    xy[15] = [cx + facing * 0.45 * TORSO, ground_y]
    xy[16] = [cx - facing * 0.40 * TORSO, ground_y]
    return xy


def bbox_of(xy: np.ndarray, margin: float = 18.0) -> np.ndarray:
    return np.array([xy[:, 0].min() - margin, xy[:, 1].min() - margin,
                     xy[:, 0].max() + margin, xy[:, 1].max() + margin])


def simulate(duration: float = 14.0, fps: float = 25.0, width: int = 1280, height: int = 720,
             schedule: list[ScheduledPunch] | None = None, noise_px: float = 1.5, seed: int = 7):
    """Gera quadro a quadro: yield (t, {boxer: (xy, conf, bbox)}).

    Lutador 1 à esquerda olhando para a direita; Lutador 2 à direita olhando para a esquerda.
    """
    schedule = default_schedule() if schedule is None else schedule
    rng = np.random.default_rng(seed)
    ground = height - 185
    for i in range(int(round(duration * fps))):
        t = i / fps
        frame = {}
        for boxer, cx, facing in ((1, width * 0.36, 1), (2, width * 0.64, -1)):
            ext = {"left": 0.0, "right": 0.0}
            for p in schedule:
                if p.boxer == boxer:
                    ext[p.hand] = max(ext[p.hand], _punch_profile(t - p.time_seconds))
            sway = 10 * math.sin(2 * math.pi * 0.45 * t + boxer)
            xy = fighter_pose(cx, ground, facing, ext, sway)
            xy = xy + rng.normal(0, noise_px, xy.shape)
            conf = np.clip(rng.normal(0.9, 0.05, 17), 0.3, 1.0)
            frame[boxer] = (xy, conf, bbox_of(xy))
        yield t, frame
