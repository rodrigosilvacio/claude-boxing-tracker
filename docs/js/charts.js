// Gráficos SVG leves, sem dependências, com tooltip por marca.
// Cores validadas (fundo escuro, daltonismo): lutadores #3D9BFF/#C98A12, mãos #26A69A/#A77BFF.

export const CHART_COLOR = { 1: "#3D9BFF", 2: "#C98A12", left: "#26A69A", right: "#A77BFF" };
const NS = "http://www.w3.org/2000/svg";
const AXIS = "#8ea4bf", GRID = "#22324a";

function el(tag, attrs = {}, parent) {
  const node = document.createElementNS(NS, tag);
  for (const [k, v] of Object.entries(attrs)) node.setAttribute(k, v);
  parent?.appendChild(node);
  return node;
}

function text(parent, x, y, value, attrs = {}) {
  const t = el("text", { x, y, fill: AXIS, "font-size": 11, ...attrs }, parent);
  t.textContent = value;
  return t;
}

let tip;
function tooltip() {
  if (!tip) {
    tip = document.createElement("div");
    tip.className = "chart-tip";
    document.body.appendChild(tip);
  }
  return tip;
}

function hover(node, lines) {
  node.addEventListener("mousemove", (ev) => {
    const t = tooltip();
    t.replaceChildren(...lines.map((l, i) => {
      const d = document.createElement("div");
      d.textContent = l;
      if (i === 0) d.className = "chart-tip-title";
      return d;
    }));
    t.style.display = "block";
    t.style.left = `${ev.clientX + 14}px`;
    t.style.top = `${ev.clientY + 14}px`;
  });
  node.addEventListener("mouseleave", () => { tooltip().style.display = "none"; });
}

// Barra com topo arredondado (4px) ancorada na linha de base.
function bar(parent, x, y, w, h, color) {
  const r = Math.min(4, w / 2, h);
  const d = `M${x},${y + h} V${y + r} Q${x},${y} ${x + r},${y} H${x + w - r} Q${x + w},${y} ${x + w},${y + r} V${y + h} Z`;
  return el("path", { d, fill: color }, parent);
}

function frame(container, height) {
  container.replaceChildren();
  const width = Math.max(320, container.clientWidth || 600);
  const svg = el("svg", { viewBox: `0 0 ${width} ${height}`, width: "100%", height, role: "img" }, container);
  return { svg, width, height };
}

function yAxis(svg, m, plotW, plotH, max, label) {
  const step = max <= 5 ? 1 : Math.ceil(max / 5);
  for (let v = 0; v <= max; v += step) {
    const y = m.t + plotH - (v / max) * plotH;
    el("line", { x1: m.l, x2: m.l + plotW, y1: y, y2: y, stroke: GRID, "stroke-width": 1 }, svg);
    text(svg, m.l - 8, y + 4, v, { "text-anchor": "end" });
  }
  text(svg, 12, m.t + plotH / 2, label, { transform: `rotate(-90 12 ${m.t + plotH / 2})`, "text-anchor": "middle" });
}

/** Barras agrupadas. groups=[{label, values:{key:n}}], series=[{key,label,color}] */
export function groupedBars(container, { groups, series, yLabel, xLabel, tipTitle, height = 300 }) {
  const { svg, width } = frame(container, height);
  const m = { l: 46, r: 12, t: 12, b: 44 };
  const plotW = width - m.l - m.r, plotH = height - m.t - m.b;
  const max = Math.max(1, ...groups.flatMap((g) => series.map((s) => g.values[s.key])));
  yAxis(svg, m, plotW, plotH, max, yLabel);
  const gw = plotW / groups.length;
  const bw = Math.max(2, Math.min(28, (gw * 0.72 - 2 * (series.length - 1)) / series.length));
  const labelEvery = Math.ceil(groups.length / 20);
  groups.forEach((g, gi) => {
    const start = m.l + gi * gw + (gw - (bw * series.length + 2 * (series.length - 1))) / 2;
    series.forEach((s, si) => {
      const v = g.values[s.key];
      const h = (v / max) * plotH;
      const x = start + si * (bw + 2);
      if (h > 0) bar(svg, x, m.t + plotH - h, bw, h, s.color);
      const hit = el("rect", { x: x - 2, y: m.t, width: bw + 4, height: plotH, fill: "transparent" }, svg);
      hover(hit, [tipTitle(g), `${s.label}: ${v}`]);
    });
    if (gi % labelEvery === 0) text(svg, m.l + gi * gw + gw / 2, m.t + plotH + 16, g.label, { "text-anchor": "middle" });
  });
  el("line", { x1: m.l, x2: m.l + plotW, y1: m.t + plotH, y2: m.t + plotH, stroke: AXIS }, svg);
  if (xLabel) text(svg, m.l + plotW / 2, height - 6, xLabel, { "text-anchor": "middle" });
}

/** Faixas de eventos: 4 linhas (lutador x mão), círculo = esquerda, losango = direita. */
export function eventLanes(container, events, duration, onPick) {
  const height = 250;
  const { svg, width } = frame(container, height);
  const m = { l: 104, r: 16, t: 14, b: 40 };
  const plotW = width - m.l - m.r, plotH = height - m.t - m.b;
  const lanes = [[1, "left"], [1, "right"], [2, "left"], [2, "right"]];
  const laneH = plotH / lanes.length;
  const x = (t) => m.l + (t / Math.max(1, duration)) * plotW;
  for (let s = 0; s <= Math.ceil(duration); s += Math.max(1, Math.ceil(duration / 12))) {
    el("line", { x1: x(s), x2: x(s), y1: m.t, y2: m.t + plotH, stroke: GRID }, svg);
    text(svg, x(s), m.t + plotH + 16, `${s}s`, { "text-anchor": "middle" });
  }
  text(svg, m.l + plotW / 2, height - 6, "Tempo (s)", { "text-anchor": "middle" });
  lanes.forEach(([b, h], i) => {
    const y = m.t + laneH * i + laneH / 2;
    text(svg, m.l - 10, y + 4, `L${b} · ${h === "left" ? "ESQUERDA" : "DIREITA"}`, { "text-anchor": "end" });
    for (const e of events.filter((ev) => ev.boxer === b && ev.hand === h)) {
      const cx = x(e.time_seconds), r = 6;
      const attrs = { fill: CHART_COLOR[b], stroke: "#0c1524", "stroke-width": 2, cursor: "pointer" };
      const mark = h === "left"
        ? el("circle", { cx, cy: y, r, ...attrs }, svg)
        : el("path", { d: `M${cx},${y - 7} L${cx + 7},${y} L${cx},${y + 7} L${cx - 7},${y} Z`, ...attrs }, svg);
      const hit = el("circle", { cx, cy: y, r: 12, fill: "transparent", cursor: "pointer" }, svg);
      for (const node of [mark, hit]) {
        hover(node, [`${e.event_id} · ${e.time_seconds.toFixed(2)}s`, `Lutador ${b} · ${h === "left" ? "Esquerda" : "Direita"}`, "Clique para ver no vídeo"]);
        node.addEventListener("click", () => onPick?.(e));
      }
    }
  });
}
