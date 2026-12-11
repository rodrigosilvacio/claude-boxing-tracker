// Modo câmera: treino de sombra com contagem de socos ao vivo.
// Tudo roda localmente: as imagens da câmera não são gravadas nem enviadas.
import { FRONT_CONFIG, SIDE_CONFIG, SKELETON_EDGES, ShadowBoxCounter, calibrateHand } from "./detector.js?v=202612120230";
import { toCsv } from "./analytics.js?v=202612120230";
import { CHART_COLOR, groupedBars } from "./charts.js?v=202612120230";

const $ = (s) => document.querySelector(s);
const HAND_COLOR = { left: "#26A69A", right: "#A77BFF" };
const BIN_SECONDS = 10;

const cam = {
  stream: null, landmarker: null, counter: null, running: false,
  startTs: 0, lastTs: 0, fps: 30, events: [], chartTimer: null, audio: null,
  hintSince: 0,
  calib: null,        // calibração em andamento: {phase, until, samples}
  signal: [],         // últimos segundos do sinal, para o gráfico ao vivo
  diag: [],           // diagnóstico quadro a quadro (exportável)
};

const SIGNAL_SECONDS = 6;
const MAX_DIAG_ROWS = 60000;
// v2: o sinal de frente passou a usar o meio dos ombros; calibrações antigas não valem mais.
const CAL_KEY = (mode) => `boxing-tracker-calibracao-v2-${mode}`;

function loadCalibration(mode) {
  try {
    return JSON.parse(localStorage.getItem(CAL_KEY(mode)) || "null");
  } catch {
    return null;
  }
}

/** Configuração efetiva de uma mão: calibração (se houver) ou padrão do modo, vezes o ajuste fino. */
function handConfig(mode, side) {
  const base = loadCalibration(mode)?.[side] || (mode === "front" ? FRONT_CONFIG : SIDE_CONFIG);
  const k = Number($("#cam-sens").value);
  return { ...base, minExtension: base.minExtension * k, rearmExtension: base.rearmExtension * k };
}

function newCounter() {
  const mode = $("#cam-mode").value;
  cam.counter = new ShadowBoxCounter({ mode, handConfigs: { left: handConfig(mode, "left"), right: handConfig(mode, "right") } });
  renderCalibrationInfo();
}

function applyHandConfigs() {
  if (!cam.counter) return;
  for (const side of ["left", "right"]) cam.counter.setHandConfig(side, handConfig(cam.counter.mode, side));
}

function renderCalibrationInfo() {
  const mode = $("#cam-mode").value, cal = loadCalibration(mode);
  $("#cam-cal-info").textContent = cal
    ? `✓ Calibrado para você (${mode === "front" ? "de frente" : "de lado"}) em ${new Date(cal.at).toLocaleDateString("pt-BR")}.`
    : "Sem calibração: usando o padrão. Para mais precisão, clique em Calibrar.";
}

function setHint(text) {
  const el = $("#cam-hint");
  el.textContent = text || "";
  el.hidden = !text;
}

function beep(hand) {
  if (!$("#cam-sound").checked) return;
  cam.audio ??= new AudioContext();
  const ctx = cam.audio, osc = ctx.createOscillator(), gain = ctx.createGain();
  osc.frequency.value = hand === "left" ? 520 : 780;
  gain.gain.setValueAtTime(0.15, ctx.currentTime);
  gain.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + 0.12);
  osc.connect(gain).connect(ctx.destination);
  osc.start();
  osc.stop(ctx.currentTime + 0.13);
}

function elapsed() {
  return cam.startTs ? (performance.now() - cam.startTs) / 1000 : 0;
}

function renderStats() {
  const { left, right } = cam.counter?.counts ?? { left: 0, right: 0 };
  $("#cam-left").textContent = left;
  $("#cam-right").textContent = right;
  $("#cam-total").textContent = left + right;
  const t = elapsed();
  $("#cam-time").textContent = `${String(Math.floor(t / 60)).padStart(2, "0")}:${String(Math.floor(t % 60)).padStart(2, "0")}`;
  // Ritmo do último minuto (ou da sessão, se for mais curta).
  const window = Math.min(60, t);
  const recent = cam.events.filter((e) => e.time_seconds >= t - 60).length;
  $("#cam-ppm").textContent = window >= 5 ? Math.round((recent / window) * 60) : "–";
}

