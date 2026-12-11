/*
 * EPI readout model — protocol parameters in, gradient waveform out.
 *
 * Units throughout: time in µs, gradient in mT/m, moment in mT/m·µs,
 * length in mm, frequency in Hz.
 *
 * The readout design follows the logic of a ramp-sampled blipped EPI readout
 * as it is typically implemented on a SIEMENS console:
 *
 *   1. The PE blip is made as short as the slew rate allows (triangle).
 *   2. The readout gradient keeps ramping during the blip, so the ADC is OFF
 *      for exactly one blip duration between two readouts.
 *   3. Everything else of the ramps is sampled ("ramp sampling"). The amplitude
 *      is raised so that the moment under the ADC still matches the resolution.
 *   4. If no ramp-sampling solution exists (very short ADC relative to the
 *      ramps), ramp sampling is switched off and the ramps lie outside the ADC.
 *   5. If the resulting amplitude exceeds Gmax, the protocol is not possible.
 *   6. Echo spacings whose acoustic frequency f = 1/(2·ES) lies in a resonance
 *      band are not allowed.
 *
 * The bandwidth itself is quantised: the pixel dwell time (1/(BW·N)) must be an
 * integer multiple of the ADC clock increment.
 */
(function (root) {
  "use strict";

  const GAMMA_BAR = 42.577478518e6; // Hz/T

  // Shared 7T Terra platform properties (ADC clock, raster, acoustic resonances).
  const TERRA_COMMON = {
    gMax: 42,                         // mT/m for EPI, identical in all gradient modes
    gradRaster: 10,                   // µs, gradient raster time (GRT)
    dwellIncrement: 0.2,              // µs, pixel dwell-time increment
    dwellMin: 2.0,                    // µs, shortest pixel dwell time
    dwellMax: 100.0,                  // µs, longest pixel dwell time
    // Acoustic resonances: centre frequency and full bandwidth (Hz)
    acoustic: [
      { f: 1100, bw: 300 },
      { f: 550, bw: 100 },
      { f: 367, bw: 55 },
    ],
  };

  // Selectable gradient systems. Slew rates in T/m/s.
  const SYSTEMS = {
    terraxW60: Object.assign({}, TERRA_COMMON, {
      id: "terraxW60",
      name: "MAGNETOM Terra.X, W60 amplifiers",
      short: "Terra.X (W60)",
      slew: { FAST: 250, NORMAL: 200 },
    }),
    terraXR: Object.assign({}, TERRA_COMMON, {
      id: "terraXR",
      name: "MAGNETOM Terra, XR amplifiers (or Terra.X without W60)",
      short: "Terra (XR)",
      slew: { FAST: 200, NORMAL: 160 },
    }),
  };

  /** Build a system from user values, starting from the Terra platform. */
  function customSystem(o) {
    return Object.assign({}, TERRA_COMMON, {
      id: "custom",
      name: "Custom gradient system",
      short: "Custom",
      gMax: o.gMax,
      slew: { FAST: o.slewFast, NORMAL: o.slewNormal },
    });
  }

  const TERRA_X = SYSTEMS.terraxW60;   // default

  const ceilGRT = (t, grt) => Math.ceil(t / grt - 1e-9) * grt;

  /** Readout moment (mT/m·µs) needed for a pixel size dx (mm). */
  function readoutMoment(dxMm) {
    return 1e9 / (GAMMA_BAR * dxMm * 1e-3);
  }

  /** Forbidden echo-spacing ranges (µs, exclusive) from the acoustic bands. */
  function forbiddenEchoSpacings(scanner) {
    return scanner.acoustic.map((b) => ({
      f: b.f,
      bw: b.bw,
      fLow: b.f - b.bw / 2,
      fHigh: b.f + b.bw / 2,
      esMin: 1e6 / (2 * (b.f + b.bw / 2)),
      esMax: 1e6 / (2 * (b.f - b.bw / 2)),
    }));
  }

  /** Shortest triangle (or trapezoid if Gmax is hit) for a given moment. */
  function shortestLobe(area, riseTime, gMax, grt) {
    area = Math.abs(area);
    if (area === 0) return { ramp: 0, flat: 0, amp: 0, total: 0 };
    let ramp = Math.sqrt(area * riseTime);
    let flat = 0;
    if (ramp / riseTime > gMax) {
      ramp = gMax * riseTime;
      flat = area / gMax - ramp;
    }
    ramp = ceilGRT(ramp, grt);
    flat = ceilGRT(flat, grt);
    const amp = area / (ramp + flat);
    return { ramp, flat, amp, total: 2 * ramp + flat };
  }

  /**
   * Readout design for one protocol.
   * p: { matrix, fov, dwell (pixel dwell, µs), mode, accel }
   */
  function designReadout(p, scanner) {
    scanner = scanner || TERRA_X;
    const grt = scanner.gradRaster;
    const S = scanner.slew[p.mode];      // T/m/s == mT/m/ms
    const R = 1000 / S;                  // rise time, µs per mT/m
    const gMax = scanner.gMax;
    const N = p.matrix;
    const dx = p.fov / N;
    const accel = p.accel || 1;

    const T = N * p.dwell;               // ADC duration, µs  (= 1/BW)
    const M = readoutMoment(dx);         // moment under the ADC
    const G0 = M / T;                    // amplitude without ramp sampling

    // 1) PE blip, shortest triangle. Moment = accel * Δk.
    const blipMoment = accel * 1e9 / (GAMMA_BAR * p.fov * 1e-3);
    const blip0 = shortestLobe(blipMoment, R, gMax, grt);
    const tBlipRamp = blip0.ramp;        // half the blip duration

    // 2) Ramp-sampling time per side: RO ramp = blip ramp + sampled ramp.
    //    Solves  R·G0 + t²/T = tBlipRamp + t  for t.
    const disc = (T / 2) * (T / 2) + (tBlipRamp - G0 * R) * T;
    let tRS;
    let rampSampling = true;
    if (disc < 0) {
      tRS = 0;                           // no solution -> ramp sampling off
      rampSampling = false;
    } else {
      tRS = ceilGRT(Math.round(T / 2 - Math.sqrt(disc)), grt);
      if (tRS <= 0) {
        tRS = Math.min(tRS, 0);
        rampSampling = false;
      }
    }

    let G, ramp, flat;
    if (p.strategy === "ep3d") {
      // 3) Amplitude with ramp sampling, and slew relaxation if the ramp would
      //    become shorter than the blip needs (closed form as in SBBCleanEPI).
      let rise = R;
      const gReq = G0 + (tRS > 0 ? (tRS * tRS) / (T * R) : 0);
      if (ceilGRT(gReq * R, grt) - tRS < tBlipRamp) {
        rise = (tBlipRamp + tRS) / gReq;
      }
      G = G0 + (tRS * tRS) / (T * rise);
      ramp = ceilGRT(rise * G, grt);
      // 4) Put the trapezoid on the gradient raster.
      flat = ceilGRT(T + ramp - 2 * tRS, grt) - ramp;
    } else {
      // ep2d-like: shortest echo spacing on the gradient raster such that
      //   - the ADC-off gap (es - T) fits the blip,
      //   - the slew rate is not exceeded,
      //   - the amplitude stays <= Gmax.
      // Among equal echo spacings the shortest ramp (= full slew) wins.
      // When Gmax binds, the flat top grows and less ramp is sampled.
      const rampMax = ceilGRT(gMax * R, grt) + 2 * grt;
      let best = null;
      for (let rp = grt; rp <= rampMax; rp += grt) {
        let ft = Math.max(0, ceilGRT(T + 2 * tBlipRamp - 2 * rp - 1e-6, grt));
        for (let n = 0; n < 2000; n++, ft += grt) {
          const es = 2 * rp + ft;
          if (best && es >= best.es) break;
          const a0 = (es - T) / 2;
          const g = M / trapMoment(rp, ft, 1, a0, a0 + T);
          if (g <= gMax + 1e-9 && g * R <= rp + 1e-6) { best = { rp, ft, g, es }; break; }
        }
      }
      if (best) {
        ramp = best.rp; flat = best.ft; G = best.g;
      } else {                           // impossible: even a flat top at Gmax is too weak
        ramp = ceilGRT(G0 * R, grt); flat = ceilGRT(T, grt); G = G0;
      }
    }

    const duration = ramp + flat;        // ramp-up + flat top
    const adcOff = (flat - T) / 2;       // < 0 means ADC starts on the ramp
    const es = duration + ramp;          // echo spacing = one full lobe
    tRS = Math.max(0, -adcOff);
    rampSampling = adcOff < 0;

    // 5) Rescale amplitude so that the moment under the ADC is exact.
    const adcStart = ramp + adcOff;
    const unit = trapMoment(ramp, flat, 1, adcStart, adcStart + T);
    G = M / unit;
    const gmaxLimited = p.strategy !== "ep3d" && es - T > 2 * tBlipRamp + grt + 1e-6 && G > 0.9 * gMax;

    // 6) The blip fills the ADC-free gap between two readouts.
    const gap = es - T;
    const blipRamp = gap / 2;
    const blipAmp = blipMoment / blipRamp;

    const slewUsed = G / (ramp / 1000) ; // mT/m/ms == T/m/s
    const sampledRamp = Math.max(0, -adcOff);
    const rampFraction = Math.min(1, (2 * sampledRamp) / T);
    const gAtAdcStart = adcOff < 0 ? (G * (ramp + adcOff)) / ramp : G;

    // Status
    const forbidden = forbiddenEchoSpacings(scanner);
    const hitBand = forbidden.find((b) => es > b.esMin && es < b.esMax) || null;
    let status = "ok";
    let reason = "";
    if (G > gMax + 1e-9) {
      status = "gmax";
      reason = `needs ${G.toFixed(1)} mT/m > Gmax ${gMax} mT/m`;
    } else if (hitBand) {
      status = "acoustic";
      reason = `f = ${(1e6 / (2 * es)).toFixed(0)} Hz lies in the ${hitBand.f} ± ${hitBand.bw / 2} Hz resonance`;
    }

    return {
      mode: p.mode, matrix: N, fov: p.fov, dwell: p.dwell, accel,
      bw: 1e6 / T, dx, T, M, G0, G, gMax,
      slew: S, slewUsed,
      ramp, flat, duration, adcOff, adcStart, es,
      tRS, rampSampling, rampFraction, gAtAdcStart, gmaxLimited,
      strategy: p.strategy === "ep3d" ? "ep3d" : "ep2d",
      blipMoment, blipRamp, blipAmp, blipMinRamp: tBlipRamp, gap,
      freq: 1e6 / (2 * es),
      status, reason, hitBand,
    };
  }

  /** Moment of a trapezoid (ramp, flat, ramp; amplitude A) between t0 and t1. */
  function trapMoment(ramp, flat, A, t0, t1) {
    const f = (t) => {                   // cumulative moment from 0 to t
      const tot = 2 * ramp + flat;
      t = Math.max(0, Math.min(tot, t));
      if (ramp === 0) return A * t;
      if (t <= ramp) return (A * t * t) / (2 * ramp);
      if (t <= ramp + flat) return (A * ramp) / 2 + A * (t - ramp);
      const td = tot - t;
      return A * (ramp + flat) - (A * td * td) / (2 * ramp);
    };
    return f(t1) - f(t0);
  }

  /** All selectable dwell times -> bandwidth comb, each with its design. */
  function bandwidthComb(p, scanner) {
    scanner = scanner || TERRA_X;
    const kMin = Math.round(scanner.dwellMin / scanner.dwellIncrement);
    const kMax = Math.round(scanner.dwellMax / scanner.dwellIncrement);
    const out = [];
    for (let k = kMin; k <= kMax; k++) {
      const dwell = +(k * scanner.dwellIncrement).toFixed(4);
      out.push(Object.assign({ k }, designReadout(Object.assign({}, p, { dwell }), scanner)));
    }
    return out; // ordered by decreasing bandwidth
  }

  /** Highest bandwidth any readout could reach: flat top at Gmax over the whole ADC. */
  function absoluteMaxBandwidth(dxMm, scanner) {
    return GAMMA_BAR * scanner.gMax * 1e-3 * dxMm * 1e-3;
  }

  /**
   * Full single-shot 2D EPI timeline (schematic before the readout).
   * p: { matrix, fov, dwell, mode, accel, pf, te (ms) }
   */
  function designSequence(p, scanner) {
    scanner = scanner || TERRA_X;
    const ro = designReadout(p, scanner);
    const grt = scanner.gradRaster;
    const R = 1000 / scanner.slew[p.mode];
    const gMax = scanner.gMax;

    // Excitation (schematic): 2.56 ms sinc on a 10 mT/m slice-select plateau.
    const tRF = 2560;
    const gSS = 10;
    const ssRamp = ceilGRT(gSS * R, grt);
    const ssRephArea = gSS * (tRF / 2 + ssRamp / 2);
    const ssReph = shortestLobe(ssRephArea, R, gMax, grt);

    // Readout prephaser: half a readout lobe. Phase navigators: 3 lines.
    const roLobeArea = ro.G * (ro.duration);           // full trapezoid area
    const roPre = shortestLobe(roLobeArea / 2, R, gMax, grt);
    const nNav = 3;

    // Phase encoding
    const nPE = p.matrix;                               // 100% phase resolution
    const pf = p.pf || 1;
    const accel = ro.accel;
    const linesMeasured = Math.round((nPE * pf) / accel / 2) * 2;
    const linesBefore = Math.max(0, Math.round((nPE / 2 - nPE * (1 - pf)) / accel));
    const pePreArea = linesBefore * ro.blipMoment;
    const pePre = shortestLobe(pePreArea, R, gMax, grt);

    // Time points (µs). t = 0 at start of slice-select ramp.
    const tExcCentre = ssRamp + tRF / 2;
    const tExcEnd = ssRamp + tRF + ssRamp;
    const tPrepEnd = tExcEnd + Math.max(ssReph.total, roPre.total);
    const tNavBlock = nNav * ro.es;
    const tPEBlock = pePre.total;
    const trainToCentre = (linesBefore + 0.5) * ro.es;
    const teMin = tPrepEnd - tExcCentre + tNavBlock + tPEBlock + trainToCentre;
    const teReq = (p.te || 0) * 1000;
    const te = ceilGRT(Math.max(teMin, teReq), grt);
    const fill = te - teMin;

    const tNavStart = tPrepEnd + fill;
    const tPEStart = tNavStart + tNavBlock;
    const tTrainStart = tPEStart + tPEBlock;
    const tTrain = linesMeasured * ro.es;
    const tEnd = tTrainStart + tTrain;

    return {
      ro, tRF, gSS, ssRamp, ssReph, roPre, pePre, nNav,
      linesMeasured, linesBefore, pf, accel,
      tExcCentre, tExcEnd, tPrepEnd, tNavStart, tPEStart, tTrainStart, tTrain, tEnd,
      teMin, te, fill, teClamped: teReq < teMin,
    };
  }

  const api = {
    GAMMA_BAR, TERRA_X, SYSTEMS, customSystem,
    readoutMoment, forbiddenEchoSpacings, shortestLobe, trapMoment,
    designReadout, bandwidthComb, absoluteMaxBandwidth, designSequence,
  };
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  else root.EPIModel = api;
})(typeof self !== "undefined" ? self : this);
