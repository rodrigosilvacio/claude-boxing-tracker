// Porta fiel de boxing_tracker/detector.py para o navegador.
// Mantenha os dois arquivos em sincronia: tests/test_web_parity.py compara as saídas.

export const ARMS = { left: [5, 7, 9], right: [6, 8, 10] };
export const SKELETON_EDGES = [
  [5, 6], [5, 7], [7, 9], [6, 8], [8, 10], [5, 11], [6, 12],
  [11, 12], [11, 13], [13, 15], [12, 14], [14, 16],
];

export const DEFAULT_CONFIG = Object.freeze({
  minExtension: 0.34,
  minVelocity: 0.027,
  rearmExtension: 0.17,
  minElbowAngle: 82.0,
  minReach: 0.72,
  smoothing: 0.66,
  cooldownSeconds: 0.18,
  lostResetSeconds: 0.35,
  minKeypointConf: 0.20,
  maxWristDrop: 1.15,
});

const hypot = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1]);

export function elbowAngle(s, e, w) {
  const u = [s[0] - e[0], s[1] - e[1]];
  const v = [w[0] - e[0], w[1] - e[1]];
  const norm = Math.hypot(...u) * Math.hypot(...v);
  if (norm < 1e-9) return 0;
  const cos = Math.min(1, Math.max(-1, (u[0] * v[0] + u[1] * v[1]) / norm));
  return (Math.acos(cos) * 180) / Math.PI;
}

export function bodyScale(xy, bbox) {
  const ms = [(xy[5][0] + xy[6][0]) / 2, (xy[5][1] + xy[6][1]) / 2];
  const mh = [(xy[11][0] + xy[12][0]) / 2, (xy[11][1] + xy[12][1]) / 2];
  return Math.max(hypot(ms, mh), 0.2 * (bbox[3] - bbox[1]), 1);
}

export class ArmStroke {
  constructor(config = DEFAULT_CONFIG) {
    this.config = config;
    this.level = null;
    this.baseline = null;
    this.armed = true;
    this.frames = 0;
    this.framesLost = 0;
    this.lastFire = -10000;
    this.velocity = 0;
    this.extension = 0;
    this.count = 0;
  }

  reset() {
    this.level = null;
    this.baseline = null;
    this.armed = true;
  }

  step(forward, angle, reach, fps) {
    const c = this.config;
    this.frames += 1;
    if (forward === null || !Number.isFinite(forward)) {
      this.framesLost += 1;
      if (this.framesLost > Math.max(5, Math.trunc(fps * c.lostResetSeconds))) this.reset();
      return false;
    }
    this.framesLost = 0;
    if (this.level === null) {
      this.level = this.baseline = forward;
      this.velocity = this.extension = 0;
      return false;
    }
    const previous = this.level;
    this.level = c.smoothing * forward + (1 - c.smoothing) * previous;
    this.velocity = this.level - previous;
    if (this.armed) {
      if (this.level <= this.baseline) this.baseline = 0.65 * this.baseline + 0.35 * this.level;
      else if (this.level < this.baseline + 0.13) this.baseline = 0.98 * this.baseline + 0.02 * this.level;
    }
    this.extension = Math.max(0, this.level - this.baseline);
    const cooled = this.frames - this.lastFire >= Math.max(4, Math.trunc(fps * c.cooldownSeconds));
    const armOpen = angle >= c.minElbowAngle && reach >= c.minReach;
    const fired = this.armed && cooled && armOpen
      && this.extension >= c.minExtension && this.velocity >= c.minVelocity;
    if (fired) {
      this.armed = false;
      this.lastFire = this.frames;
      this.count += 1;
      this.peakExtension = this.extension;
      return true;
    }
    if (this.armed) return false;
    this.peakExtension = Math.max(this.peakExtension ?? 0, this.extension);
    // rearmFraction (só no modo câmera): rearma quando o punho já voltou boa parte do caminho,
    // para não perder o segundo jab de um jab duplo em que a mão não chega a parar na guarda.
    const back = c.rearmFraction && this.extension <= c.rearmFraction * this.peakExtension && this.velocity < 0;
    if (this.extension <= c.rearmExtension || back) {
      this.armed = true;
      this.baseline = this.level;
    }
    return false;
  }
}

