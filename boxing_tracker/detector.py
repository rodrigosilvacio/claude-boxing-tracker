"""Detecção heurística de tentativas de golpe a partir de keypoints de pose.

Este módulo não depende de YOLO nem de OpenCV: recebe keypoints no formato
COCO (17 pontos, coordenadas em pixels) e devolve eventos de golpe por mão.
Isso permite testar a lógica de contagem com dados sintéticos.

Ideia central
-------------
Para cada braço medimos o quanto o punho está à frente do ombro, na direção
do oponente, normalizado pelo tamanho do tronco. Um golpe é registrado quando
o punho se afasta da "posição de guarda" (linha de base adaptativa) além de um
limiar, com velocidade mínima e cotovelo estendido. Depois disso o braço fica
"travado" até o punho voltar para perto da guarda, para que uma extensão longa
não seja contada duas vezes.

Importante: é uma heurística sobre poses pré-treinadas, não um classificador
treinado. Conta TENTATIVAS de golpe, não golpes conectados.
"""
from __future__ import annotations

from dataclasses import dataclass, field
import math

import numpy as np

# Índices COCO de keypoints usados pelo modelo YOLO Pose.
L_SHOULDER, R_SHOULDER = 5, 6
L_ELBOW, R_ELBOW = 7, 8
L_WRIST, R_WRIST = 9, 10
L_HIP, R_HIP = 11, 12

ARMS = {
    "left": (L_SHOULDER, L_ELBOW, L_WRIST),
    "right": (R_SHOULDER, R_ELBOW, R_WRIST),
}

# Ligações do esqueleto desenhadas no vídeo anotado (tronco, braços e pernas).
SKELETON_EDGES = (
    (5, 6), (5, 7), (7, 9), (6, 8), (8, 10), (5, 11), (6, 12),
    (11, 12), (11, 13), (13, 15), (12, 14), (14, 16),
)


@dataclass(frozen=True)
class DetectorConfig:
    """Parâmetros da heurística. Distâncias em "comprimentos de tronco"."""

    min_extension: float = 0.34   # deslocamento mínimo do punho além da guarda
    min_velocity: float = 0.027   # avanço mínimo por quadro (após suavização)
    rearm_extension: float = 0.17  # o punho precisa voltar até aqui para rearmar
    min_elbow_angle: float = 82.0  # graus; evita contar braço dobrado (guarda)
    min_reach: float = 0.72       # distância ombro-punho mínima
    smoothing: float = 0.66       # peso da amostra nova na média exponencial
    cooldown_seconds: float = 0.18
    lost_reset_seconds: float = 0.35
    min_keypoint_conf: float = 0.20
    max_wrist_drop: float = 1.15  # punho muito abaixo do ombro = keypoint suspeito


def elbow_angle(shoulder, elbow, wrist) -> float:
    """Ângulo interno do cotovelo em graus (180 = braço totalmente estendido)."""
    u = np.asarray(shoulder, float) - np.asarray(elbow, float)
    v = np.asarray(wrist, float) - np.asarray(elbow, float)
    norm = float(np.linalg.norm(u) * np.linalg.norm(v))
    if norm < 1e-9:
        return 0.0
    cos = float(np.clip(np.dot(u, v) / norm, -1.0, 1.0))
    return math.degrees(math.acos(cos))


def body_scale(xy: np.ndarray, bbox) -> float:
    """Escala do lutador: distância entre ombros e quadris (com piso pela altura da caixa)."""
    mid_shoulders = (xy[L_SHOULDER] + xy[R_SHOULDER]) / 2.0
    mid_hips = (xy[L_HIP] + xy[R_HIP]) / 2.0
    torso = float(np.linalg.norm(mid_shoulders - mid_hips))
    box_height = float(bbox[3] - bbox[1])
    return max(torso, 0.2 * box_height, 1.0)


