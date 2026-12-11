// Modo câmera: treino de sombra com contagem de socos ao vivo.
// Tudo roda localmente: as imagens da câmera não são gravadas nem enviadas.
import { DEFAULT_CONFIG, SKELETON_EDGES, ShadowBoxCounter } from "./detector.js?v=202612112345";
import { toCsv } from "./analytics.js?v=202612112345";
import { CHART_COLOR, groupedBars } from "./charts.js?v=202612112345";

const $ = (s) => document.querySelector(s);
const HAND_COLOR = { left: "#26A69A", right: "#A77BFF" };
const BIN_SECONDS = 10;

const cam = {
  stream: null, landmarker: null, counter: null, running: false,
  startTs: 0, lastTs: 0, fps: 30, events: [], chartTimer: null, audio: null,
  hintSince: 0,
};

function config() {
  return { ...DEFAULT_CONFIG, minExtension: Number($("#cam-sens").value) };
}

function newCounter() {
  cam.counter = new ShadowBoxCounter({ mode: $("#cam-mode").value, config: config() });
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
  if (!v(15) || !v(16)) return "Não vejo as duas mãos. Afaste-se um pouco da câmera.";
  const ys = [0, 11, 12, 15, 16].map((i) => lm[i].y);
  if (Math.min(...ys) < 0.02) return "Você está cortado no topo da imagem. Afaste-se ou abaixe a câmera.";
  return "";
}

const hot = { left: 0, right: 0 };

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
    if (lm && world) {
      const vis = lm.map((p) => p.visibility ?? 1);
      const { punches, diagnostics } = cam.counter.update(world, vis, cam.fps);
      for (const hand of punches) {
        cam.events.push({ time_seconds: Math.round(elapsed() * 100) / 100, hand,
          confidence: Math.round(diagnostics[hand].confidence * 100) / 100 });
        hot[hand] = now + 250;
        flash(hand);
        beep(hand);
      }
    } else {
      cam.counter.missing(cam.fps);
    }
    // Evita piscar dicas: só mostra se o problema persistir por ~0,7 s.
    const hint = postureHint(lm);
    if (!hint) { cam.hintSince = 0; setHint(""); } else if (!cam.hintSince) cam.hintSince = now;
    else if (now - cam.hintSince > 700) setHint(hint);
    drawSkeleton(lm, hot);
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
      const { createCameraLandmarker } = await import("./pose.js?v=202612112345");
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
  cam.startTs = cam.running ? performance.now() : 0;
  newCounter();
  $("#cam-last").textContent = "";
  renderChart();
}

export function initCamera() {
  $("#cam-start").addEventListener("click", start);
  $("#cam-stop").addEventListener("click", stop);
  $("#cam-reset").addEventListener("click", reset);
  $("#cam-mode").addEventListener("change", () => {
    if (!cam.counter) return;
    cam.counter.mode = $("#cam-mode").value;
    for (const arm of Object.values(cam.counter.arms)) arm.reset(); // nova referência de guarda
  });
  $("#cam-sens").addEventListener("input", (e) => {
    $("#cam-sens-val").textContent = Number(e.target.value).toFixed(2);
    if (!cam.counter) return;
    const c = config();
    cam.counter.config = c;
    for (const arm of Object.values(cam.counter.arms)) arm.config = c;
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