function renderChart() {
  const t = Math.max(elapsed(), BIN_SECONDS);
  const n = Math.ceil(t / BIN_SECONDS);
  const bins = Array.from({ length: n }, (_, i) => ({ label: `${i * BIN_SECONDS}s`, values: { left: 0, right: 0 } }));
  for (const e of cam.events) bins[Math.min(n - 1, Math.floor(e.time_seconds / BIN_SECONDS))].values[e.hand] += 1;
  groupedBars($("#cam-chart"), {
    groups: bins.slice(-18),
    series: [{ key: "left", label: "Esquerda", color: CHART_COLOR.left }, { key: "right", label: "Direita", color: CHART_COLOR.right }],
    yLabel: "Socos", xLabel: `Janelas de ${BIN_SECONDS} s`, tipTitle: (g) => `A partir de ${g.label}`, height: 220,
  });
  renderStats();
}

function flash(hand) {
  const el = $(`#cam-${hand}-card`);
  el.classList.remove("hit");
  void el.offsetWidth; // reinicia a animação
  el.classList.add("hit");
  const last = $("#cam-last");
  last.textContent = hand === "left" ? "ESQUERDA!" : "DIREITA!";
  last.style.color = HAND_COLOR[hand];
  last.classList.remove("pop");
  void last.offsetWidth;
  last.classList.add("pop");
}

const COCO = [0, 2, 5, 7, 8, 11, 12, 13, 14, 15, 16, 23, 24, 25, 26, 27, 28];

function drawSkeleton(landmarks, hot) {
  const canvas = $("#cam-overlay"), ctx = canvas.getContext("2d");
  const W = canvas.width, H = canvas.height;
  ctx.clearRect(0, 0, W, H);
  if (!landmarks) return;
  const pts = COCO.map((i) => [landmarks[i].x * W, landmarks[i].y * H, landmarks[i].visibility ?? 1]);
  ctx.lineWidth = Math.max(3, W / 300);
  ctx.strokeStyle = "rgba(61,155,255,0.9)";
  for (const [a, b] of SKELETON_EDGES) {
    if (pts[a][2] < 0.4 || pts[b][2] < 0.4) continue;
    ctx.beginPath();
    ctx.moveTo(pts[a][0], pts[a][1]);
    ctx.lineTo(pts[b][0], pts[b][1]);
    ctx.stroke();
  }
  // Punhos: COCO 9 = esquerdo, 10 = direito. Acendem ao contar um soco.
  for (const [k, hand] of [[9, "left"], [10, "right"]]) {
    if (pts[k][2] < 0.4) continue;
    const on = hot[hand] > performance.now();
    ctx.beginPath();
    ctx.arc(pts[k][0], pts[k][1], (on ? 22 : 10) * (W / 1280), 0, Math.PI * 2);
    ctx.fillStyle = on ? HAND_COLOR[hand] : "#fff";
    ctx.fill();
  }
}

function postureHint(lm) {
  if (!lm) return "Não estou te vendo. Fique de frente para a câmera, com tronco e braços no quadro.";
  const v = (i) => (lm[i].visibility ?? 1) >= 0.5;
  if (!v(11) || !v(12)) return "Mostre os dois ombros para a câmera.";
  // Pessoa "direita" aparece à direita da tela, porque a imagem é espelhada.
  if (!v(15) && !v(16)) return "Não vejo as duas mãos. Afaste-se um pouco da câmera.";
  if (!v(16)) return "Não vejo bem sua mão DIREITA. Fique mais de frente (sem esconder o braço de trás) e afaste-se um pouco.";
  if (!v(15)) return "Não vejo bem sua mão ESQUERDA. Fique mais de frente e afaste-se um pouco.";
  const ys = [0, 11, 12, 15, 16].map((i) => lm[i].y);
  if (Math.min(...ys) < 0.02) return "Você está cortado no topo da imagem. Afaste-se ou abaixe a câmera.";
  return "";
}

const hot = { left: 0, right: 0 };

function registerPunch(hand, confidence, now) {
  cam.events.push({ time_seconds: Math.round(elapsed() * 100) / 100, hand,
    confidence: confidence === null ? "" : Math.round(confidence * 100) / 100 });
  hot[hand] = now + 250;
  flash(hand);
  beep(hand);
}

