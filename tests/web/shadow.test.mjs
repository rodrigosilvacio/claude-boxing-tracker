// node --test tests/web
import { test } from "node:test";
import assert from "node:assert/strict";
import { DEFAULT_CONFIG, ShadowBoxCounter, calibrateHand } from "../../docs/js/detector.js";

const FPS = 30;
const lerp = (a, b, t) => a + (b - a) * t;
const P = (x, y, z) => ({ x, y, z });

// Pose 3D (metros, y para baixo, z menor = mais perto da câmera). ext[side] in [0,1].
function pose(ext, { noise = 0, rand = Math.random, axis = "z", facing = 1, handDown = false, zScale = 1 } = {}) {
  const n = () => (rand() - 0.5) * 2 * noise;
  const w = Array.from({ length: 33 }, () => P(0, 0, 0));
  w[23] = P(0.1, 0, 0); w[24] = P(-0.1, 0, 0);
  w[11] = P(0.18, -0.5, 0); w[12] = P(-0.18, -0.5, 0);
  w[0] = axis === "z" ? P(0, -0.7, -0.08) : P(0.1 * facing, -0.7, 0);
  for (const [side, s, e, wr] of [["left", 11, 13, 15], ["right", 12, 14, 16]]) {
    const sx = w[s].x, t = ext[side] || 0, sg = Math.sign(sx);
    let guardE, guardW, fullE, fullW;
    if (axis === "z") {
      guardE = [sx + sg * 0.02, -0.3, -0.1]; guardW = [sx - sg * 0.03, -0.5, -0.2];
      fullE = [sx - sg * 0.03, -0.49, -0.3]; fullW = [sx - sg * 0.08, -0.48, -0.6];
    } else {
      guardE = [sx + facing * 0.06, -0.3, 0.02]; guardW = [sx + facing * 0.18, -0.55, 0];
      fullE = [sx + facing * 0.3, -0.49, 0]; fullW = [sx + facing * 0.6, -0.48, 0];
    }
    if (handDown && side === "left") { fullW = [sx, 0.2, -0.1]; fullE = [sx, -0.15, -0.05]; }
    const zs = (v, i) => (i === 2 ? v * zScale : v); // câmera única "achata" a profundidade
    w[e] = P(...guardE.map((g, i) => zs(lerp(g, fullE[i], t), i) + n()));
    w[wr] = P(...guardW.map((g, i) => zs(lerp(g, fullW[i], t), i) + n()));
  }
  return w;
}

const profile = (dt, d = 0.36) => {
  if (dt < 0 || dt > d) return 0;
  const pk = d * 0.4;
  return dt <= pk ? Math.sin((Math.PI / 2) * dt / pk) : Math.cos((Math.PI / 2) * (dt - pk) / (d - pk));
};

function rng(seed = 42) {
  return () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
}

function run(schedule, opts = {}, seconds = 6, counterOpts = {}) {
  const rand = rng();
  const counter = new ShadowBoxCounter({ mode: opts.axis === "x" ? "side" : "front", ...counterOpts });
  const vis = Array(33).fill(0.95);
  const events = [];
  for (let i = 0; i < seconds * FPS; i++) {
    const t = i / FPS, ext = { left: 0, right: 0 };
    for (const [at, side] of schedule) ext[side] = Math.max(ext[side], profile(t - at));
    for (const side of counter.update(pose(ext, { ...opts, rand }), vis, FPS).punches) events.push([t, side]);
  }
  return { counter, events };
}

const plan = [[0.8, "left"], [1.6, "right"], [2.2, "left"], [2.6, "left"], [3.4, "right"], [4.2, "left"], [4.6, "right"]];

test("de frente: conta cada soco uma vez, na mão certa e perto do tempo", () => {
  const { counter, events } = run(plan, { noise: 0.008 });
  assert.deepEqual(counter.counts, { left: 4, right: 3 });
  events.forEach(([t, side], i) => {
    assert.equal(side, plan[i][1]);
    assert.ok(Math.abs(t - plan[i][0]) < 0.25, `evento ${i} em ${t}`);
  });
});

test("guarda parada com tremor não conta nada", () => {
  const { counter } = run([], { noise: 0.015 });
  assert.deepEqual(counter.counts, { left: 0, right: 0 });
});

test("abaixar a mão não é soco", () => {
  const { counter } = run([[1, "left"], [3, "left"]], { handDown: true });
  assert.equal(counter.counts.left, 0);
});

test("de lado: detecta a direção pelo nariz nos dois sentidos", () => {
  for (const facing of [1, -1]) {
    const { counter } = run(plan, { axis: "x", facing, noise: 0.005 });
    assert.deepEqual(counter.counts, { left: 4, right: 3 }, `facing ${facing}`);
  }
});

test("profundidade achatada: o padrão antigo perdia socos, o padrão de frente conta", () => {
  const opts = { noise: 0.006, zScale: 0.45 };
  const old = run(plan, opts, 6, { config: DEFAULT_CONFIG }).counter.counts;
  assert.ok(old.left + old.right < 3, `padrão antigo contou ${JSON.stringify(old)}`);
  assert.deepEqual(run(plan, opts).counter.counts, { left: 4, right: 3 });
});

// Grava o sinal "forward" de uma mão, como a tela de calibração faz.
function record(schedule, opts, seconds, side) {
  const rand = rng(7);
  const c = new ShadowBoxCounter({ mode: "front" });
  const vis = Array(33).fill(0.95), out = [];
  for (let i = 0; i < seconds * FPS; i++) {
    const t = i / FPS, ext = { left: 0, right: 0 };
    for (const [at, s] of schedule) ext[s] = Math.max(ext[s], profile(t - at));
    out.push(c.features(pose(ext, { ...opts, rand }), vis, side)?.forward ?? null);
  }
  return out;
}

test("calibração: sinal muito achatado passa a ser contado sem falsos positivos", () => {
  const opts = { noise: 0.004, zScale: 0.2 };
  assert.ok(run(plan, opts).counter.counts.left < 4, "cenário deve ser difícil sem calibrar");
  const five = [1, 2, 3, 4, 5].map((t) => [t, "left"]);
  const fiveR = [1, 2, 3, 4, 5].map((t) => [t, "right"]);
  const cal = {};
  for (const [side, sched] of [["left", five], ["right", fiveR]]) {
    const r = calibrateHand(record([], opts, 3, side), record(sched, opts, 6.5, side), FPS);
    assert.ok(r.ok, r.reason);
    assert.equal(r.punches, 5);
    cal[side] = r.config;
  }
  assert.deepEqual(run(plan, opts, 6, { handConfigs: cal }).counter.counts, { left: 4, right: 3 });
  assert.deepEqual(run([], { ...opts, noise: 0.008 }, 6, { handConfigs: cal }).counter.counts, { left: 0, right: 0 });
});

test("calibração recusa quando quase não há socos", () => {
  const opts = { noise: 0.004 };
  const r = calibrateHand(record([], opts, 3, "left"), record([[1, "left"]], opts, 6, "left"), FPS);
  assert.equal(r.ok, false);
  assert.match(r.reason, /Só reconheci 1/);
});
