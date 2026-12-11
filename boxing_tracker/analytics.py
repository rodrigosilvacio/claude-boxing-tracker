"""Leitura dos resultados e métricas de validação. Sem dependência de Streamlit ou YOLO."""
from __future__ import annotations

from dataclasses import dataclass
from pathlib import Path
import math

import pandas as pd

HANDS = ("left", "right")
BOXERS = (1, 2)
HAND_PT = {"left": "Esquerda", "right": "Direita"}


@dataclass
class FightResult:
    folder: Path
    events: pd.DataFrame   # event_id, time_seconds, boxer, hand, confidence
    debug: pd.DataFrame
    summary: pd.DataFrame  # boxer, left, right, total
    duration: float

    def count(self, boxer: int, hand: str | None = None) -> int:
        row = self.summary.loc[self.summary["boxer"] == boxer]
        if row.empty:
            return 0
        return int(row.iloc[0]["total" if hand is None else hand])

    @property
    def total(self) -> int:
        return int(self.summary["total"].sum())


def _normalize_hand(series: pd.Series) -> pd.Series:
    return (series.astype(str).str.strip().str.lower()
            .str.replace("_punch", "", regex=False)
            .replace({"esquerda": "left", "esq": "left", "direita": "right", "dir": "right"}))


def _read(path: Path, required: set[str]) -> pd.DataFrame:
    if not path.is_file():
        raise FileNotFoundError(f"Arquivo ausente: {path.name} em {path.parent}")
    df = pd.read_csv(path)
    missing = required - set(df.columns)
    if missing:
        raise ValueError(f"{path.name} sem as colunas: {', '.join(sorted(missing))}")
    return df


def load_result(folder: str | Path, duration: float | None = None) -> FightResult:
    folder = Path(folder)
    events = _read(folder / "events.csv", {"time_seconds", "boxer", "hand"})
    debug = _read(folder / "debug.csv", {"time_seconds", "boxer", "hand", "confidence", "counted"})
    summary = _read(folder / "summary.csv", {"boxer", "left", "right", "total"})

    events = events.assign(
        time_seconds=pd.to_numeric(events["time_seconds"], errors="raise"),
        boxer=pd.to_numeric(events["boxer"], errors="raise").astype(int),
        hand=_normalize_hand(events["hand"]) if len(events) else events["hand"].astype(str),
    )
    if not events["boxer"].isin(BOXERS).all() or not events["hand"].isin(HANDS).all():
        raise ValueError("events.csv contém lutador ou mão desconhecidos")
    events = events.sort_values("time_seconds", kind="stable").reset_index(drop=True)
    events["event_id"] = [f"G{i:03d}" for i in range(1, len(events) + 1)]

    debug = debug.assign(
        time_seconds=pd.to_numeric(debug["time_seconds"], errors="coerce"),
        boxer=pd.to_numeric(debug["boxer"], errors="coerce"),
        confidence=pd.to_numeric(debug["confidence"], errors="coerce"),
        counted=pd.to_numeric(debug["counted"], errors="coerce").fillna(0).astype(int),
    )
    fired = debug.loc[debug["counted"] == 1, ["time_seconds", "boxer", "hand", "confidence"]]
    fired = fired.drop_duplicates(["time_seconds", "boxer", "hand"])
    events = events.merge(fired, on=["time_seconds", "boxer", "hand"], how="left")
    if "confidence" not in events:
        events["confidence"] = float("nan")

    for col in ("boxer", "left", "right", "total"):
        summary[col] = pd.to_numeric(summary[col], errors="raise").astype(int)
    summary = summary.sort_values("boxer").reset_index(drop=True)

    if not duration or duration <= 0:
        last = [float(df["time_seconds"].max()) for df in (debug, events) if len(df)]
        duration = (max(last) if last else 0.0) + 0.04
    cols = ["event_id", "time_seconds", "boxer", "hand", "confidence"]
    return FightResult(folder, events[cols], debug, summary, float(duration))


