// Lê quadros sintéticos (JSON) e imprime os golpes detectados pela versão JS.
import { readFileSync } from "node:fs";
import { FighterPunchCounter } from "../../docs/js/detector.js";

const { fps, frames } = JSON.parse(readFileSync(process.argv[2], "utf8"));
const counters = { 1: new FighterPunchCounter(1), 2: new FighterPunchCounter(-1) };
const events = [];
const debug = [];
for (const fr of frames) {
  for (const b of ["1", "2"]) {
    const { xy, conf, bbox } = fr.fighters[b];
    const { punches, diagnostics } = counters[b].update(xy, conf, bbox, fps);
    punches.forEach((h) => events.push([fr.t, Number(b), h]));
    for (const h of ["left", "right"]) debug.push(diagnostics[h].travel);
  }
}
console.log(JSON.stringify({ events, debug }));