function onFrame() {
  if (!cam.running) return;
  const video = $("#cam-video");
  const now = performance.now();
  if (video.readyState >= 2 && now > cam.lastTs) {
    if (cam.lastTs) cam.fps = Math.min(60, Math.max(8, 0.9 * cam.fps + 0.1 * (1000 / (now - cam.lastTs))));
    cam.lastTs = now;
    const result = cam.landmarker.detectForVideo(video, now);
    const lm = result.landmarks?.[0];
    const world = result.worldLandmarks?.[0];
    const t = Math.round(elapsed() * 1000) / 1000;
    if (lm && world) {
      const vis = lm.map((p) => p.visibility ?? 1);
      if (cam.calib) sampleCalibration(world, vis, now);
      const { punches, diagnostics } = cam.counter.update(world, vis, cam.fps);
      recordSignal(t, diagnostics, punches);
      if (cam.calib) punches.length = 0; // durante a calibração nada é contado
      for (const hand of punches) registerPunch(hand, diagnostics[hand].confidence, now);
    } else {
      for (const hand of cam.counter.missing(cam.fps)) if (!cam.calib) registerPunch(hand, null, now);
      if (cam.calib) sampleCalibration(null, null, now);
      recordSignal(t, null, []);
    }
    // Evita piscar dicas: só mostra se o problema persistir por ~0,7 s.
    const hint = postureHint(lm);
    if (!hint) { cam.hintSince = 0; setHint(""); } else if (!cam.hintSince) cam.hintSince = now;
    else if (now - cam.hintSince > 700) setHint(hint);
    drawSkeleton(lm, hot);
    drawSignal();
    renderStats();
  }
  if (video.requestVideoFrameCallback) video.requestVideoFrameCallback(onFrame);
  else requestAnimationFrame(onFrame);
}

async function start() {
  const btn = $("#cam-start");
  btn.disabled = true;
  setHint("");
  $("#cam-status").textContent = "Pedindo acesso à câmera...";
  try {
    if (!navigator.mediaDevices?.getUserMedia) throw new Error("Este navegador não permite acesso à câmera (use Chrome, Edge, Safari ou Firefox atualizados, via https).");
    cam.stream = await navigator.mediaDevices.getUserMedia({
      video: { facingMode: "user", width: { ideal: 1280 }, height: { ideal: 720 } }, audio: false,
    });
    const video = $("#cam-video");
    video.srcObject = cam.stream;
    await video.play();
    $("#cam-overlay").width = video.videoWidth;
    $("#cam-overlay").height = video.videoHeight;
    $("#cam-status").textContent = "Carregando modelo de pose...";
    if (!cam.landmarker || cam.model !== $("#cam-model").value) {
      cam.landmarker?.close();
      const { createCameraLandmarker } = await import("./pose.js?v=202612120230");
      cam.model = $("#cam-model").value;
      cam.landmarker = await createCameraLandmarker(cam.model);
    }
    if (!cam.counter) newCounter();
    if (!cam.startTs) cam.startTs = performance.now();
    cam.running = true;
    cam.lastTs = 0;
    $("#cam-status").textContent = "Câmera ativa. Fique em guarda e solte os socos!";
    btn.hidden = true;
    $("#cam-stop").hidden = false;
    cam.chartTimer = setInterval(renderChart, 1000);
    onFrame();
  } catch (err) {
    stop();
    const msg = {
      NotAllowedError: "Acesso à câmera negado. Clique no ícone de câmera na barra de endereço e permita o acesso. Antivírus corporativo também pode bloquear.",
      NotFoundError: "Nenhuma câmera encontrada neste dispositivo.",
      NotReadableError: "A câmera está em uso por outro aplicativo (Zoom, Teams, Meet...). Feche-o e tente de novo.",
    }[err.name] || `Não foi possível iniciar: ${err.message}`;
    $("#cam-status").textContent = msg;
  } finally {
    btn.disabled = false;
  }
}

function stop() {
  cam.running = false;
  if (cam.calib) {
    cam.calib = null;
    $("#cam-calib").hidden = true;
  }
  $("#cam-calibrate").disabled = false;
  clearInterval(cam.chartTimer);
  cam.stream?.getTracks().forEach((t) => t.stop());
  cam.stream = null;
  $("#cam-video").srcObject = null;
  drawSkeleton(null, hot);
  $("#cam-start").hidden = false;
  $("#cam-start").textContent = cam.events.length ? "Continuar" : "Ligar câmera";
  $("#cam-stop").hidden = true;
  $("#cam-status").textContent = cam.events.length ? "Câmera desligada. Sessão pausada." : "Câmera desligada.";
  setHint("");
  if (cam.counter) renderChart();
}

function reset() {
  cam.events = [];
  cam.signal = [];
  cam.startTs = cam.running ? performance.now() : 0;
  newCounter();
  $("#cam-last").textContent = "";
  renderChart();
}

