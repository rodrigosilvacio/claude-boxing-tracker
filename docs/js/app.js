// Controlador da página: demo, análise local, abas, laboratório e exportação.
import { DEFAULT_CONFIG, FighterTracker } from "./detector.js?v=202612120230";
import { HAND_PT, evaluate, parseCsv, perSecond, resultFromCsv, toCsv } from "./analytics.js?v=202612120230";
import { CHART_COLOR, eventLanes, groupedBars } from "./charts.js?v=202612120230";
import { drawFighter, drawHud } from "./overlay.js?v=202612120230";
import { initCamera } from "./camera.js?v=202612120230";

const $ = (s) => document.querySelector(s);
const MAX_SECONDS = 180;

const state = {
  mode: null,          // "demo" | "local"
  events: [], counts: {}, duration: 0, fps: 25,
  frames: null,        // por quadro: {poses:{1,2}, counts} (só na análise local)
  debug: [], summary: [], verdicts: [],
  demoTruth: null, videoUrl: null,
};

// ------------------------------------------------------------------ utilidades

function setStatus(msg, kind = "") {
  const el = $("#status");
  el.hidden = !msg;
  el.className = `status ${kind}`;
  el.textContent = msg || "";
}

function download(name, content, type = "text/csv") {
  const url = URL.createObjectURL(content instanceof Blob ? content : new Blob([content], { type }));
  const a = Object.assign(document.createElement("a"), { href: url, download: name });
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 2000);
}

function cell(tr, value, cls) {
  const td = document.createElement("td");
  td.textContent = value;
  if (cls) td.className = cls;
  tr.appendChild(td);
  return td;
}

const pad2 = (n) => String(n).padStart(2, "0");
const fmtConf = (c) => (Number.isFinite(c) ? c.toFixed(2) : "–");

// ------------------------------------------------------------------ render

function render() {
  const { counts, events, duration } = state;
  const tot = (n) => (counts[n]?.left || 0) + (counts[n]?.right || 0);
  $("#results").hidden = false;
  $("#k-total").textContent = tot(1) + tot(2);
  $("#k-1").textContent = tot(1);
  $("#k-2").textContent = tot(2);
  $("#k-dur").textContent = `${duration.toFixed(1)}s`;
  $("#k-src").textContent = state.mode === "demo" ? "Demo sintética" : `Seu vídeo · ${state.fps} quadros/s analisados`;
  for (const n of [1, 2]) {
    $(`#c-${n}`).textContent = pad2(tot(n));
    const s = $(`#c-${n}s`);
    s.replaceChildren("Esquerda ", Object.assign(document.createElement("b"), { textContent: pad2(counts[n]?.left || 0) }),
      "  ·  Direita ", Object.assign(document.createElement("b"), { textContent: pad2(counts[n]?.right || 0) }));
  }
  $("#local-tools").hidden = state.mode !== "local";
  $("#btn-gt-demo").hidden = !state.demoTruth;
  state.verdicts = events.map(() => "Não revisado");
  renderCharts();
  renderTimeline();
  renderReview();
  runLab();
}

function renderCharts() {
  const bins = perSecond(state.events, state.duration);
  groupedBars($("#ch-activity"), {
    groups: bins.map((b) => ({ label: String(b.second), values: { 1: b[1], 2: b[2] } })),
    series: [{ key: 1, label: "Lutador 1", color: CHART_COLOR[1] }, { key: 2, label: "Lutador 2", color: CHART_COLOR[2] }],
    yLabel: "Detecções", xLabel: "Tempo de luta (janelas de 1 s)", tipTitle: (g) => `Segundo ${g.label}`,
  });
  groupedBars($("#ch-hands"), {
    groups: [1, 2].map((n) => ({ label: `Lutador ${n}`, values: { left: state.counts[n]?.left || 0, right: state.counts[n]?.right || 0 } })),
    series: [{ key: "left", label: "Esquerda", color: CHART_COLOR.left }, { key: "right", label: "Direita", color: CHART_COLOR.right }],
    yLabel: "Tentativas estimadas", tipTitle: (g) => g.label,
  });
  eventLanes($("#ch-lanes"), state.events, state.duration, jumpTo);
}