export class FighterPunchCounter {
  constructor(facing = 1, config = DEFAULT_CONFIG) {
    this.facing = facing;
    this.config = config;
    this.arms = { left: new ArmStroke(config), right: new ArmStroke(config) };
  }

  get counts() {
    return { left: this.arms.left.count, right: this.arms.right.count };
  }

  armFeatures(xy, conf, scale, side) {
    const [si, ei, wi] = ARMS[side];
    const c = this.config;
    for (const k of [si, ei, wi]) {
      const p = xy[k];
      if (!(conf[k] >= c.minKeypointConf) || !Number.isFinite(p[0]) || !Number.isFinite(p[1])
        || (p[0] === 0 && p[1] === 0)) return null;
    }
    const s = xy[si], e = xy[ei], w = xy[wi];
    if ((w[1] - s[1]) / scale > c.maxWristDrop) return null;
    return {
      forward: ((w[0] - s[0]) * this.facing) / scale,
      angle: elbowAngle(s, e, w),
      reach: hypot(w, s) / scale,
      confidence: conf[wi],
    };
  }

  update(xy, conf, bbox, fps) {
    const scale = bodyScale(xy, bbox);
    const punches = [];
    const diagnostics = {};
    for (const side of ["left", "right"]) {
      const f = this.armFeatures(xy, conf, scale, side);
      const arm = this.arms[side];
      const fired = f ? arm.step(f.forward, f.angle, f.reach, fps) : arm.step(null, 0, 0, fps);
      if (fired) punches.push(side);
      diagnostics[side] = {
        forward: f ? f.forward : null,
        travel: arm.extension,
        speed: arm.velocity,
        angle: f ? f.angle : 0,
        confidence: f ? f.confidence : 0,
        counted: fired ? 1 : 0,
      };
    }
    return { punches, diagnostics };
  }
}

/** Dois maiores corpos, ordenados da esquerda para a direita. Retorna índices. */
export function pickTwoFighters(bboxes) {
  if (bboxes.length < 2) return [];
  const area = (b) => Math.max(0, b[2] - b[0]) * Math.max(0, b[3] - b[1]);
  return bboxes
    .map((b, i) => ({ b, i }))
    .sort((a, z) => area(z.b) - area(a.b))
    .slice(0, 2)
    .sort((a, z) => (a.b[0] + a.b[2]) - (z.b[0] + z.b[2]))
    .map((d) => d.i);
}

/**
 * Associa as poses de cada quadro aos Lutadores 1 e 2, sem IDs de rastreador:
 * usa a distância ao último centro conhecido de cada lutador (MediaPipe não rastreia IDs).
 */
export class FighterTracker {
  constructor(config = DEFAULT_CONFIG) {
    this.config = config;
    this.fighters = {}; // n -> {counter, center, height}
  }

  get ready() {
    return Boolean(this.fighters[1]);
  }

  static center(b) {
    return [(b[0] + b[2]) / 2, (b[1] + b[3]) / 2];
  }

  assign(poses) {
    // Retorna {1: pose|undefined, 2: pose|undefined}
    if (!this.ready) {
      const idx = pickTwoFighters(poses.map((p) => p.bbox));
      if (!idx.length) return {};
      idx.forEach((i, k) => {
        const n = k + 1;
        this.fighters[n] = {
          counter: new FighterPunchCounter(n === 1 ? 1 : -1, this.config),
          center: FighterTracker.center(poses[i].bbox),
          height: poses[i].bbox[3] - poses[i].bbox[1],
        };
      });
      return { 1: poses[idx[0]], 2: poses[idx[1]] };
    }
    const f1 = this.fighters[1], f2 = this.fighters[2];
    const gate = (f) => Math.max(80, 1.2 * f.height);
    const dist = (f, p) => hypot(f.center, FighterTracker.center(p.bbox));
    let best = null;
    const options = poses.slice(0, 6);
    for (let i = -1; i < options.length; i++) {
      for (let j = -1; j < options.length; j++) {
        if (i >= 0 && i === j) continue;
        const a = i >= 0 ? options[i] : null, b = j >= 0 ? options[j] : null;
        if (a && dist(f1, a) > gate(f1)) continue;
        if (b && dist(f2, b) > gate(f2)) continue;
        // Prefere atribuir mais lutadores; entre empates, menor distância total.
        const matched = (a ? 1 : 0) + (b ? 1 : 0);
        const cost = (a ? dist(f1, a) : 0) + (b ? dist(f2, b) : 0);
        if (!best || matched > best.matched || (matched === best.matched && cost < best.cost)) {
          best = { a, b, matched, cost };
        }
      }
    }
    const result = {};
    if (best?.a) result[1] = best.a;
    if (best?.b) result[2] = best.b;
    for (const n of [1, 2]) {
      if (!result[n]) continue;
      const f = this.fighters[n];
      f.center = FighterTracker.center(result[n].bbox);
      f.height = 0.8 * f.height + 0.2 * (result[n].bbox[3] - result[n].bbox[1]);
    }
    if (Math.abs(f1.center[0] - f2.center[0]) > 1) {
      f1.counter.facing = f2.center[0] > f1.center[0] ? 1 : -1;
      f2.counter.facing = -f1.counter.facing;
    }
    return result;
  }

