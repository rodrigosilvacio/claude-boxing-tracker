// Porta de boxing_tracker/analytics.py: CSV, série por segundo e precisão/recall/F1.

export const HAND_PT = { left: "Esquerda", right: "Direita" };

export function parseCsv(text) {
  const lines = text.replace(/\r/g, "").split("\n").filter((l) => l.trim() !== "");
  if (!lines.length) return [];
  const header = lines[0].split(",").map((h) => h.trim());
  return lines.slice(1).map((line) => {
    const cells = line.split(",");
    return Object.fromEntries(header.map((h, i) => [h, (cells[i] ?? "").trim()]));
  });
}

export function toCsv(rows, columns) {
  const fmt = (v) => (v === null || v === undefined || Number.isNaN(v) ? "" : String(v));
  return [columns.join(","), ...rows.map((r) => columns.map((c) => fmt(r[c])).join(","))].join("\n") + "\n";
}

export function normalizeHand(value) {
  const h = String(value).trim().toLowerCase().replace("_punch", "");
  return { esquerda: "left", esq: "left", direita: "right", dir: "right" }[h] ?? h;
}

/** Monta o resultado a partir dos CSVs do pipeline (mesmo formato do Python). */
export function resultFromCsv({ events, debug, summary }, duration) {
  const conf = new Map();
  for (const d of parseCsv(debug || "")) {
    if (Number(d.counted) === 1) {
      const key = `${Number(d.time_seconds)}|${Number(d.boxer)}|${d.hand}`;
      if (!conf.has(key)) conf.set(key, d.confidence === "" ? NaN : Number(d.confidence));
    }
  }
  const ev = parseCsv(events).map((e) => ({
    time_seconds: Number(e.time_seconds), boxer: Number(e.boxer), hand: normalizeHand(e.hand ?? e.punch),
  }));
  ev.sort((a, b) => a.time_seconds - b.time_seconds);
  ev.forEach((e, i) => {
    e.event_id = `G${String(i + 1).padStart(3, "0")}`;
    e.confidence = conf.get(`${e.time_seconds}|${e.boxer}|${e.hand}`) ?? NaN;
  });
  const counts = { 1: { left: 0, right: 0 }, 2: { left: 0, right: 0 } };
  for (const s of parseCsv(summary || "")) {
    counts[Number(s.boxer)] = { left: Number(s.left ?? s.left_punch), right: Number(s.right ?? s.right_punch) };
  }
  const last = ev.length ? ev[ev.length - 1].time_seconds : 0;
  return { events: ev, counts, duration: duration > 0 ? duration : last + 0.04 };
}

export function perSecond(events, duration) {
  const n = Math.max(1, Math.ceil(duration));
  const bins = Array.from({ length: n }, (_, s) => ({ second: s, 1: 0, 2: 0 }));
  for (const e of events) {
    const s = Math.floor(e.time_seconds);
    if (s >= 0 && s < n) bins[s][e.boxer] += 1;
  }
  return bins;
}

export function cleanLabels(rows) {
  const out = [];
  rows.forEach((r, i) => {
    const values = [r.time_seconds, r.boxer, r.hand].map((v) => String(v ?? "").trim());
    if (values.every((v) => v === "")) return;
    if (values.some((v) => v === "")) throw new Error(`Linha ${i + 1}: preencha time_seconds, boxer e hand`);
    const t = Number(values[0]), boxer = Number(values[1]), hand = normalizeHand(values[2]);
    if (!Number.isFinite(t) || t < 0) throw new Error(`Linha ${i + 1}: tempo inválido`);
    if (![1, 2].includes(boxer)) throw new Error(`Linha ${i + 1}: boxer deve ser 1 ou 2`);
    if (!["left", "right"].includes(hand)) throw new Error(`Linha ${i + 1}: hand deve ser left/right ou esquerda/direita`);
    out.push({ time_seconds: t, boxer, hand });
  });
  return out;
}

/** Pareamento 1 para 1, guloso pelos pares mais próximos (mesma regra do Python). */
export function evaluate(predicted, labels, tolerance = 0.24) {
  const pred = cleanLabels(predicted), truth = cleanLabels(labels);
  const cand = [];
  pred.forEach((p, pi) => truth.forEach((g, ti) => {
    if (p.boxer !== g.boxer || p.hand !== g.hand) return;
    const gap = Math.abs(p.time_seconds - g.time_seconds);
    if (gap <= tolerance + 1e-9) cand.push([gap, pi, ti]);
  }));
  cand.sort((a, b) => a[0] - b[0] || a[1] - b[1] || a[2] - b[2]);
  const usedP = new Set(), usedT = new Set(), matches = [];
  for (const [gap, pi, ti] of cand) {
    if (usedP.has(pi) || usedT.has(ti)) continue;
    usedP.add(pi); usedT.add(ti);
    matches.push({ detectado: pred[pi].time_seconds, manual: truth[ti].time_seconds,
      boxer: pred[pi].boxer, hand: pred[pi].hand, diferenca: Math.round(gap * 1000) / 1000 });
  }
  const tp = matches.length, fp = pred.length - tp, fn = truth.length - tp;
  const precision = tp + fp ? tp / (tp + fp) : 0;
  const recall = tp + fn ? tp / (tp + fn) : 0;
  const f1 = precision + recall ? (2 * precision * recall) / (precision + recall) : 0;
  return {
    tp, fp, fn, precision, recall, f1, matches,
    missed: truth.filter((_, i) => !usedT.has(i)),
    falsePositives: pred.filter((_, i) => !usedP.has(i)),
  };
}