function renderTimeline() {
  const who = Number($("#tl-filter").value);
  const body = $("#tl-table tbody");
  body.replaceChildren();
  for (const e of state.events.filter((ev) => !who || ev.boxer === who)) {
    const tr = document.createElement("tr");
    cell(tr, e.event_id);
    cell(tr, e.time_seconds.toFixed(2), "num");
    cell(tr, `Lutador ${e.boxer}`);
    cell(tr, HAND_PT[e.hand]);
    cell(tr, fmtConf(e.confidence), "num");
    body.appendChild(tr);
  }
  const low = state.events.filter((e) => !(e.confidence >= 0.65)).length;
  $("#tl-low").textContent = `${low} de ${state.events.length} eventos têm confiança do punho abaixo de 0,65. É um alerta para revisão, não prova de erro.`;
}

function renderReview() {
  const body = $("#rv-table tbody");
  body.replaceChildren();
  state.events.forEach((e, i) => {
    const tr = document.createElement("tr");
    cell(tr, e.event_id);
    cell(tr, e.time_seconds.toFixed(2), "num");
    cell(tr, `Lutador ${e.boxer}`);
    cell(tr, HAND_PT[e.hand]);
    const sel = document.createElement("select");
    for (const v of ["Não revisado", "Correto", "Falso positivo"]) sel.add(new Option(v, v, false, state.verdicts[i] === v));
    sel.addEventListener("change", () => { state.verdicts[i] = sel.value; updateReviewCount(); });
    cell(tr, "").appendChild(sel);
    const btn = Object.assign(document.createElement("button"), { className: "btn small", textContent: "Ver no vídeo" });
    btn.addEventListener("click", () => jumpTo(e));
    cell(tr, "").appendChild(btn);
    body.appendChild(tr);
  });
  updateReviewCount();
}

function updateReviewCount() {
  const done = state.verdicts.filter((v) => v !== "Não revisado").length;
  $("#rv-count").textContent = `${done} de ${state.verdicts.length} detecções revisadas. Vereditos não encontram golpes perdidos.`;
}

function runLab() {
  const out = $("#lab-out");
  out.replaceChildren();
  const info = (msg, cls = "info") => out.appendChild(Object.assign(document.createElement("p"), { className: cls, textContent: msg }));
  if (!$("#gt-confirm").checked) return info("As métricas só aparecem depois de confirmar que o clipe inteiro foi rotulado.");
  let report;
  try {
    const labels = parseCsv($("#gt-text").value);
    if (!labels.length) return info("Inclua os tempos dos golpes reais primeiro.", "warn");
    report = evaluate(state.events, labels, Number($("#tol").value));
    if (Math.max(...labels.map((l) => Number(l.time_seconds))) > state.duration + 0.5) {
      info("Há rótulos depois do fim do vídeo. Confira os tempos.", "warn");
    }
  } catch (err) {
    return info(`Corrija o gabarito: ${err.message}`, "warn");
  }
  const grid = Object.assign(document.createElement("div"), { className: "metrics" });
  for (const [label, v, help] of [["Precisão", report.precision, "Detecções corretas / todas as detecções"],
    ["Recall", report.recall, "Golpes encontrados / todos os rotulados"], ["F1", report.f1, "Média harmônica"]]) {
    const m = Object.assign(document.createElement("div"), { className: "metric", title: help });
    m.append(Object.assign(document.createElement("div"), { className: "muted", textContent: label }),
      Object.assign(document.createElement("div"), { className: "v", textContent: `${(v * 100).toFixed(1)}%` }));
    grid.appendChild(m);
  }
  out.appendChild(grid);
  info(`Pareados: ${report.tp} · Detecções extras: ${report.fp} · Golpes perdidos: ${report.fn}`, "muted");
  const det = document.createElement("details");
  det.appendChild(Object.assign(document.createElement("summary"), { textContent: "Ver golpes perdidos e detecções sem par" }));
  const list = (title, rows) => {
    det.appendChild(Object.assign(document.createElement("h4"), { textContent: `${title} (${rows.length})` }));
    const ul = document.createElement("ul");
    rows.forEach((r) => ul.appendChild(Object.assign(document.createElement("li"),
      { textContent: `${r.time_seconds.toFixed(2)}s · Lutador ${r.boxer} · ${HAND_PT[r.hand]}` })));
    det.appendChild(ul);
  };
  list("Golpes perdidos pelo modelo", report.missed);
  list("Detecções sem golpe correspondente", report.falsePositives);
  out.appendChild(det);
}

// ------------------------------------------------------------------ player + overlay

const player = $("#player");
const overlay = $("#overlay");

function frameAt(t) {
  if (!state.frames?.length) return null;
  const i = Math.min(state.frames.length - 1, Math.max(0, Math.floor(t * state.fps + 1e-6)));
  return state.frames[i];
}