// ------------------------------------------------------------------ sinal ao vivo e diagnóstico

function recordSignal(t, diagnostics, punches) {
  const row = { t };
  for (const side of ["left", "right"]) {
    const arm = cam.counter.arms[side];
    row[side] = diagnostics ? arm.extension : null;
    row[`${side}Thr`] = arm.config.minExtension;
    row[`${side}Hit`] = punches.includes(side);
    if (cam.diag.length < MAX_DIAG_ROWS) {
      const d = diagnostics?.[side];
      const r4 = (v) => (Number.isFinite(v) ? Math.round(v * 1e4) / 1e4 : "");
      cam.diag.push({ time_seconds: t, hand: side, phase: cam.calib?.phase || "treino",
        forward: r4(d?.forward), extension: r4(d ? arm.extension : NaN), threshold: r4(arm.config.minExtension),
        velocity: r4(d ? arm.velocity : NaN), angle: r4(d?.angle), reach: r4(d?.reach),
        visibility: r4(d?.confidence), counted: punches.includes(side) ? 1 : 0, fps: r4(cam.fps) });
    }
  }
  cam.signal.push(row);
  while (cam.signal.length && t - cam.signal[0].t > SIGNAL_SECONDS) cam.signal.shift();
}

function drawSignal() {
  const canvas = $("#cam-signal");
  const ctx = canvas.getContext("2d");
  const W = (canvas.width = canvas.clientWidth * devicePixelRatio || 900);
  const H = (canvas.height = 150 * devicePixelRatio);
  ctx.clearRect(0, 0, W, H);
  const rows = cam.signal;
  if (rows.length < 2) return;
  const t1 = rows[rows.length - 1].t, t0 = t1 - SIGNAL_SECONDS;
  const max = Math.max(0.3, ...rows.flatMap((r) => [r.left ?? 0, r.right ?? 0, r.leftThr * 1.6, r.rightThr * 1.6]));
  const x = (t) => ((t - t0) / SIGNAL_SECONDS) * W;
  const y = (v) => H - 6 * devicePixelRatio - (v / max) * (H - 12 * devicePixelRatio);
  ctx.lineWidth = 2 * devicePixelRatio;
  for (const side of ["left", "right"]) {
    const color = HAND_COLOR[side];
    ctx.strokeStyle = color;
    ctx.setLineDash([6 * devicePixelRatio, 5 * devicePixelRatio]);
    ctx.globalAlpha = 0.7;
    ctx.beginPath();
    ctx.moveTo(0, y(rows[rows.length - 1][`${side}Thr`]));
    ctx.lineTo(W, y(rows[rows.length - 1][`${side}Thr`]));
    ctx.stroke();
    ctx.setLineDash([]);
    ctx.globalAlpha = 1;
    ctx.beginPath();
    let pen = false;
    for (const r of rows) {
      if (r[side] === null) { pen = false; continue; }
      if (pen) ctx.lineTo(x(r.t), y(r[side])); else ctx.moveTo(x(r.t), y(r[side]));
      pen = true;
    }
    ctx.stroke();
    ctx.fillStyle = color;
    for (const r of rows) if (r[`${side}Hit`]) {
      ctx.beginPath();
      ctx.arc(x(r.t), y(r[side]), 6 * devicePixelRatio, 0, Math.PI * 2);
      ctx.fill();
    }
  }
}

// ------------------------------------------------------------------ calibração

const CAL_PHASES = [
  { phase: "prep", seconds: 3, text: "Prepare-se: fique na posição de treino" },
  { phase: "guard", seconds: 3, text: "Fique em GUARDA, parado" },
  { phase: "left", seconds: 7, text: "Soque com a mão ESQUERDA, 5 vezes" },
  { phase: "right", seconds: 7, text: "Soque com a mão DIREITA, 5 vezes" },
];

function startCalibration() {
  if (!cam.running) {
    $("#cam-status").textContent = "Ligue a câmera antes de calibrar.";
    return;
  }
  cam.calib = { index: -1, samples: { guard: { left: [], right: [] }, left: [], right: [], cross: { left: [], right: [] } } };
  nextPhase(performance.now());
  $("#cam-calibrate").disabled = true;
}

function nextPhase(now) {
  const c = cam.calib;
  c.index += 1;
  if (c.index >= CAL_PHASES.length) return finishCalibration();
  const ph = CAL_PHASES[c.index];
  c.phase = ph.phase;
  c.until = now + ph.seconds * 1000;
  beep(c.index % 2 ? "right" : "left");
}