  counts() {
    const out = {};
    for (const n of [1, 2]) out[n] = this.fighters[n] ? this.fighters[n].counter.counts : { left: 0, right: 0 };
    return out;
  }
}

// ---------------------------------------------------------------------------
// Modo câmera (treino de sombra): uma pessoa, pontos 3D do MediaPipe (worldLandmarks, em metros,
// origem no quadril, y para baixo, z menor = mais perto da câmera).
// Reaproveita a mesma máquina de estados ArmStroke; só muda como o "avanço do punho" é medido.

const BLAZE = { nose: 0, ls: 11, rs: 12, le: 13, re: 14, lw: 15, rw: 16, lh: 23, rh: 24 };
const BLAZE_ARMS = { left: ["ls", "le", "lw"], right: ["rs", "re", "rw"] };

const sub = (a, b) => [a.x - b.x, a.y - b.y, a.z - b.z];
const len3 = (v) => Math.hypot(v[0], v[1], v[2]);
const mid = (a, b) => ({ x: (a.x + b.x) / 2, y: (a.y + b.y) / 2, z: (a.z + b.z) / 2 });

export function elbowAngle3d(s, e, w) {
  const u = sub(s, e), v = sub(w, e);
  const norm = len3(u) * len3(v);
  if (norm < 1e-9) return 0;
  const cos = Math.min(1, Math.max(-1, (u[0] * v[0] + u[1] * v[1] + u[2] * v[2]) / norm));
  return (Math.acos(cos) * 180) / Math.PI;
}

/**
 * Conta socos de uma pessoa em frente à câmera.
 * mode "front": socos em direção à câmera (usa profundidade z).
 * mode "side": pessoa de perfil; socos na horizontal, direção detectada pelo nariz.
 */
// De frente, a profundidade estimada por uma única câmera é "achatada": o soco parece avançar
// bem menos do que avança, e o braço apontado para a lente nunca parece longo. Por isso o padrão
// de frente não exige alcance nem ângulo de cotovelo, e usa limiares menores.
// O ideal é calibrar por pessoa (calibrateHand), porque o tamanho do sinal varia com câmera e distância.
// minKeypointConf baixo: no auge do soco o punho borra e o MediaPipe reduz a visibilidade,
// mas a posição estimada continua boa. Perder o punho justamente no auge zerava a mão de trás.
export const FRONT_CONFIG = Object.freeze({
  ...DEFAULT_CONFIG, minExtension: 0.18, minVelocity: 0.010, rearmExtension: 0.08, minElbowAngle: 0, minReach: 0,
  minKeypointConf: 0.05, rearmFraction: 0.35,
});

// Janela em que dois disparos "competem": o soco de verdade é o da mão que mais avançou.
const ARBITRATION_SECONDS = 0.15;

export const SIDE_CONFIG = DEFAULT_CONFIG;

export class ShadowBoxCounter {
  constructor({ mode = "front", config = null, handConfigs = null } = {}) {
    this.mode = mode;
    this.config = config || (mode === "front" ? FRONT_CONFIG : SIDE_CONFIG);
    this.arms = {
      left: new ArmStroke(handConfigs?.left || this.config),
      right: new ArmStroke(handConfigs?.right || this.config),
    };
    this.facing = 1;
    this.pending = null; // disparo aguardando a arbitragem entre as mãos
    this.peak = { left: 0, right: 0 };
  }