function flashAt(t) {
  let last = null;
  for (const e of state.events) {
    if (e.time_seconds > t + 1e-6) break;
    last = e;
  }
  return last && t - last.time_seconds <= 0.55 ? last : null;
}

function paintOverlay(ctx, t) {
  const f = frameAt(t);
  if (!f) return;
  for (const n of [1, 2]) if (f.poses[n]) drawFighter(ctx, f.poses[n], n);
  drawHud(ctx, f.counts, t, flashAt(t));
}

function redraw() {
  const ctx = overlay.getContext("2d");
  ctx.clearRect(0, 0, overlay.width, overlay.height);
  if (state.mode === "local" && $("#opt-overlay").checked) paintOverlay(ctx, player.currentTime);
}

function loop() {
  redraw();
  if (!player.paused && !player.ended) {
    if (player.requestVideoFrameCallback) player.requestVideoFrameCallback(loop);
    else requestAnimationFrame(loop);
  }
}

player.addEventListener("loadedmetadata", () => {
  overlay.width = player.videoWidth;
  overlay.height = player.videoHeight;
  overlay.style.height = "100%";
  redraw();
});
player.addEventListener("play", loop);
player.addEventListener("seeked", redraw);
$("#opt-overlay").addEventListener("change", redraw);

// Controles próprios abaixo do vídeo (os nativos ficariam por cima do placar).
const seekBar = $("#seek");
let dragging = false;
function syncControls() {
  const d = player.duration || 0;
  if (!dragging) seekBar.value = d ? Math.round((player.currentTime / d) * 1000) : 0;
  $("#clock").textContent = `${player.currentTime.toFixed(1)} / ${d.toFixed(1)} s`;
  $("#btn-play").textContent = player.paused ? "▶" : "❚❚";
  $("#btn-play").setAttribute("aria-label", player.paused ? "Reproduzir" : "Pausar");
}
const togglePlay = () => (player.paused ? player.play().catch(() => {}) : player.pause());
for (const ev of ["timeupdate", "play", "pause", "loadedmetadata", "seeked", "ended"]) player.addEventListener(ev, syncControls);
$("#btn-play").addEventListener("click", togglePlay);
player.addEventListener("click", togglePlay);
seekBar.addEventListener("input", () => {
  dragging = true;
  if (player.duration) player.currentTime = (seekBar.value / 1000) * player.duration;
});
seekBar.addEventListener("change", () => { dragging = false; });
$("#rate").addEventListener("change", (e) => { player.playbackRate = Number(e.target.value); });

function jumpTo(e) {
  document.querySelector('[data-tab="overview"]').click();
  player.currentTime = Math.max(0, e.time_seconds - 1.5);
  player.scrollIntoView({ behavior: "smooth", block: "center" });
  player.play().catch(() => {});
}

// ------------------------------------------------------------------ demo

async function openDemo() {
  setStatus("Carregando demo...");
  try {
    const get = async (f) => {
      const r = await fetch(`demo/${f}`);
      if (!r.ok) throw new Error(`demo/${f}: HTTP ${r.status}`);
      return r.text();
    };
    const [events, debug, summary, truth] = await Promise.all(
      ["events.csv", "debug.csv", "summary.csv", "ground_truth.csv"].map(get));
    const res = resultFromCsv({ events, debug, summary }, 14.0);
    Object.assign(state, {
      mode: "demo", events: res.events, counts: res.counts, duration: res.duration, fps: 25, frames: null,
      demoTruth: truth, debug: parseCsv(debug), summary: parseCsv(summary),
    });
    setVideo("demo/annotated_web.mp4");
    render();
    setStatus("");
  } catch (err) {
    setStatus(`Não foi possível carregar a demo: ${err.message}`, "error");
  }
}

function setVideo(url) {
  if (state.videoUrl?.startsWith("blob:") && state.videoUrl !== url) URL.revokeObjectURL(state.videoUrl);
  state.videoUrl = url;
  player.src = url;
}

// ------------------------------------------------------------------ análise local

let file = null;
let abort = null;

$("#file").addEventListener("change", (ev) => {
  file = ev.target.files[0] || null;
  $("#file-name").textContent = file ? `${file.name} · ${(file.size / 1048576).toFixed(1)} MB` : "Escolher vídeo";
  $("#btn-analyze").disabled = !file;
});
$("#opt-ext").addEventListener("input", (e) => { $("#opt-ext-val").textContent = Number(e.target.value).toFixed(2); });