def per_second(events: pd.DataFrame, duration: float) -> pd.DataFrame:
    """Contagem real por janela de 1 segundo (inclui zeros), sem interpolação."""
    seconds = range(max(1, math.ceil(duration)))
    grid = pd.MultiIndex.from_product([seconds, BOXERS], names=["second", "boxer"])
    if events.empty:
        return pd.DataFrame(index=grid).assign(count=0).reset_index()
    counts = (events.assign(second=events["time_seconds"].astype(float).floordiv(1).astype(int))
              .groupby(["second", "boxer"]).size())
    return counts.reindex(grid, fill_value=0).rename("count").reset_index()


def clean_labels(df: pd.DataFrame) -> pd.DataFrame:
    """Valida rótulos manuais (time_seconds, boxer, hand). Aceita 'esquerda'/'direita'."""
    required = {"time_seconds", "boxer", "hand"}
    if required - set(df.columns):
        raise ValueError("Os rótulos precisam das colunas: time_seconds, boxer, hand")
    out = df[["time_seconds", "boxer", "hand"]].copy()
    out = out.replace(r"^\s*$", pd.NA, regex=True).dropna(how="all")
    if out.empty:
        return pd.DataFrame({"time_seconds": pd.Series(dtype=float),
                             "boxer": pd.Series(dtype=int), "hand": pd.Series(dtype=str)})
    if out.isna().any().any():
        raise ValueError("Toda linha precisa de time_seconds, boxer e hand")
    out["time_seconds"] = pd.to_numeric(out["time_seconds"], errors="raise").astype(float)
    out["boxer"] = pd.to_numeric(out["boxer"], errors="raise").astype(int)
    out["hand"] = _normalize_hand(out["hand"])
    if not out["boxer"].isin(BOXERS).all() or not out["hand"].isin(HANDS).all():
        raise ValueError("boxer deve ser 1 ou 2 e hand deve ser left/right (ou esquerda/direita)")
    if not out["time_seconds"].map(lambda v: math.isfinite(v) and v >= 0).all():
        raise ValueError("Os tempos devem ser segundos válidos e não negativos")
    return out.reset_index(drop=True)


def evaluate(predicted: pd.DataFrame, labels: pd.DataFrame, tolerance: float = 0.24) -> dict:
    """Compara detecções com rótulos manuais.

    Pareamento 1 para 1: mesmo lutador, mesma mão, diferença de tempo <= tolerância.
    Os pares mais próximos são aceitos primeiro (guloso), sem reutilizar eventos.
    """
    if not 0 < tolerance <= 2:
        raise ValueError("A tolerância deve estar entre 0 e 2 segundos")
    pred = clean_labels(predicted)
    truth = clean_labels(labels)

    candidates = []
    for (boxer, hand), p_group in pred.groupby(["boxer", "hand"]):
        t_group = truth[(truth["boxer"] == boxer) & (truth["hand"] == hand)]
        for pi, pt in p_group["time_seconds"].items():
            for ti, tt in t_group["time_seconds"].items():
                gap = abs(pt - tt)
                if gap <= tolerance + 1e-9:
                    candidates.append((gap, pi, ti))

    used_p, used_t, matches = set(), set(), []
    for gap, pi, ti in sorted(candidates):
        if pi in used_p or ti in used_t:
            continue
        used_p.add(pi)
        used_t.add(ti)
        matches.append({"tempo_detectado": pred.at[pi, "time_seconds"], "tempo_manual": truth.at[ti, "time_seconds"],
                        "boxer": int(pred.at[pi, "boxer"]), "hand": pred.at[pi, "hand"],
                        "diferenca_s": round(gap, 3)})

    tp = len(matches)
    fp = len(pred) - tp
    fn = len(truth) - tp
    precision = tp / (tp + fp) if tp + fp else 0.0
    recall = tp / (tp + fn) if tp + fn else 0.0
    f1 = 2 * precision * recall / (precision + recall) if precision + recall else 0.0
    return {
        "tp": tp, "fp": fp, "fn": fn, "precision": precision, "recall": recall, "f1": f1,
        "matches": pd.DataFrame(matches),
        "missed": truth.drop(index=list(used_t)).reset_index(drop=True),
        "false_positives": pred.drop(index=list(used_p)).reset_index(drop=True),
    }
