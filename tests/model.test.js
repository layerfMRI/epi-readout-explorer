// Sanity checks for js/epi-model.js — run with:  node tests/model.test.js
const assert = require("assert");
const M = require("../js/epi-model.js");
const HW = M.TERRA_X;
const base = { matrix: 128, fov: 200, accel: 1, strategy: "ep2d" };
const ro = (o) => M.designReadout(Object.assign({}, base, o), HW);
let n = 0;
const ok = (c, msg) => { assert.ok(c, msg); n++; };

// Bandwidth comb: dwell = k * 200 ns, BW = 1/(N dwell); known SIEMENS values for N=128.
const comb = M.bandwidthComb(Object.assign({ mode: "FAST" }, base), HW);
for (const bw of [1502, 1563, 1628]) ok(comb.some((r) => Math.round(r.bw) === bw), `BW ${bw} in comb`);

// Moment under the ADC always equals 1/(gamma_bar dx).
for (const r of comb.filter((r) => r.status !== "gmax")) {
  const m = M.trapMoment(r.ramp, r.flat, r.G, r.adcStart, r.adcStart + r.T);
  ok(Math.abs(m / r.M - 1) < 1e-9, `moment closes at ${r.bw.toFixed(0)} Hz`);
}

// Never exceed Gmax or the mode's slew rate.
for (const mode of ["FAST", "NORMAL"]) {
  for (const r of M.bandwidthComb(Object.assign({ mode }, base), HW).filter((r) => r.status !== "gmax")) {
    ok(r.G <= HW.gMax + 1e-9, `G <= Gmax (${mode}, ${r.bw.toFixed(0)})`);
    ok(r.slewUsed <= HW.slew[mode] + 1e-6, `slew <= limit (${mode}, ${r.bw.toFixed(0)})`);
    ok(r.gap >= 2 * r.blipMinRamp - 1e-9, "ADC-off gap fits the blip");
  }
}

// Blip-limited regime: ES = T_ADC + blip.
const r1502 = ro({ mode: "FAST", dwell: 5.2 });
ok(Math.abs(r1502.es - (r1502.T + 2 * r1502.blipMinRamp)) < 10.01, "ES = T_ADC + blip (within one raster)");

// NORMAL needs more amplitude than FAST at the same BW (lesson 5).
ok(ro({ mode: "NORMAL", dwell: 5.2 }).G > r1502.G, "NORMAL amplitude > FAST amplitude");

// Beyond the knee ES increases with BW (lesson 3); absolute limit gamma_bar*Gmax*dx.
const okFast = comb.filter((r) => r.status !== "gmax").sort((a, b) => a.bw - b.bw);
const iMin = okFast.reduce((b, r, i) => (r.es < okFast[b].es ? i : b), 0);
ok(okFast[okFast.length - 1].es > okFast[iMin].es, "ES rises again near max BW");
const bwAbs = M.absoluteMaxBandwidth(200 / 128, HW);
ok(Math.abs(bwAbs - 2794) < 1, "BWmax = 2794 Hz/Px at 1.5625 mm");
ok(okFast[okFast.length - 1].bw <= bwAbs, "no selectable BW above gamma_bar*Gmax*dx");

// Acoustic bands from f = 1/(2 ES).
const bands = M.forbiddenEchoSpacings(HW);
ok(Math.abs(bands[0].esMin - 400) < 0.5 && Math.abs(bands[0].esMax - 526.3) < 0.5, "1100 Hz band -> 0.40-0.53 ms");
ok(Math.abs(bands[1].esMin - 833.3) < 0.5 && Math.abs(bands[1].esMax - 1000) < 0.5, "550 Hz band -> 0.83-1.00 ms");
ok(comb.filter((r) => r.status === "acoustic").every((r) => bands.some((b) => r.es > b.esMin && r.es < b.esMax)), "acoustic flags match bands");

// TE only adds a fill delay; readout untouched (lesson 1).
const s1 = M.designSequence(Object.assign({ mode: "FAST", dwell: 5.2, te: 0 }, base), HW);
const s2 = M.designSequence(Object.assign({ mode: "FAST", dwell: 5.2, te: s1.teMin / 1000 + 20 }, base), HW);
ok(s2.ro.es === s1.ro.es && s2.ro.G === s1.ro.G && s2.tTrain === s1.tTrain, "readout identical for longer TE");
ok(Math.abs(s2.fill - s1.fill - (s2.te - s1.te)) < 1e-6, "TE increase == fill increase");

console.log(`${n} checks passed`);