async function analyze() {
  if (!file) return;
  const fps = Number($("#opt-fps").value);
  const config = { ...DEFAULT_CONFIG, minExtension: Number($("#opt-ext").value) };
  const url = URL.createObjectURL(file);
  const video = document.createElement("video");
  video.muted = true;
  video.playsInline = true;
  video.preload = "auto";
  video.src = url;
  const bar = $("#progress");
  const setProgress = (p, label) => {
    bar.firstElementChild.style.width = `${Math.round(p * 100)}%`;
    bar.lastElementChild.textContent = label ?? `${Math.round(p * 100)}%`;
  };
  $("#btn-analyze").disabled = true;
  $("#btn-cancel").hidden = false;
  bar.hidden = false;
  abort = new AbortController();
  try {
    await new Promise((res, rej) => {
      video.onloadeddata = res;
      video.onerror = () => rej(new Error("Formato de vídeo não suportado por este navegador. Tente MP4 (H.264)."));
    });
    if (!Number.isFinite(video.duration) || video.duration <= 0) throw new Error("Não foi possível ler a duração do vídeo.");
    if (video.duration > MAX_SECONDS) throw new Error(`O vídeo tem ${video.duration.toFixed(0)} s. O limite é ${MAX_SECONDS} s.`);

    setProgress(0, "Carregando modelo de pose (primeira vez pode levar alguns segundos)...");
    const { createPoseDetector, analyzeVideo } = await import("./pose.js?v=202612120230");
    const landmarker = await createPoseDetector($("#opt-model").value);

    const tracker = new FighterTracker(config);
    const frames = [], events = [], debug = [];
    const started = performance.now();
    await analyzeVideo(video, landmarker, {
      fps, signal: abort.signal,
      onProgress: (p) => {
        const el = (performance.now() - started) / 1000;
        const eta = p > 0.02 ? Math.max(0, el / p - el) : null;
        setProgress(p, `${Math.round(p * 100)}%${eta !== null ? ` · ~${Math.ceil(eta)} s restantes` : ""}`);
      },
      onFrame: (i, t, poses) => {
        const assigned = tracker.assign(poses);
        const time = Math.round(t * 1000) / 1000;
        for (const n of [1, 2]) {
          const p = assigned[n];
          if (!p) continue;
          const { punches, diagnostics } = tracker.fighters[n].counter.update(p.xy, p.conf, p.bbox, fps);
          punches.forEach((hand) => events.push({ time_seconds: time, boxer: n, hand, tracker_id: n,
            confidence: diagnostics[hand].confidence }));
          for (const hand of ["left", "right"]) {
            const d = diagnostics[hand];
            const r4 = (v) => (v === null ? "" : Math.round(v * 1e4) / 1e4);
            debug.push({ time_seconds: time, boxer: n, hand, forward: r4(d.forward), travel: r4(d.travel),
              speed: r4(d.speed), angle: r4(d.angle), confidence: r4(d.confidence), counted: d.counted });
          }
        }
        frames.push({ poses: assigned, counts: tracker.counts() });
      },
    });
    landmarker.close();
    if (!tracker.ready) setStatus("Não encontrei dois lutadores no vídeo. Tente um clipe com os dois bem visíveis.", "error");
    else setStatus("");

    events.forEach((e, i) => { e.event_id = `G${String(i + 1).padStart(3, "0")}`; });
    const counts = tracker.counts();
    Object.assign(state, {
      mode: "local", events, counts, duration: video.duration, fps, frames, debug, demoTruth: null,
      summary: [1, 2].map((n) => ({ boxer: n, tracker_id: n, left: counts[n].left, right: counts[n].right,
        total: counts[n].left + counts[n].right })),
    });
    $("#gt-text").value = "";
    $("#gt-confirm").checked = false;
    setVideo(url);
    render();
    $("#results").scrollIntoView({ behavior: "smooth" });
  } catch (err) {
    URL.revokeObjectURL(url);
    setStatus(err.name === "AbortError" ? "Análise cancelada." : `Erro na análise: ${err.message}`, err.name === "AbortError" ? "" : "error");
    console.error(err);
  } finally {
    video.removeAttribute("src");
    bar.hidden = true;
    $("#btn-cancel").hidden = true;
    $("#btn-analyze").disabled = !file;
    abort = null;
  }
}

// ------------------------------------------------------------------ gravação do replay