  setHandConfig(side, config) {
    this.arms[side].config = config;
  }

  get counts() {
    return { left: this.arms.left.count, right: this.arms.right.count };
  }

  /** world: 33 worldLandmarks; vis: visibilidade (0..1) de cada ponto. */
  features(world, vis, side) {
    const c = this.config;
    const P = (k) => world[BLAZE[k]];
    const [sk, ek, wk] = BLAZE_ARMS[side];
    const needed = this.mode === "front" ? [sk, wk, "ls", "rs"] : [sk, ek, wk];
    if (needed.some((k) => !((vis[BLAZE[k]] ?? 1) >= c.minKeypointConf))) return null;
    const s = P(sk), e = P(ek), w = P(wk);
    // Escala corporal: tronco 3D, com piso pela largura dos ombros (quadril pode estar fora do quadro).
    const torso = len3(sub(mid(P("ls"), P("rs")), mid(P("lh"), P("rh"))));
    const shoulders = len3(sub(P("ls"), P("rs")));
    const scale = Math.max(torso, 1.2 * shoulders, 0.05);
    if ((w.y - s.y) / scale > c.maxWristDrop) return null; // mão caída: não é soco
    // De frente, no direto o tronco gira: o ombro do soco avança junto com o punho e o outro recua.
    // Medir só a partir do próprio ombro escondia o direto; medir só do meio dos ombros fazia a mão
    // da guarda "avançar" quando o ombro dela voltava do giro (soco fantasma). A referência é o que
    // estiver mais atrás entre o próprio ombro e o meio dos ombros: conta o giro de quem soca e
    // ignora o rebote de quem está na guarda.
    const forward = this.mode === "front"
      ? (Math.max(s.z, mid(P("ls"), P("rs")).z) - w.z) / scale
      : ((w.x - s.x) * this.facing) / scale;
    return { forward, angle: elbowAngle3d(s, e, w), reach: len3(sub(w, s)) / scale, confidence: vis[BLAZE[wk]] ?? 1 };
  }

  update(world, vis, fps) {
    if (this.mode === "side") {
      const m = mid(world[BLAZE.ls], world[BLAZE.rs]);
      const dx = world[BLAZE.nose].x - m.x;
      if (Math.abs(dx) > 0.02) this.facing = dx > 0 ? 1 : -1;
    }
    const fired = [];
    const diagnostics = {};
    for (const side of ["left", "right"]) {
      const f = this.features(world, vis, side);
      const arm = this.arms[side];
      if (f ? arm.step(f.forward, f.angle, f.reach, fps) : arm.step(null, 0, 0, fps)) fired.push(side);
      diagnostics[side] = { ...(f || { forward: null, angle: 0, reach: 0, confidence: 0 }), extension: arm.extension };
    }
    return { punches: this.arbitrate(fired, fps), diagnostics };
  }

  /** Força relativa do movimento de uma mão: extensão dividida pelo seu limiar de disparo. */
  strength(side) {
    const a = this.arms[side];
    return a.extension / Math.max(1e-6, a.config.minExtension);
  }

  /**
   * Um soco mexe o corpo todo, e a outra mão às vezes também cruza a linha. Cada disparo espera
   * ~0,15 s; se nesse intervalo a outra mão avançou mais (em relação ao próprio limiar), o disparo
   * é descartado. Só no modo de frente, onde esse vazamento acontece.
   */
  arbitrate(fired, fps) {
    if (this.mode !== "front") return fired;
    const out = [];
    for (const side of ["left", "right"]) this.peak[side] = Math.max(this.peak[side], this.strength(side));
    for (const side of fired) {
      if (!this.pending) {
        this.pending = { side, frames: 0 };
        this.peak = { left: this.strength("left"), right: this.strength("right") };
      } else if (this.pending.side !== side) {
        // As duas mãos dispararam juntas: fica a mais forte.
        const loser = this.peak[side] > this.peak[this.pending.side] ? this.pending.side : side;
        this.cancel(loser);
        if (loser === this.pending.side) this.pending.side = side;
      }
    }
    if (this.pending && ++this.pending.frames >= Math.max(2, Math.round(fps * ARBITRATION_SECONDS))) {
      const { side } = this.pending, other = side === "left" ? "right" : "left";
      if (this.peak[other] > this.peak[side]) this.cancel(side);
      else out.push(side);
      this.pending = null;
    }
    return out;
  }