@dataclass
class ArmStroke:
    """Máquina de estados de um braço: GUARDA (armado) -> EXTENSÃO (travado) -> GUARDA."""

    config: DetectorConfig = field(default_factory=DetectorConfig)
    level: float | None = None      # posição suavizada do punho à frente do ombro
    baseline: float | None = None   # posição estimada de guarda
    armed: bool = True
    frames: int = 0
    frames_lost: int = 0
    last_fire: int = -10_000
    velocity: float = 0.0
    extension: float = 0.0
    count: int = 0

    def reset(self) -> None:
        self.level = None
        self.baseline = None
        self.armed = True

    def step(self, forward: float | None, angle: float, reach: float, fps: float) -> bool:
        """Processa um quadro. Retorna True quando uma nova tentativa de golpe é registrada."""
        cfg = self.config
        self.frames += 1

        if forward is None or not math.isfinite(forward):
            self.frames_lost += 1
            # Perder o keypoint por pouco tempo não rearma o braço (evita contagem dupla).
            if self.frames_lost > max(5, int(fps * cfg.lost_reset_seconds)):
                self.reset()
            return False
        self.frames_lost = 0

        if self.level is None:
            self.level = self.baseline = float(forward)
            self.velocity = self.extension = 0.0
            return False

        previous = self.level
        self.level = cfg.smoothing * float(forward) + (1.0 - cfg.smoothing) * previous
        self.velocity = self.level - previous

        if self.armed:
            # A guarda acompanha recuos rapidamente e avanços pequenos bem devagar,
            # para não "perseguir" o punho quando ele começa a sair num golpe.
            if self.level <= self.baseline:
                self.baseline = 0.65 * self.baseline + 0.35 * self.level
            elif self.level < self.baseline + 0.13:
                self.baseline = 0.98 * self.baseline + 0.02 * self.level

        self.extension = max(0.0, self.level - self.baseline)
        cooled = self.frames - self.last_fire >= max(4, int(fps * cfg.cooldown_seconds))
        arm_open = angle >= cfg.min_elbow_angle and reach >= cfg.min_reach

        fired = (
            self.armed and cooled and arm_open
            and self.extension >= cfg.min_extension
            and self.velocity >= cfg.min_velocity
        )
        if fired:
            self.armed = False
            self.last_fire = self.frames
            self.count += 1
        elif not self.armed and self.extension <= cfg.rearm_extension:
            # Só rearma depois de recolher o braço de forma visível.
            self.armed = True
            self.baseline = self.level
        return fired


class FighterPunchCounter:
    """Contador de golpes de um lutador (mão esquerda e direita anatômicas).

    `facing` = +1 se o oponente está à direita na imagem, -1 se à esquerda.
    """

    def __init__(self, facing: int = 1, config: DetectorConfig | None = None):
        if facing not in (1, -1):
            raise ValueError("facing deve ser +1 ou -1")
        self.facing = facing
        self.config = config or DetectorConfig()
        self.arms = {side: ArmStroke(self.config) for side in ARMS}

    @property
    def counts(self) -> dict[str, int]:
        return {side: arm.count for side, arm in self.arms.items()}

    def _arm_features(self, xy: np.ndarray, conf: np.ndarray, scale: float, side: str):
        s_i, e_i, w_i = ARMS[side]
        cfg = self.config
        for k in (s_i, e_i, w_i):
            point = xy[k]
            if conf[k] < cfg.min_keypoint_conf or not np.all(np.isfinite(point)) or not np.any(point):
                return None
        shoulder, elbow, wrist = xy[s_i], xy[e_i], xy[w_i]
        if (wrist[1] - shoulder[1]) / scale > cfg.max_wrist_drop:
            return None  # punho "caído" muito abaixo do ombro: provável erro de pose
        forward = float((wrist[0] - shoulder[0]) * self.facing / scale)
        reach = float(np.linalg.norm(wrist - shoulder) / scale)
        return forward, elbow_angle(shoulder, elbow, wrist), reach, float(conf[w_i])

    def update(self, xy, conf, bbox, fps: float) -> tuple[list[str], dict[str, dict]]:
        """Atualiza com a pose de um quadro. Retorna (mãos que golpearam, diagnóstico por mão)."""
        xy = np.asarray(xy, float)
        conf = np.asarray(conf, float)
        scale = body_scale(xy, bbox)
        punches: list[str] = []
        diagnostics: dict[str, dict] = {}
        for side, arm in self.arms.items():
            features = self._arm_features(xy, conf, scale, side)
            if features is None:
                forward, angle, reach, wrist_conf = None, 0.0, 0.0, 0.0
            else:
                forward, angle, reach, wrist_conf = features
            fired = arm.step(forward, angle, reach, fps)
            if fired:
                punches.append(side)
            diagnostics[side] = {
                "forward": forward,
                "travel": arm.extension,
                "speed": arm.velocity,
                "angle": angle,
                "confidence": wrist_conf,
                "counted": int(fired),
            }
        return punches, diagnostics


def pick_two_fighters(detections: list[tuple[int, np.ndarray]]) -> list[int]:
    """Escolhe os dois maiores corpos detectados e os ordena da esquerda para a direita.

    `detections` é uma lista de (track_id, bbox_xyxy). Retorna [id_boxer1, id_boxer2]
    ou lista vazia se houver menos de duas pessoas.
    """
    if len(detections) < 2:
        return []

    def area(box):
        return max(0.0, float(box[2] - box[0])) * max(0.0, float(box[3] - box[1]))

    biggest = sorted(detections, key=lambda d: area(d[1]), reverse=True)[:2]
    biggest.sort(key=lambda d: float(d[1][0] + d[1][2]) / 2.0)
    return [int(track_id) for track_id, _ in biggest]