async function recordReplay() {
  const btn = $("#btn-record");
  if (!window.MediaRecorder || !HTMLCanvasElement.prototype.captureStream) {
    return setStatus("Seu navegador não suporta gravação de vídeo. Use Chrome, Edge ou Firefox.", "error");
  }
  const canvas = Object.assign(document.createElement("canvas"), { width: player.videoWidth, height: player.videoHeight });
  const ctx = canvas.getContext("2d");
  const mime = ["video/webm;codecs=vp9", "video/webm;codecs=vp8", "video/webm"].find((m) => MediaRecorder.isTypeSupported(m));
  const rec = new MediaRecorder(canvas.captureStream(30), { mimeType: mime, videoBitsPerSecond: 6e6 });
  const chunks = [];
  rec.ondataavailable = (e) => e.data.size && chunks.push(e.data);
  const finished = new Promise((r) => { rec.onstop = r; });
  btn.disabled = true;
  btn.textContent = "Gravando... (aguarde o fim do vídeo)";
  player.pause();
  player.currentTime = 0;
  await new Promise((r) => player.addEventListener("seeked", r, { once: true }));
  rec.start(250);
  const paint = () => {
    ctx.drawImage(player, 0, 0, canvas.width, canvas.height);
    paintOverlay(ctx, player.currentTime);
    if (!player.ended && !player.paused) requestAnimationFrame(paint);
  };
  player.addEventListener("ended", () => rec.stop(), { once: true });
  await player.play();
  paint();
  await finished;
  btn.disabled = false;
  btn.textContent = "Gravar replay anotado (WebM)";
  download("boxing_tracker_replay.webm", new Blob(chunks, { type: "video/webm" }));
}

// ------------------------------------------------------------------ eventos da interface

$("#btn-demo").addEventListener("click", openDemo);
$("#btn-analyze").addEventListener("click", analyze);
$("#btn-cancel").addEventListener("click", () => abort?.abort());
$("#btn-record").addEventListener("click", recordReplay);
$("#tl-filter").addEventListener("change", renderTimeline);

document.querySelectorAll(".tabs button").forEach((b) => b.addEventListener("click", () => {
  document.querySelectorAll(".tabs button").forEach((x) => x.setAttribute("aria-selected", String(x === b)));
  document.querySelectorAll(".tab").forEach((t) => { t.hidden = t.id !== `tab-${b.dataset.tab}`; });
  if (b.dataset.tab !== "lab") renderCharts(); // largura correta depois de ficar visível
}));

$("#btn-rv-export").addEventListener("click", () => download("revisao.csv", toCsv(
  state.events.map((e, i) => ({ ...e, veredito: state.verdicts[i] })),
  ["event_id", "time_seconds", "boxer", "hand", "confidence", "veredito"])));
$("#btn-gt-template").addEventListener("click", () => download("gabarito.csv", "time_seconds,boxer,hand\n"));
$("#btn-gt-demo").addEventListener("click", () => { $("#gt-text").value = state.demoTruth; runLab(); });
$("#gt-file").addEventListener("change", async (e) => {
  const f = e.target.files[0];
  if (f) { $("#gt-text").value = await f.text(); runLab(); }
});
$("#gt-text").addEventListener("input", runLab);
$("#gt-confirm").addEventListener("change", runLab);
$("#tol").addEventListener("input", (e) => { $("#tol-val").textContent = Number(e.target.value).toFixed(2); runLab(); });

document.querySelectorAll("[data-dl]").forEach((b) => b.addEventListener("click", () => {
  const kind = b.dataset.dl;
  const cols = {
    events: ["time_seconds", "boxer", "tracker_id", "hand"],
    debug: ["time_seconds", "boxer", "hand", "forward", "travel", "speed", "angle", "confidence", "counted"],
    summary: ["boxer", "tracker_id", "left", "right", "total"],
  }[kind];
  const rows = kind === "events" ? state.events.map((e) => ({ tracker_id: e.boxer, ...e })) : state[kind];
  download(`${kind}.csv`, toCsv(rows, cols));
}));

let resizeTimer;
window.addEventListener("resize", () => {
  clearTimeout(resizeTimer);
  resizeTimer = setTimeout(() => state.mode && renderCharts(), 150);
});

initCamera();
$("#build").textContent = `versão ${document.querySelector('meta[name="build"]').content}`;
window.__boxingTrackerReady = true;

const params = new URLSearchParams(location.search);
if (params.has("demo")) openDemo();
if (params.has("camera")) $("#btn-camera").click();