  /** Desfaz um disparo descartado e rearma a mão a partir da posição atual (senão ela "trava"). */
  cancel(side) {
    const a = this.arms[side];
    a.count -= 1;
    a.armed = true;
    a.baseline = a.level;
    a.extension = 0;
  }

  /** Mão que não foi vista neste quadro (pessoa fora do quadro). */
  missing(fps) {
    for (const side of ["left", "right"]) this.arms[side].step(null, 0, 0, fps);
    return this.arbitrate([], fps);
  }
}

// ---------------------------------------------------------------------------
// Calibração por pessoa: a partir de amostras do sinal "forward" (guarda parada + socos de uma mão),
// mede o tamanho típico do soco e o ruído da guarda e devolve uma configuração sob medida.

const median = (a) => {
  const s = [...a].sort((x, y) => x - y);
  const m = s.length >> 1;
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
};

/**
 * guard: sinal da mão com a guarda parada; punches: sinal da mão durante os socos dela;
 * cross: sinal da mesma mão enquanto a OUTRA socava (vazamento do giro do tronco), opcional.
 */
export function calibrateHand(guard, punches, fps, base = FRONT_CONFIG, cross = []) {
  const g = guard.filter(Number.isFinite);
  if (g.length < fps * 0.8) return { ok: false, reason: "Não vi seu punho durante a guarda. Mostre as duas mãos para a câmera." };
  if (punches.filter(Number.isFinite).length < fps * 2) return { ok: false, reason: "Não vi seu punho durante os socos. Afaste-se um pouco da câmera." };
  const guardLevel = median(g);
  const noise = Math.max(0.01, 1.4826 * median(g.map((v) => Math.abs(v - guardLevel))));
  // Mesma suavização do detector, para medir o sinal que ele realmente enxerga.
  let level = null;
  const smooth = punches.map((v) => {
    if (!Number.isFinite(v)) return null;
    level = level === null ? v : base.smoothing * v + (1 - base.smoothing) * level;
    return level;
  });
  const enter = guardLevel + Math.max(4 * noise, 0.05);
  const peaks = [];
  let cur = null, prev = null;
  for (const v of smooth) {
    if (v !== null && v > enter) {
      cur ??= { peak: -Infinity, vel: 0 };
      cur.peak = Math.max(cur.peak, v);
      if (prev !== null) cur.vel = Math.max(cur.vel, v - prev);
    } else if (cur && (v === null || v < enter - noise)) {
      peaks.push(cur);
      cur = null;
    }
    prev = v;
  }
  if (cur) peaks.push(cur);
  const real = peaks.filter((p) => p.vel > 0);
  if (real.length < 3) {
    return { ok: false, reason: `Só reconheci ${real.length} soco(s). Solte socos completos, voltando à guarda entre eles.` };
  }
  const amplitude = median(real.map((p) => p.peak - guardLevel));
  const velocity = median(real.map((p) => p.vel));
  // Quanto esta mão "anda sozinha" quando a outra soca: a linha fica acima disso, se couber.
  let lvl = null;
  const crossSmooth = cross.filter(Number.isFinite).map((v) => (lvl = lvl === null ? v : base.smoothing * v + (1 - base.smoothing) * lvl));
  const leak = crossSmooth.length
    ? Math.max(0, [...crossSmooth].sort((a, b) => a - b)[Math.floor(0.95 * (crossSmooth.length - 1))] - guardLevel)
    : 0;
  const minExtension = Math.min(1, 0.8 * amplitude, Math.max(0.5 * amplitude, 3 * noise, 0.06, 1.2 * leak));
  return {
    ok: true, punches: real.length, amplitude, noise, leak,
    config: { ...base, minExtension, rearmExtension: 0.45 * minExtension,
      minVelocity: Math.min(0.05, Math.max(0.003, 0.35 * velocity)) },
  };
}
