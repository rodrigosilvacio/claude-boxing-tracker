// Desenho no canvas sobre o vídeo: esqueletos, etiquetas e placar.
import { SKELETON_EDGES } from "./detector.js?v=202612112345";

export const FIGHTER_COLOR = { 1: "#3D9BFF", 2: "#FFBE28" }; // vívidas sobre vídeo
const PANEL = "rgba(10,17,30,0.86)";

function roundRect(ctx, x, y, w, h, r) {
  ctx.beginPath();
  ctx.roundRect(x, y, w, h, r);
}

export function drawFighter(ctx, pose, n) {
  const { xy, conf, bbox } = pose;
  const W = ctx.canvas.width;
  const color = FIGHTER_COLOR[n];
  const lw = Math.max(2, Math.round(W / 700));
  ctx.lineWidth = lw;
  ctx.strokeStyle = color;
  ctx.strokeRect(bbox[0], bbox[1], bbox[2] - bbox[0], bbox[3] - bbox[1]);
  for (const [a, b] of SKELETON_EDGES) {
    if (conf[a] < 0.3 || conf[b] < 0.3) continue;
    ctx.beginPath();
    ctx.moveTo(xy[a][0], xy[a][1]);
    ctx.lineTo(xy[b][0], xy[b][1]);
    ctx.stroke();
  }
  ctx.fillStyle = "#fff";
  for (let k = 5; k <= 10; k++) {
    if (conf[k] < 0.3) continue;
    ctx.beginPath();
    ctx.arc(xy[k][0], xy[k][1], Math.max(3, W / 450), 0, Math.PI * 2);
    ctx.fill();
  }
  const fs = Math.max(12, Math.round(W / 70));
  ctx.font = `700 ${fs}px system-ui, sans-serif`;
  const label = `LUTADOR ${n}`;
  const tw = ctx.measureText(label).width + fs;
  const ty = bbox[1] > fs * 2 ? bbox[1] - fs * 1.7 : bbox[1] + 4;
  ctx.fillStyle = PANEL;
  ctx.fillRect(bbox[0], ty, tw, fs * 1.5);
  ctx.fillStyle = color;
  ctx.fillRect(bbox[0], ty + fs * 1.5 - 3, tw, 3);
  ctx.fillStyle = "#fff";
  ctx.fillText(label, bbox[0] + fs / 2, ty + fs * 1.1);
}

/** counts = {1:{left,right},2:{...}}; flash = {boxer, hand} | null */
export function drawHud(ctx, counts, t, flash) {
  const W = ctx.canvas.width, H = ctx.canvas.height;
  const s = Math.max(0.45, Math.min(W / 1920, H / 1080));
  const pad = 22 * s, r = 12 * s, pill = 48 * s;
  ctx.textBaseline = "middle";

  ctx.fillStyle = PANEL;
  roundRect(ctx, W - pad - 150 * s, pad, 150 * s, pill, r);
  ctx.fill();
  ctx.fillStyle = "#f2f6fc";
  ctx.font = `700 ${26 * s}px ui-monospace, monospace`;
  const clock = `${String(Math.floor(t / 60)).padStart(2, "0")}:${(t % 60).toFixed(1).padStart(4, "0")}`;
  ctx.fillText(clock, W - pad - 130 * s, pad + pill / 2);

  if (flash) {
    const text = `LUTADOR ${flash.boxer} · ${flash.hand === "left" ? "ESQUERDA" : "DIREITA"}`;
    ctx.font = `700 ${20 * s}px system-ui, sans-serif`;
    const w = ctx.measureText(text).width + 40 * s;
    ctx.fillStyle = PANEL;
    roundRect(ctx, (W - w) / 2, pad, w, pill, r);
    ctx.fill();
    ctx.strokeStyle = FIGHTER_COLOR[flash.boxer];
    ctx.lineWidth = 2 * s;
    ctx.stroke();
    ctx.fillStyle = "#fff";
    ctx.fillText(text, (W - w) / 2 + 20 * s, pad + pill / 2);
  }

  const cardH = 120 * s, gap = 14 * s;
  const cardW = (W - 2 * pad - gap) / 2, y0 = H - pad - cardH;
  for (const n of [1, 2]) {
    const x = pad + (n - 1) * (cardW + gap);
    const c = counts[n] || { left: 0, right: 0 };
    ctx.fillStyle = PANEL;
    roundRect(ctx, x, y0, cardW, cardH, r);
    ctx.fill();
    ctx.strokeStyle = FIGHTER_COLOR[n];
    ctx.lineWidth = 2 * s;
    ctx.stroke();
    ctx.fillStyle = FIGHTER_COLOR[n];
    ctx.font = `700 ${20 * s}px system-ui, sans-serif`;
    ctx.fillText(`LUTADOR ${n}`, x + 20 * s, y0 + 24 * s);
    const cols = [["ESQUERDA", c.left, "#f2f6fc"], ["DIREITA", c.right, "#f2f6fc"],
      ["TOTAL", c.left + c.right, FIGHTER_COLOR[n]]];
    const colW = (cardW - 40 * s) / 3;
    cols.forEach(([label, v, color], i) => {
      const cx = x + 20 * s + i * colW;
      ctx.fillStyle = "#97a9c1";
      ctx.font = `700 ${13 * s}px system-ui, sans-serif`;
      ctx.fillText(label, cx, y0 + 52 * s);
      ctx.fillStyle = color;
      ctx.font = `800 ${44 * s}px system-ui, sans-serif`;
      ctx.fillText(String(v).padStart(2, "0"), cx, y0 + 88 * s);
    });
  }
}