function sampleCalibration(world, vis, now) {
  const c = cam.calib;
  const ph = CAL_PHASES[c.index];
  const forward = (side) => (world ? cam.counter.features(world, vis, side)?.forward ?? null : null);
  if (c.phase === "guard") for (const side of ["left", "right"]) c.samples.guard[side].push(forward(side));
  if (c.phase === "left" || c.phase === "right") {
    const other = c.phase === "left" ? "right" : "left";
    c.samples[c.phase].push(forward(c.phase));
    c.samples.cross[other].push(forward(other)); // a outra mão, que deveria ficar parada
  }
  const remaining = Math.ceil((c.until - now) / 1000);
  const box = $("#cam-calib");
  box.hidden = false;
  box.replaceChildren(Object.assign(document.createElement("div"), { textContent: ph.text }),
    Object.assign(document.createElement("b"), { textContent: String(Math.max(0, remaining)) }));
  if (now >= c.until) nextPhase(now);
}

function finishCalibration() {
  const { samples } = cam.calib;
  cam.calib = null;
  $("#cam-calib").hidden = true;
  $("#cam-calibrate").disabled = false;
  const mode = cam.counter.mode;
  const base = mode === "front" ? FRONT_CONFIG : SIDE_CONFIG;
  const res = {};
  for (const side of ["left", "right"]) res[side] = calibrateHand(samples.guard[side], samples[side], cam.fps, base, samples.cross[side]);
  const failed = ["left", "right"].filter((s) => !res[s].ok);
  if (failed.length) {
    const name = { left: "esquerda", right: "direita" };
    $("#cam-status").textContent = `Calibração não concluída (${failed.map((s) => name[s]).join(" e ")}): ${res[failed[0]].reason} Tente de novo.`;
    return;
  }
  localStorage.setItem(CAL_KEY(mode), JSON.stringify({ at: Date.now(), left: res.left.config, right: res.right.config }));
  $("#cam-sens").value = "1";
  $("#cam-sens-val").textContent = "1.0×";
  cam.events = [];
  cam.startTs = performance.now();
  newCounter();
  renderChart();
  $("#cam-status").textContent = `Calibrado! Reconheci ${res.left.punches} socos de esquerda e ${res.right.punches} de direita. Contagem zerada: pode treinar.`;
}

function clearCalibration() {
  localStorage.removeItem(CAL_KEY($("#cam-mode").value));
  applyHandConfigs();
  renderCalibrationInfo();
}

export function initCamera() {
  renderCalibrationInfo();
  $("#cam-calibrate").addEventListener("click", startCalibration);
  $("#cam-cal-clear").addEventListener("click", clearCalibration);
  $("#cam-diag").addEventListener("click", () => {
    const cols = ["time_seconds", "hand", "phase", "forward", "extension", "threshold", "velocity", "angle", "reach", "visibility", "counted", "fps"];
    const blob = new Blob([toCsv(cam.diag, cols)], { type: "text/csv" });
    const a = Object.assign(document.createElement("a"), { href: URL.createObjectURL(blob), download: "diagnostico_camera.csv" });
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 2000);
  });
  $("#cam-start").addEventListener("click", start);
  $("#cam-stop").addEventListener("click", stop);
  $("#cam-reset").addEventListener("click", reset);
  $("#cam-mode").addEventListener("change", () => {
    if (cam.counter) newCounter(); // cada posição tem sua calibração e sua referência de guarda
    else renderCalibrationInfo();
  });
  $("#cam-sens").addEventListener("input", (e) => {
    $("#cam-sens-val").textContent = `${Number(e.target.value).toFixed(1)}×`;
    applyHandConfigs();
  });
  $("#cam-export").addEventListener("click", () => {
    const blob = new Blob([toCsv(cam.events, ["time_seconds", "hand", "confidence"])], { type: "text/csv" });
    const a = Object.assign(document.createElement("a"), { href: URL.createObjectURL(blob), download: "treino_socos.csv" });
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 2000);
  });
  $("#btn-camera").addEventListener("click", () => {
    $("#camera").hidden = false;
    $("#camera").scrollIntoView({ behavior: "smooth" });
    renderChart();
  });
  window.addEventListener("pagehide", stop);
  document.addEventListener("visibilitychange", () => { if (document.hidden && cam.running) stop(); });
}

// Exposto para testes automatizados.
export const _camState = cam;
export const _testHooks = { finishCalibration };
