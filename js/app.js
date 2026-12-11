/* EPI readout explorer — UI. Depends on js/epi-model.js (window.EPIModel). */
(function () {
  "use strict";
  const M = window.EPIModel;
  let HW = M.TERRA_X;
  const SVGNS = "http://www.w3.org/2000/svg";
  const $ = (id) => document.getElementById(id);

  // ---------------------------------------------------------------- state
  const state = {
    te: 25, matrix: 128, fov: 200, bwTarget: 1502, mode: "FAST",
    accel: 3, pf: 1,
    strategy: "ep2d",   // at Gmax: reduce ramp sampling (ep2d-like); fixed
    ghost: true,        // always overlay the other gradient mode
    system: "terraxW60", custom: { slewFast: 250, slewNormal: 200, gMax: 42 },
  };
  let cur = null;            // derived results of the last render
  let seqAxisEnd = 0;        // sticky time axis of the sequence diagram
  let axisResetPending = true;
  let demoTimer = null;
  let activeLesson = null;

  const OTHER = { FAST: "NORMAL", NORMAL: "FAST" };
  const modeColor = (m) => (m === "FAST" ? "var(--gr)" : "var(--normal)");
  const modeName = (m) => (m === "FAST" ? "Fast" : "Normal");

  // ---------------------------------------------------------------- helpers
  function el(tag, attrs, parent, text) {
    const n = document.createElementNS(SVGNS, tag);
    for (const k in attrs) if (attrs[k] !== undefined && attrs[k] !== null) n.setAttribute(k, attrs[k]);
    if (text !== undefined) n.textContent = text;
    if (parent) parent.appendChild(n);
    return n;
  }
  function clear(svg) { while (svg.firstChild) svg.removeChild(svg.firstChild); }
  function sizeSvg(svg, h) {
    const w = Math.max(320, Math.round(svg.clientWidth || svg.parentNode.clientWidth || 800));
    svg.setAttribute("viewBox", `0 0 ${w} ${h}`);
    svg.setAttribute("height", h);
    return w;
  }
  const fmt = (v, d) => (Number.isFinite(v) ? v.toFixed(d) : "–");
  const ms = (us, d = 2) => fmt(us / 1000, d);
  function niceTicks(lo, hi, n) {
    const span = hi - lo;
    const step0 = span / Math.max(1, n);
    const mag = Math.pow(10, Math.floor(Math.log10(step0)));
    const err = step0 / mag;
    const step = (err >= 7.5 ? 10 : err >= 3.5 ? 5 : err >= 1.5 ? 2 : 1) * mag;
    const out = [];
    for (let v = Math.ceil(lo / step) * step; v <= hi + 1e-9; v += step) out.push(+v.toFixed(10));
    return out;
  }
  function polyline(points, attrs, parent) {
    return el("polyline", Object.assign({ points: points.map((p) => p[0].toFixed(2) + "," + p[1].toFixed(2)).join(" "), fill: "none" }, attrs), parent);
  }
  const statusLabel = { ok: "selectable", acoustic: "blocked: acoustic resonance", gmax: "not possible: needs > Gmax" };

  // tooltip
  const tip = $("tip");
  function showTip(html, evt) {
    tip.innerHTML = html;
    tip.hidden = false;
    const pad = 14;
    let x = evt.clientX + pad, y = evt.clientY + pad;
    const r = tip.getBoundingClientRect();
    if (x + r.width > window.innerWidth - 4) x = evt.clientX - r.width - pad;
    if (y + r.height > window.innerHeight - 4) y = evt.clientY - r.height - pad;
    tip.style.left = x + "px"; tip.style.top = y + "px";
  }
  function hideTip() { tip.hidden = true; }

  // ---------------------------------------------------------------- model
  function params(mode) {
    return { matrix: state.matrix, fov: state.fov, mode: mode || state.mode, accel: state.accel, strategy: state.strategy };
  }
  function pickBandwidth(comb, target) {
    let best = null, bestD = Infinity;
    for (const r of comb) {
      if (r.status !== "ok") continue;
      const d = Math.abs(Math.log(r.bw / target));
      if (d < bestD) { bestD = d; best = r; }
    }
    return best || comb[comb.length - 1];
  }
  function systemOf() {
    return state.system === "custom" ? M.customSystem(state.custom) : M.SYSTEMS[state.system] || M.TERRA_X;
  }
  function compute() {
    HW = systemOf();
    const comb = M.bandwidthComb(params(), HW);
    const combOther = M.bandwidthComb(params(OTHER[state.mode]), HW);
    const sel = pickBandwidth(comb, state.bwTarget);
    const p = Object.assign(params(), { dwell: sel.dwell, te: state.te, pf: state.pf });
    const seq = M.designSequence(p, HW);
    const roOther = M.designReadout(Object.assign({}, p, { mode: OTHER[state.mode] }), HW);
    const bwMin = 1e6 / (state.matrix * HW.dwellMax);
    const bwMax = 1e6 / (state.matrix * HW.dwellMin);
    const absMax = M.absoluteMaxBandwidth(state.fov / state.matrix, HW);
    return { comb, combOther, sel, seq, ro: seq.ro, roOther, bwMin, bwMax, absMax };
  }

  // ---------------------------------------------------------------- controls
  const bwToPos = (bw) => (1000 * Math.log(bw / cur.bwMin)) / Math.log(cur.bwMax / cur.bwMin);
  const posToBw = (pos) => cur.bwMin * Math.pow(cur.bwMax / cur.bwMin, pos / 1000);

  const RANGES = { fov: [100, 300], matrix: [64, 256], teMax: 200 };
  const setField = (id, v) => { const n = $(id); if (document.activeElement !== n) n.value = v; };

  function syncControls() {
    const { ro, seq, sel } = cur;
    setField("te", ms(seq.te, 1));
    setField("fov", state.fov);
    $("fovPhase").value = "100.0";
    setField("matrix", state.matrix);
    setField("bw", fmt(sel.bw, 0));
    $("esOut").value = ms(ro.es, 2);
    $("epiFactor").value = state.matrix;
    $("mode").value = state.mode;
    $("system").value = state.system;
    $("customRows").hidden = state.system !== "custom";
    setField("slewFast", state.custom.slewFast);
    setField("slewNormal", state.custom.slewNormal);
    setField("gmaxIn", state.custom.gMax);
    $("sysName").textContent = `7T ${HW.name}`;
    $("hwTitle").textContent = `Limits used: ${HW.short}`;
    renderHwList();
    $("accel").value = String(state.accel);
    $("pf").value = String(state.pf);
    $("voxBadge").textContent = `Acquisition: ${fmt(ro.dx, 2)}×${fmt(ro.dx, 2)} mm`;

    const th = $("teHint");
    th.textContent = seq.teClamped
      ? `Requested ${fmt(state.te, 1)} ms is below TE min → set to ${ms(seq.teMin, 1)} ms`
      : `Range ${ms(seq.teMin, 1)} … ${RANGES.teMax} ms · fill delay ${ms(seq.fill, 2)} ms`;
    th.classList.toggle("warn", seq.teClamped);
    $("resHint").textContent = `Pixel size Δx = FoV/N = ${fmt(ro.dx, 2)} mm → BWmax = γ̄·Gmax·Δx = ${fmt(cur.absMax, 0)} Hz/Px. ` +
      `Measured lines: ${seq.linesMeasured} (${seq.linesBefore} before k-space centre).`;
    const req = Math.abs(sel.bw - state.bwTarget) > 0.5 ? `Requested ${fmt(state.bwTarget, 0)} → nearest selectable. ` : "";
    $("bwHint").textContent = `${req}Dwell ${fmt(sel.dwell, 1)} µs = ${sel.k} × 200 ns. ▲▼ step to the next selectable value; the strip shows all of them.`;
    $("modeHint").textContent = `${HW.short} · ${modeName(state.mode)}: slew ${HW.slew[state.mode]} T/m/s (${modeName(OTHER[state.mode])}: ${HW.slew[OTHER[state.mode]]}) · Gmax ${HW.gMax} mT/m`;

    const st = ro.status === "ok" ? "" : ` · <span class="bad">${ro.reason}</span>`;
    $("pstatus").innerHTML = `<span>TE <b>${ms(seq.te, 1)}</b> ms</span><span>BW <b>${fmt(ro.bw, 0)}</b> Hz/Px</span>` +
      `<span>ES <b>${ms(ro.es, 2)}</b> ms</span><span>G <b>${fmt(ro.G, 1)}</b> mT/m</span>` +
      `<span>${modeName(state.mode)}</span><span>${HW.short}</span>${st}`;
  }

  // ---- protocol-card tabs and spin boxes
  let activeTab = "sequence";
  function showTab(name) {
    activeTab = name;
    document.querySelectorAll(".ptabs button").forEach((b) => b.setAttribute("aria-selected", b.dataset.tab === name));
    document.querySelectorAll(".ppage").forEach((pg) => pg.classList.toggle("on", pg.dataset.page === name));
    if (name === "sequence" && cur) drawComb();
  }

  const SPINS = {
    te: {
      step(dir) {
        const teNow = cur.seq.te / 1000;
        state.te = Math.min(RANGES.teMax, Math.max(cur.seq.teMin / 1000, +(Math.round(teNow) + dir).toFixed(1)));
        if (dir < 0 && teNow - 1 < cur.seq.teMin / 1000) state.te = cur.seq.teMin / 1000;
      },
      set(v) { state.te = Math.min(RANGES.teMax, v); },
      teOnly: true,
    },
    fov: {
      step(dir) { state.fov = Math.min(RANGES.fov[1], Math.max(RANGES.fov[0], state.fov + dir)); },
      set(v) { state.fov = Math.min(RANGES.fov[1], Math.max(RANGES.fov[0], Math.round(v))); },
    },
    matrix: {
      step(dir) { state.matrix = Math.min(RANGES.matrix[1], Math.max(RANGES.matrix[0], state.matrix + 2 * dir)); },
      set(v) { state.matrix = Math.min(RANGES.matrix[1], Math.max(RANGES.matrix[0], Math.round(v / 2) * 2)); },
    },
    slewFast: {
      step(dir) { this.set(state.custom.slewFast + 10 * dir); },
      set(v) { state.custom.slewFast = Math.min(400, Math.max(50, Math.round(v))); },
    },
    slewNormal: {
      step(dir) { this.set(state.custom.slewNormal + 10 * dir); },
      set(v) { state.custom.slewNormal = Math.min(400, Math.max(50, Math.round(v))); },
    },
    gmaxIn: {
      step(dir) { this.set(state.custom.gMax + dir); },
      set(v) { state.custom.gMax = Math.min(120, Math.max(10, Math.round(v))); },
    },
    bw: {
      step(dir) {
        const okList = cur.comb.filter((r) => r.status === "ok").sort((a, b) => a.bw - b.bw);
        const i = okList.findIndex((r) => r.k === cur.sel.k);
        state.bwTarget = okList[Math.max(0, Math.min(okList.length - 1, i + dir))].bw;
      },
      set(v) { state.bwTarget = Math.max(1, v); },
    },
  };

  function bindSpin(box) {
    const key = box.dataset.spin, spec = SPINS[key], input = box.querySelector("input");
    const apply = () => { if (!spec.teOnly) axisResetPending = true; render(); };
    const commit = () => {
      const v = parseFloat(String(input.value).replace(",", "."));
      if (Number.isFinite(v)) { spec.set(v); apply(); }
      input.blur();
      syncControls();
    };
    input.addEventListener("keydown", (e) => {
      if (e.key === "Enter") { e.preventDefault(); commit(); }
      else if (e.key === "Escape") { input.blur(); syncControls(); }
      else if (e.key === "ArrowUp" || e.key === "ArrowDown") {
        e.preventDefault(); spec.step(e.key === "ArrowUp" ? 1 : -1); apply(); forceSync(input);
      }
    });
    input.addEventListener("blur", () => { if (input.dataset.dirty) { delete input.dataset.dirty; commit(); } });
    input.addEventListener("input", () => { input.dataset.dirty = "1"; });
    input.addEventListener("focus", () => input.select());
    let t1 = null, t2 = null;
    const stop = () => { clearTimeout(t1); clearInterval(t2); t1 = t2 = null; };
    for (const [cls, dir] of [["up", 1], ["dn", -1]]) {
      const btn = box.querySelector("." + cls);
      btn.addEventListener("pointerdown", (e) => {
        e.preventDefault();
        stopDemo();
        spec.step(dir); apply();
        t1 = setTimeout(() => { t2 = setInterval(() => { spec.step(dir); apply(); }, 90); }, 420);
      });
      ["pointerup", "pointerleave", "pointercancel"].forEach((ev) => btn.addEventListener(ev, stop));
    }
  }
  function forceSync(input) { input.blur(); syncControls(); input.focus(); }

  function drawComb() {
    const svg = $("comb");
    clear(svg);
    const w = sizeSvg(svg, 34);
    const x = (bw) => 2 + (bwToPos(bw) / 1000) * (w - 4);
    el("line", { x1: 0, x2: w, y1: 22, y2: 22, stroke: "var(--axis)" }, svg);
    for (const r of cur.comb) {
      const c = r.status === "ok" ? modeColor(state.mode) : r.status === "acoustic" ? "var(--bad)" : "var(--off)";
      el("line", { x1: x(r.bw), x2: x(r.bw), y1: 8, y2: 22, stroke: c, "stroke-width": 1 }, svg);
    }
    const xs = x(cur.sel.bw);
    el("path", { d: `M${xs - 5},2 L${xs + 5},2 L${xs},8 Z`, fill: "var(--ink)" }, svg);
    el("line", { x1: xs, x2: xs, y1: 6, y2: 26, stroke: "var(--ink)", "stroke-width": 2 }, svg);
    el("text", { x: 2, y: 33, "font-size": 9, fill: "var(--muted)" }, svg, `${fmt(cur.bwMin, 0)}`);
    el("text", { x: w - 2, y: 33, "font-size": 9, fill: "var(--muted)", "text-anchor": "end" }, svg, `${fmt(cur.bwMax, 0)} Hz/Px (log)`);
    svg.onmousemove = (e) => {
      const r = nearestByX(e, svg, w, (rr) => x(rr.bw));
      if (r) showTip(pointTip(r), e);
    };
    svg.onmouseleave = hideTip;
    svg.onclick = (e) => {
      const r = nearestByX(e, svg, w, (rr) => x(rr.bw));
      if (r) selectComb(r);
    };
  }
  function nearestByX(e, svg, w, xf) {
    const rect = svg.getBoundingClientRect();
    const px = ((e.clientX - rect.left) / rect.width) * w;
    let best = null, bd = Infinity;
    for (const r of cur.comb) { const d = Math.abs(xf(r) - px); if (d < bd) { bd = d; best = r; } }
    return bd < 12 ? best : null;
  }
  function selectComb(r) {
    if (r.status !== "ok") return;
    state.bwTarget = r.bw;
    axisResetPending = true;
    render();
  }
  function stepBandwidth(dir) {
    const okList = cur.comb.filter((r) => r.status === "ok").sort((a, b) => a.bw - b.bw);
    const i = okList.findIndex((r) => r.k === cur.sel.k);
    const j = Math.max(0, Math.min(okList.length - 1, i + dir));
    state.bwTarget = okList[j].bw;
    axisResetPending = true;
    render();
  }

  function pointTip(r) {
    const head = `<b>${fmt(r.bw, 0)} Hz/Px</b> <span class="muted">(${modeName(r.mode)})</span><br>`;
    const dw = `dwell ${fmt(r.dwell, 1)} µs = ${r.k} × 200 ns · T<sub>ADC</sub> ${ms(r.T, 3)} ms<br>`;
    if (r.status === "gmax") return head + dw + `<b style="color:var(--bad)">Not possible</b>: ${r.reason}`;
    return head + dw +
      `ES ${ms(r.es, 3)} ms · f = ${fmt(r.freq, 0)} Hz<br>` +
      `G<sub>read</sub> ${fmt(r.G, 1)} mT/m · ramp sampling ${fmt(r.rampFraction * 100, 0)} %<br>` +
      (r.status === "ok" ? `<span class="muted">${r.gmaxLimited ? "Gmax-limited: gap > blip, ES grows" : "blip-limited: gap = blip"}</span>`
        : `<b style="color:var(--bad)">Blocked</b>: ${r.reason}`);
  }

  // ---------------------------------------------------------------- stats
  let lastStats = {};
  function drawStats() {
    const { ro, seq } = cur;
    const items = [
      ["te", "TE", ms(seq.te, 1), "ms", `min ${ms(seq.teMin, 1)} ms`],
      ["bw", "Bandwidth", fmt(ro.bw, 0), "Hz/Px", `dwell ${fmt(ro.dwell, 1)} µs (${cur.sel.k}×200 ns)`],
      ["tadc", "ADC duration", ms(ro.T, 3), "ms", "= 1 / BW"],
      ["es", "Echo spacing", ms(ro.es, 3), "ms", `= T_ADC + ${fmt(ro.gap, 0)} µs gap`],
      ["g", "G read", fmt(ro.G, 1), "mT/m", `Gmax ${HW.gMax} · ${fmt((ro.G / HW.gMax) * 100, 0)} %`],
      ["rs", "Ramp sampled", fmt(ro.rampFraction * 100, 0), "%", ro.gmaxLimited ? "reduced (Gmax)" : "of the ADC"],
      ["f", "Acoustic f", fmt(ro.freq, 0), "Hz", "= 1 / (2·ES)"],
      ["etl", "Echo train", ms(seq.tTrain, 1), "ms", `${seq.linesMeasured} lines`],
    ];
    const box = $("stats");
    box.innerHTML = "";
    for (const [key, k, v, u, s] of items) {
      const d = document.createElement("div");
      d.className = "stat";
      if (lastStats[key] !== undefined && lastStats[key] !== v) d.classList.add("flash");
      d.innerHTML = `<div class="k">${k}</div><div class="v">${v}<small>${u}</small></div><div class="s">${s}</div>`;
      box.appendChild(d);
      lastStats[key] = v;
    }
  }

  // ---------------------------------------------------------------- sequence diagram
  function lobePts(t0, ro, sign) {
    return [[t0, 0], [t0 + ro.ramp, sign * ro.G], [t0 + ro.ramp + ro.flat, sign * ro.G], [t0 + ro.es, 0]];
  }
  function trapPts(t0, lobe, sign) {
    return [[t0, 0], [t0 + lobe.ramp, sign * lobe.amp], [t0 + lobe.ramp + lobe.flat, sign * lobe.amp], [t0 + lobe.total, 0]];
  }

  function drawSequence() {
    const svg = $("seq");
    clear(svg);
    const { seq, ro } = cur;
    const rows = [
      { key: "RF", h: 44 }, { key: "Gs", h: 46 }, { key: "Gp", h: 46 }, { key: "Gr", h: 70 }, { key: "ADC", h: 22 },
    ];
    const top = 40, gapY = 8, L = 46, R = 14;
    let y = top;
    for (const r of rows) { r.y0 = y; r.mid = y + r.h / 2; y += r.h + gapY; }
    const H = y + 30;
    const W = sizeSvg(svg, H);

    const need = seq.tEnd * 1.04;
    if (axisResetPending || need > seqAxisEnd) {
      const step = need > 100000 ? 20000 : need > 40000 ? 10000 : 5000;
      seqAxisEnd = Math.ceil(need / step) * step;
      axisResetPending = false;
    }
    const xt = (t) => L + (t / seqAxisEnd) * (W - L - R);
    const gScale = (row) => (g) => row.mid - (g / 45) * (row.h / 2);

    // time axis
    const ticks = niceTicks(0, seqAxisEnd / 1000, 8);
    for (const tk of ticks) {
      const xx = xt(tk * 1000);
      el("line", { x1: xx, x2: xx, y1: top - 4, y2: y - gapY, stroke: "var(--grid)" }, svg);
      el("text", { x: xx, y: y + 8, "font-size": 11, fill: "var(--muted)", "text-anchor": "middle" }, svg, tk);
    }
    el("text", { x: W - R, y: y + 22, "font-size": 11, fill: "var(--muted)", "text-anchor": "end" }, svg, "time [ms]");

    // fill delay
    if (seq.fill > 1) {
      el("rect", { x: xt(seq.tPrepEnd), y: top - 4, width: Math.max(1, xt(seq.tPrepEnd + seq.fill) - xt(seq.tPrepEnd)), height: y - gapY - top + 4, fill: "var(--fill)" }, svg);
      el("text", { x: (xt(seq.tPrepEnd) + xt(seq.tPrepEnd + seq.fill)) / 2, y: rows[4].mid + 4, "font-size": 11, fill: "var(--ink2)", "text-anchor": "middle" }, svg,
        xt(seq.tPrepEnd + seq.fill) - xt(seq.tPrepEnd) > 90 ? `fill delay ${ms(seq.fill, 1)} ms` : "");
    }

    // row baselines + labels
    for (const r of rows) {
      el("line", { x1: L, x2: W - R, y1: r.mid, y2: r.mid, stroke: "var(--axis)" }, svg);
      el("text", { x: L - 8, y: r.mid + 4, "font-size": 12, "font-weight": 600, fill: "var(--ink2)", "text-anchor": "end" }, svg, r.key);
    }
    const [rRF, rGs, rGp, rGr, rADC] = rows;

    // RF: sinc envelope
    const rfPts = [];
    const t0 = seq.ssRamp;
    for (let i = 0; i <= 120; i++) {
      const u = (i / 120) * 2 - 1;             // -1..1
      const z = u * 3;                         // 3 zero crossings per side
      const s = z === 0 ? 1 : Math.sin(Math.PI * z) / (Math.PI * z);
      const win = 0.5 * (1 + Math.cos(Math.PI * u));
      rfPts.push([xt(t0 + ((u + 1) / 2) * seq.tRF), rRF.mid - s * win * (rRF.h / 2 - 2)]);
    }
    polyline(rfPts, { stroke: "var(--ink)", "stroke-width": 1.5 }, svg);

    // Gs
    const gs = gScale(rGs);
    const ssLobe = { ramp: seq.ssRamp, flat: seq.tRF, amp: seq.gSS, total: 2 * seq.ssRamp + seq.tRF };
    const gsPts = trapPts(0, ssLobe, 1).concat(trapPts(seq.tExcEnd, seq.ssReph, -1));
    polyline(gsPts.map(([t, g]) => [xt(t), gs(g)]), { stroke: "var(--gs)", "stroke-width": 1.5 }, svg);

    // Gr: prephaser, navigators, train
    const gr = gScale(rGr);
    let grPts = trapPts(seq.tExcEnd, seq.roPre, -1);
    grPts.push([seq.tNavStart, 0]);
    let sign = 1;
    for (let i = 0; i < seq.nNav; i++) { grPts = grPts.concat(lobePts(seq.tNavStart + i * ro.es, ro, sign)); sign = -sign; }
    for (let i = 0; i < seq.linesMeasured; i++) { grPts = grPts.concat(lobePts(seq.tTrainStart + i * ro.es, ro, sign)); sign = -sign; }
    polyline(grPts.map(([t, g]) => [xt(t), gr(g)]), { stroke: modeColor(state.mode), "stroke-width": 1.25, "stroke-linejoin": "round" }, svg);

    // Gp: prephaser + blips
    const gp = gScale(rGp);
    let gpPts = trapPts(seq.tPEStart, seq.pePre, -1);
    for (let i = 1; i < seq.linesMeasured; i++) {
      const tc = seq.tTrainStart + i * ro.es;
      gpPts.push([tc - ro.blipRamp, 0], [tc, ro.blipAmp], [tc + ro.blipRamp, 0]);
    }
    polyline(gpPts.map(([t, g]) => [xt(t), gp(g)]), { stroke: "var(--gp)", "stroke-width": 1.25 }, svg);

    // ADC
    const adcRect = (ts) => el("rect", { x: xt(ts), y: rADC.y0 + 3, width: Math.max(0.8, xt(ts + ro.T) - xt(ts)), height: rADC.h - 6, fill: "var(--adc)", rx: 1 }, svg);
    for (let i = 0; i < seq.nNav; i++) adcRect(seq.tNavStart + i * ro.es + ro.adcStart);
    for (let i = 0; i < seq.linesMeasured; i++) adcRect(seq.tTrainStart + i * ro.es + ro.adcStart);

    // TE marker
    const xe = xt(seq.tExcCentre), xk = xt(seq.tExcCentre + seq.te);
    const yT = top - 18;
    for (const xx of [xe, xk]) el("line", { x1: xx, x2: xx, y1: yT, y2: y - gapY, stroke: "var(--ink2)", "stroke-dasharray": "3 3" }, svg);
    el("line", { x1: xe, x2: xk, y1: yT, y2: yT, stroke: "var(--ink)", "stroke-width": 1.5, "marker-end": "url(#arrow)", "marker-start": "url(#arrow)" }, svg);
    const defs = el("defs", {}, svg);
    const mk = el("marker", { id: "arrow", viewBox: "0 0 10 10", refX: 9, refY: 5, markerWidth: 7, markerHeight: 7, orient: "auto-start-reverse" }, defs);
    el("path", { d: "M0,0 L10,5 L0,10 z", fill: "var(--ink)" }, mk);
    el("rect", { x: (xe + xk) / 2 - 44, y: yT - 13, width: 88, height: 15, fill: "var(--surface)" }, svg);
    el("text", { x: (xe + xk) / 2, y: yT - 2, "font-size": 12, "font-weight": 600, fill: "var(--ink)", "text-anchor": "middle" }, svg, `TE ${ms(seq.te, 1)} ms`);

    // readout train bracket
    const xa = xt(seq.tNavStart), xb = xt(seq.tEnd);
    el("text", { x: (xa + xb) / 2, y: rGr.y0 - 2, "font-size": 11, fill: "var(--ink2)", "text-anchor": "middle" }, svg,
      `EPI readout: ${seq.nNav} nav + ${seq.linesMeasured} lines × ES ${ms(ro.es, 2)} ms`);

    $("seqNote").textContent = `Time axis is held while you change TE, so the shift is visible. Gradient rows: ±45 mT/m.`;
  }

  // ---------------------------------------------------------------- readout zoom
  function drawZoom() {
    const svg = $("zoom");
    clear(svg);
    const ro = cur.ro, rOther = cur.roOther;
    const compact = (svg.clientWidth || svg.parentNode.clientWidth || 800) < 560;
    const H = compact ? 348 : 330, L = compact ? 44 : 56, R = compact ? 10 : 70, T = 40;
    const plotB = 236, adcY = 258, adcH = 18;
    const W = sizeSvg(svg, H);
    const span = compact
      ? Math.max(1400, 2.2 * Math.max(ro.es, state.ghost ? rOther.es : 0))
      : Math.max(3000, 2.5 * ro.es, state.ghost ? 2.5 * rOther.es : 0);
    const xt = (t) => L + ((t + span / 2) / span) * (W - L - R);
    const gMaxAx = 48;
    const yg = (g) => T + ((gMaxAx - g) / (2 * gMaxAx)) * (plotB - T);

    // grid
    for (const g of [-40, -20, 0, 20, 40]) {
      el("line", { x1: L, x2: W - R, y1: yg(g), y2: yg(g), stroke: g === 0 ? "var(--axis)" : "var(--grid)" }, svg);
      el("text", { x: L - 6, y: yg(g) + 4, "font-size": 11, fill: "var(--muted)", "text-anchor": "end" }, svg, g);
    }
    const ax = compact ? 10 : 14;
    el("text", { x: ax, y: (T + plotB) / 2, "font-size": 11, fill: "var(--muted)", transform: `rotate(-90 ${ax} ${(T + plotB) / 2})`, "text-anchor": "middle" }, svg, "gradient [mT/m]");
    for (const s of [1, -1]) {
      el("line", { x1: L, x2: W - R, y1: yg(s * HW.gMax), y2: yg(s * HW.gMax), stroke: "var(--bad)", "stroke-dasharray": "5 4", "stroke-width": 1 }, svg);
    }
    if (compact) el("text", { x: W - R, y: yg(HW.gMax) - 4, "font-size": 10.5, fill: "var(--bad)", "text-anchor": "end" }, svg, `Gmax ${HW.gMax}`);
    else el("text", { x: W - R + 4, y: yg(HW.gMax) + 4, "font-size": 11, fill: "var(--bad)" }, svg, `Gmax ${HW.gMax}`);

    // time ticks (relative to centre echo, ms)
    for (const tk of niceTicks(-span / 2000, span / 2000, compact ? 5 : 8)) {
      const xx = xt(tk * 1000);
      el("line", { x1: xx, x2: xx, y1: adcY + adcH + 2, y2: adcY + adcH + 6, stroke: "var(--axis)" }, svg);
      el("text", { x: xx, y: adcY + adcH + 18, "font-size": 11, fill: "var(--muted)", "text-anchor": "middle" }, svg, tk);
    }
    el("text", { x: W - R, y: adcY + adcH + 32, "font-size": 11, fill: "var(--muted)", "text-anchor": "end" }, svg, compact ? "time [ms], 0 = k-space centre" : "time relative to k-space-centre echo [ms]");

    const clip = el("clipPath", { id: "zclip" }, el("defs", {}, svg));
    el("rect", { x: L, y: 0, width: W - L - R, height: H }, clip);
    const g = el("g", { "clip-path": "url(#zclip)" }, svg);

    function train(r, nSide) {
      const pts = [];
      for (let j = -nSide; j <= nSide; j++) {
        const s = j % 2 === 0 ? 1 : -1;
        lobePts(j * r.es - r.es / 2, r, s).forEach((p) => pts.push(p));
      }
      return pts;
    }
    const nSide = Math.ceil(span / ro.es / 2) + 1;

    // ghost: other gradient mode
    if (state.ghost) {
      const nO = Math.ceil(span / rOther.es / 2) + 1;
      polyline(train(rOther, nO).map(([t, v]) => [xt(t), yg(v)]), { stroke: modeColor(rOther.mode), "stroke-width": 1.5, "stroke-dasharray": "4 3", opacity: 0.8 }, g);
    }

    // ramp-sampled region shading for every echo
    for (let j = -nSide; j <= nSide; j++) {
      const s = j % 2 === 0 ? 1 : -1;
      const c = j * ro.es;
      const lobeStart = c - ro.es / 2;
      if (ro.adcOff < 0) {
        const a0 = lobeStart + ro.adcStart, a1 = lobeStart + ro.ramp;
        const b0 = lobeStart + ro.ramp + ro.flat, b1 = b0 - ro.adcOff;
        const gA = (s * ro.G * ro.adcStart) / ro.ramp;
        el("path", { d: `M${xt(a0)},${yg(0)} L${xt(a0)},${yg(gA)} L${xt(a1)},${yg(s * ro.G)} L${xt(a1)},${yg(0)} Z`, fill: modeColor(state.mode), opacity: 0.22 }, g);
        el("path", { d: `M${xt(b0)},${yg(0)} L${xt(b0)},${yg(s * ro.G)} L${xt(b1)},${yg(gA)} L${xt(b1)},${yg(0)} Z`, fill: modeColor(state.mode), opacity: 0.22 }, g);
      }
      el("path", { d: `M${xt(c - ro.T / 2)},${yg(0)} L${xt(c + ro.T / 2)},${yg(0)}`, stroke: "none" }, g);
    }

    // readout + blips (current mode)
    polyline(train(ro, nSide).map(([t, v]) => [xt(t), yg(v)]), { stroke: modeColor(state.mode), "stroke-width": 2.2, "stroke-linejoin": "round" }, g);
    const bl = [];
    for (let j = -nSide; j < nSide; j++) {
      const tc = j * ro.es + ro.es / 2;
      bl.push([tc - ro.blipRamp, 0], [tc, ro.blipAmp], [tc + ro.blipRamp, 0]);
    }
    polyline(bl.map(([t, v]) => [xt(t), yg(v)]), { stroke: "var(--gp)", "stroke-width": 2 }, g);

    // ADC bars + sample ticks on the centre echo
    for (let j = -nSide; j <= nSide; j++) {
      const c = j * ro.es;
      el("rect", { x: xt(c - ro.T / 2), y: adcY, width: xt(c + ro.T / 2) - xt(c - ro.T / 2), height: adcH, fill: "var(--adc)", rx: 2, opacity: j === 0 ? 1 : 0.55 }, g);
    }
    const pxPerSample = (xt(ro.dwell) - xt(0));
    if (pxPerSample > 1.6) {
      for (let i = 0; i <= ro.matrix; i++) {
        const xx = xt(-ro.T / 2 + i * ro.dwell);
        el("line", { x1: xx, x2: xx, y1: adcY + 3, y2: adcY + adcH - 3, stroke: "var(--surface)", "stroke-width": 0.8 }, g);
      }
    }
    el("text", { x: L - 6, y: adcY + 13, "font-size": 12, "font-weight": 600, fill: "var(--ink2)", "text-anchor": "end" }, svg, "ADC");

    // annotations on the centre echo
    const ann = el("g", {}, svg);
    const yES = T - 16;
    bracket(ann, xt(-ro.es / 2), xt(ro.es / 2), yES, `echo spacing ${ms(ro.es, 3)} ms`, "var(--ink)");
    bracket(ann, xt(-ro.T / 2), xt(ro.T / 2), adcY - 6, `T_ADC = 1/BW = ${ms(ro.T, 3)} ms`, "var(--ink2)", true);
    // gap
    const xg0 = xt(ro.es / 2 - ro.gap / 2), xg1 = xt(ro.es / 2 + ro.gap / 2);
    el("text", { x: (xg0 + xg1) / 2, y: yg(-HW.gMax) - 6, "font-size": 11, fill: "var(--gp)", "text-anchor": "middle" }, ann,
      `ADC off ${fmt(ro.gap, 0)} µs`);
    el("text", { x: (xg0 + xg1) / 2, y: yg(-HW.gMax) + 8, "font-size": 10, fill: "var(--muted)", "text-anchor": "middle" }, ann,
      ro.gmaxLimited ? `(blip needs ${fmt(2 * ro.blipMinRamp, 0)} µs)` : "= blip");
    // amplitude label
    el("text", { x: xt(0), y: yg(ro.G) - 6, "font-size": 12, "font-weight": 600, fill: "var(--ink)", "text-anchor": "middle" }, ann, `${fmt(ro.G, 1)} mT/m`);
    // slew
    const xr = xt(-ro.es / 2 + ro.ramp / 2);
    el("text", { x: xr - 6, y: yg(ro.G / 2), "font-size": 11, fill: "var(--ink2)", "text-anchor": "end" }, ann, `${fmt(ro.slewUsed, 0)} T/m/s`);
    if (ro.adcOff < 0) {
      el("text", { x: xt(ro.T / 2) + 4, y: yg(ro.G * 0.35), "font-size": 11, fill: "var(--ink2)" }, ann, `ramp sampled ${fmt(ro.rampFraction * 100, 0)} %`);
    }

    // legend
    const lg = el("g", { transform: `translate(${compact ? 8 : L},${adcY + adcH + (compact ? 50 : 34)})` }, svg);
    let lx = 0, ly = 0;
    const room = W - (compact ? 16 : L + R);
    const place = (wItem) => { if (lx > 0 && lx + wItem > room) { lx = 0; ly += 16; } };
    const item = (color, label, dash) => {
      const wItem = 30 + label.length * 6.2;
      place(wItem);
      el("line", { x1: lx, x2: lx + 18, y1: ly - 4, y2: ly - 4, stroke: color, "stroke-width": 2.2, "stroke-dasharray": dash || null }, lg);
      const t = el("text", { x: lx + 23, y: ly, "font-size": 11, fill: "var(--ink2)" }, lg, label);
      lx += wItem;
      return t;
    };
    item(modeColor(state.mode), `Gr (${modeName(state.mode)})`);
    item("var(--gp)", "Gp blips");
    if (state.ghost) item(modeColor(rOther.mode), `Gr ${modeName(rOther.mode)} (ghost${rOther.status === "gmax" ? ", not possible" : ""})`, "4 3");
    place(44);
    el("rect", { x: lx, y: ly - 10, width: 14, height: 9, fill: "var(--adc)", rx: 2 }, lg);
    el("text", { x: lx + 19, y: ly, "font-size": 11, fill: "var(--ink2)" }, lg, "ADC");
  }

  function bracket(parent, x0, x1, y, label, color, below) {
    const d = below ? 4 : -4;
    el("path", { d: `M${x0},${y - d} L${x0},${y} L${x1},${y} L${x1},${y - d}`, stroke: color, fill: "none", "stroke-width": 1.2 }, parent);
    const tx = (x0 + x1) / 2;
    const w = label.length * 6.3 + 8;
    el("rect", { x: tx - w / 2, y: y - 14 + (below ? 0 : 0), width: w, height: 13, fill: "var(--surface)" }, parent);
    el("text", { x: tx, y: y - 4, "font-size": 11, fill: color, "text-anchor": "middle" }, parent, label);
  }

  // ---------------------------------------------------------------- BW charts
  function bwAxis(W, L, R) {
    const xMax = Math.min(cur.bwMax, Math.max(cur.absMax * 1.25, cur.sel.bw * 1.1));
    const xMin = 0;
    const xb = (bw) => L + ((bw - xMin) / (xMax - xMin)) * (W - L - R);
    return { xMin, xMax, xb };
  }

  function drawLegendES() {
    const box = $("legendES");
    const c = modeColor(state.mode);
    const sw = (inner) => `<svg width="14" height="14" viewBox="-7 -7 14 14">${inner}</svg>`;
    box.innerHTML =
      `<span>${sw(`<circle r="4" fill="${c}"/>`)}selectable (${modeName(state.mode)})</span>` +
      `<span>${sw(`<circle r="3.5" fill="none" stroke="var(--bad)" stroke-width="1.5"/>`)}blocked: acoustic resonance</span>` +
      `<span>${sw(`<path d="M-4,-4 L4,4 M4,-4 L-4,4" stroke="var(--off)" stroke-width="1.5"/>`)}not possible: needs &gt; Gmax</span>` +
      `<span>${sw(`<rect x="-6" y="-5" width="12" height="10" fill="var(--band)"/>`)}forbidden echo spacing</span>` +
      (state.ghost ? `<span>${sw(`<circle r="2.5" fill="${modeColor(OTHER[state.mode])}" opacity="0.6"/>`)}${modeName(OTHER[state.mode])} mode</span>` : "");
  }

  function drawESChart() {
    const svg = $("esChart");
    clear(svg);
    const compact = (svg.clientWidth || svg.parentNode.clientWidth || 800) < 560;
    const H = compact ? 250 : 270, L = compact ? 44 : 56, R = compact ? 10 : 110, T = 14, B = 40;
    const W = sizeSvg(svg, H);
    const { xb, xMin, xMax } = bwAxis(W, L, R);
    const nX = compact ? 4 : 8, ax = compact ? 10 : 14;
    const yMaxMs = Math.max(1.6, (cur.ro.es / 1000) * 1.25);
    const ye = (es) => T + (1 - es / 1000 / yMaxMs) * (H - T - B);

    // forbidden ES bands
    for (const b of M.forbiddenEchoSpacings(HW)) {
      if (b.esMin / 1000 > yMaxMs) continue;
      const y0 = ye(Math.min(b.esMax, yMaxMs * 1000)), y1 = ye(b.esMin);
      el("rect", { x: L, y: y0, width: W - L - R, height: y1 - y0, fill: "var(--band)" }, svg);
      if (compact) el("text", { x: L + 4, y: (y0 + y1) / 2 + 4, "font-size": 10, fill: "var(--bad)" }, svg, `${b.f} ± ${b.bw / 2} Hz`);
      else el("text", { x: W - R + 6, y: (y0 + y1) / 2 + 4, "font-size": 10.5, fill: "var(--bad)" }, svg, `${b.f} ± ${b.bw / 2} Hz`);
    }
    // grid & axes
    for (const v of niceTicks(0, yMaxMs, 6)) {
      el("line", { x1: L, x2: W - R, y1: ye(v * 1000), y2: ye(v * 1000), stroke: "var(--grid)" }, svg);
      el("text", { x: L - 6, y: ye(v * 1000) + 4, "font-size": 11, fill: "var(--muted)", "text-anchor": "end" }, svg, v);
    }
    for (const v of niceTicks(xMin, xMax, nX)) {
      el("text", { x: xb(v), y: H - B + 16, "font-size": 11, fill: "var(--muted)", "text-anchor": "middle" }, svg, v);
    }
    el("line", { x1: L, x2: W - R, y1: H - B, y2: H - B, stroke: "var(--axis)" }, svg);
    el("text", { x: ax, y: (T + H - B) / 2, "font-size": 11, fill: "var(--muted)", transform: `rotate(-90 ${ax} ${(T + H - B) / 2})`, "text-anchor": "middle" }, svg, "echo spacing [ms]");
    el("text", { x: W - R, y: H - 4, "font-size": 11, fill: "var(--muted)", "text-anchor": "end" }, svg, "bandwidth [Hz/Px]");

    // absolute Gmax limit
    const xa = xb(cur.absMax);
    el("line", { x1: xa, x2: xa, y1: T, y2: H - B, stroke: "var(--bad)", "stroke-dasharray": "5 4" }, svg);
    const right = xa + 140 > W;
    el("text", { x: right ? xa - 4 : xa + 4, y: T + 10, "font-size": 10.5, fill: "var(--bad)", "text-anchor": right ? "end" : "start" }, svg, `γ̄·Gmax·Δx = ${fmt(cur.absMax, 0)}`);

    // other mode (ghost)
    if (state.ghost) {
      for (const r of cur.combOther) {
        if (r.status !== "ok" || r.bw > xMax || r.es / 1000 > yMaxMs) continue;
        el("circle", { cx: xb(r.bw), cy: ye(r.es), r: 2.2, fill: modeColor(r.mode), opacity: 0.55 }, svg);
      }
    }
    // current mode
    const c = modeColor(state.mode);
    for (const r of cur.comb) {
      if (r.bw > xMax) continue;
      const x = xb(r.bw);
      if (r.status === "gmax") {
        const yy = H - B - 6;
        el("path", { d: `M${x - 3},${yy - 3} L${x + 3},${yy + 3} M${x + 3},${yy - 3} L${x - 3},${yy + 3}`, stroke: "var(--off)", "stroke-width": 1.4 }, svg);
        continue;
      }
      if (r.es / 1000 > yMaxMs) continue;
      if (r.status === "acoustic") el("circle", { cx: x, cy: ye(r.es), r: 3.2, fill: "none", stroke: "var(--bad)", "stroke-width": 1.4 }, svg);
      else el("circle", { cx: x, cy: ye(r.es), r: 3.4, fill: c, stroke: "var(--surface)", "stroke-width": 1 }, svg);
    }
    // selection
    const s = cur.sel;
    el("circle", { cx: xb(s.bw), cy: ye(s.es), r: 7, fill: "none", stroke: "var(--ink)", "stroke-width": 2 }, svg);
    hoverLayer(svg, W, H, L, R, T, B, xb, xMax);
  }

  function drawGChart() {
    const svg = $("gChart");
    clear(svg);
    const compact = (svg.clientWidth || svg.parentNode.clientWidth || 800) < 560;
    const H = compact ? 210 : 230, L = compact ? 44 : 56, R = compact ? 10 : 110, T = 14, B = 40;
    const W = sizeSvg(svg, H);
    const { xb, xMin, xMax } = bwAxis(W, L, R);
    const nX = compact ? 4 : 8, ax = compact ? 10 : 14;
    const yMaxG = Math.max(50, Math.ceil((HW.gMax + 5) / 10) * 10);
    const yg = (g) => T + (1 - g / yMaxG) * (H - T - B);
    for (const v of niceTicks(0, yMaxG, 5)) {
      el("line", { x1: L, x2: W - R, y1: yg(v), y2: yg(v), stroke: v === 0 ? "var(--axis)" : "var(--grid)" }, svg);
      el("text", { x: L - 6, y: yg(v) + 4, "font-size": 11, fill: "var(--muted)", "text-anchor": "end" }, svg, v);
    }
    for (const v of niceTicks(xMin, xMax, nX)) {
      el("text", { x: xb(v), y: H - B + 16, "font-size": 11, fill: "var(--muted)", "text-anchor": "middle" }, svg, v);
    }
    el("text", { x: ax, y: (T + H - B) / 2, "font-size": 11, fill: "var(--muted)", transform: `rotate(-90 ${ax} ${(T + H - B) / 2})`, "text-anchor": "middle" }, svg, "readout amplitude [mT/m]");
    el("text", { x: W - R, y: H - 4, "font-size": 11, fill: "var(--muted)", "text-anchor": "end" }, svg, "bandwidth [Hz/Px]");
    el("line", { x1: L, x2: W - R, y1: yg(HW.gMax), y2: yg(HW.gMax), stroke: "var(--bad)", "stroke-dasharray": "5 4" }, svg);
    if (compact) el("text", { x: L + 4, y: yg(HW.gMax) - 4, "font-size": 10.5, fill: "var(--bad)" }, svg, `Gmax ${HW.gMax} mT/m`);
    else el("text", { x: W - R + 6, y: yg(HW.gMax) + 4, "font-size": 10.5, fill: "var(--bad)" }, svg, `Gmax ${HW.gMax} mT/m`);
    const xa = xb(cur.absMax);
    el("line", { x1: xa, x2: xa, y1: T, y2: H - B, stroke: "var(--bad)", "stroke-dasharray": "5 4" }, svg);

    const series = [[state.mode, cur.comb]];
    if (state.ghost) series.unshift([OTHER[state.mode], cur.combOther]);
    for (const [mode, comb] of series) {
      const pts = comb.filter((r) => r.status !== "gmax" && r.bw <= xMax).sort((a, b) => a.bw - b.bw);
      if (!pts.length) continue;
      const main = mode === state.mode;
      polyline(pts.map((r) => [xb(r.bw), yg(r.G)]), { stroke: modeColor(mode), "stroke-width": main ? 2 : 1.5, opacity: main ? 1 : 0.7, "stroke-linejoin": "round" }, svg);
      const last = pts[pts.length - 1];
      if (compact) el("text", { x: xb(last.bw) - 6, y: yg(last.G) + (main ? 16 : 30), "font-size": 11, "font-weight": main ? 600 : 400, fill: "var(--ink2)", "text-anchor": "end" }, svg, modeName(mode));
      else el("text", { x: Math.min(W - R + 6, xb(last.bw) + 6), y: yg(last.G) + (main ? -6 : 12), "font-size": 11, "font-weight": main ? 600 : 400, fill: "var(--ink2)" }, svg, modeName(mode));
    }
    const s = cur.sel;
    el("circle", { cx: xb(s.bw), cy: yg(s.G), r: 6, fill: "none", stroke: "var(--ink)", "stroke-width": 2 }, svg);
    hoverLayer(svg, W, H, L, R, T, B, xb, xMax);
  }

  function hoverLayer(svg, W, H, L, R, T, B, xb, xMax) {
    const cross = el("line", { y1: T, y2: H - B, stroke: "var(--ink2)", "stroke-width": 1, opacity: 0 }, svg);
    const hit = el("rect", { x: L, y: T, width: W - L - R, height: H - T - B, fill: "transparent", style: "cursor:pointer" }, svg);
    const find = (e) => {
      const rect = svg.getBoundingClientRect();
      const px = ((e.clientX - rect.left) / rect.width) * W;
      let best = null, bd = Infinity;
      for (const r of cur.comb) {
        if (r.bw > xMax) continue;
        const d = Math.abs(xb(r.bw) - px);
        if (d < bd) { bd = d; best = r; }
      }
      return bd < 14 ? best : null;
    };
    hit.addEventListener("mousemove", (e) => {
      const r = find(e);
      if (!r) { cross.setAttribute("opacity", 0); hideTip(); return; }
      cross.setAttribute("x1", xb(r.bw)); cross.setAttribute("x2", xb(r.bw)); cross.setAttribute("opacity", 0.5);
      let html = pointTip(r);
      if (state.ghost) {
        const o = cur.combOther.find((q) => q.k === r.k);
        if (o) html += `<br><span class="muted">${modeName(o.mode)}: ${o.status === "gmax" ? "needs > Gmax" : `ES ${ms(o.es, 3)} ms, G ${fmt(o.G, 1)} mT/m${o.status === "acoustic" ? " (acoustic)" : ""}`}</span>`;
      }
      showTip(html, e);
    });
    hit.addEventListener("mouseleave", () => { cross.setAttribute("opacity", 0); hideTip(); });
    hit.addEventListener("click", (e) => { const r = find(e); if (r) selectComb(r); });
  }

  // ---------------------------------------------------------------- lessons
  const LESSONS = [
    {
      id: "te",
      tab: "routine",
      title: "Does a longer TE slow down the readout?",
      myth: "<b>Myth:</b> increasing TE stretches the EPI readout (longer echo spacing, lower bandwidth).",
      truth: "<b>Truth:</b> the readout is identical: same ES, ADC, amplitude and blips. The sequence only inserts a " +
        "<i>fill delay</i> (dead time) between excitation and readout. Watch the yellow block grow while the stats " +
        "for ES, BW and G stay put.",
      demo() {
        const r = cur.seq;
        const t0 = Math.ceil(r.teMin / 100) / 10;
        animate([...Array(31).keys()].map((i) => ({ te: +(t0 + i * 1.0).toFixed(1) })), 90);
      },
    },
    {
      id: "es",
      tab: "sequence",
      title: "Is the echo spacing simply 1/bandwidth?",
      myth: "<b>Myth:</b> bandwidth and echo spacing are the same thing (ES = 1/BW).",
      truth: "<b>Truth:</b> 1/BW is only the ADC duration. ES = T<sub>ADC</sub> + the ADC-off gap in which the blip is played. " +
        "Because the ADC also samples the ramps, ES is <i>shorter</i> than ramps + flat top would suggest, and it depends on " +
        "the slew rate, the blip (FOV, iPAT) and Gmax, not on BW alone.",
      demo() {
        const ok = okSorted().filter((r) => r.bw >= 900 && !r.gmaxLimited);
        const pick = ok.filter((_, i) => i % Math.max(1, Math.floor(ok.length / 14)) === 0);
        animate(pick.map((r) => ({ bwTarget: r.bw })), 450);
      },
    },
    {
      id: "gmax",
      tab: "sequence",
      title: "Does higher bandwidth always shorten the echo spacing?",
      myth: "<b>Myth:</b> you can always push the bandwidth up to get a shorter echo spacing.",
      truth: "<b>Truth:</b> higher BW needs more amplitude (and more ramp sampling). Once the amplitude hits Gmax (42 mT/m for EPI on the Terra), " +
        "the sequence has to sample less ramp: the ADC-off gap grows and ES gets <i>longer</i> again. The hard limit is " +
        "BW<sub>max</sub> = γ̄·Gmax·Δx, where the ADC sits only on the flat top.",
      demo() {
        const ok = okSorted().filter((r) => r.bw >= cur.absMax * 0.55);
        animate(ok.map((r) => ({ bwTarget: r.bw })), 500);
      },
    },
    {
      id: "sparse",
      tab: "sequence",
      title: "Can I choose any bandwidth I like?",
      myth: "<b>Myth:</b> the gaps in the bandwidth list come only from forbidden acoustic frequencies.",
      truth: "<b>Truth:</b> the pixel dwell time must be an integer multiple of 200 ns, so BW = 1/(N·k·200 ns). At high BW " +
        "neighbouring k values are far apart (sparse); at low BW they are dense. On top of that, echo spacings whose " +
        "f = 1/(2·ES) hits a resonance (1100/550/367 Hz) are blocked, and anything above Gmax is impossible. " +
        "Hover the tick strip under the BW slider.",
      demo() {
        const ok = okSorted();
        const top = ok.slice(-10);
        animate(top.map((r) => ({ bwTarget: r.bw })), 600);
      },
    },
    {
      id: "mode",
      tab: "sequence",
      title: "Is “Normal” gradient mode just weaker gradients?",
      myth: "<b>Myth:</b> switching to Normal makes the gradients weaker; Fast makes them stronger.",
      truth: "<b>Truth:</b> Gmax is the same in both modes; only the slew rate differs (Terra.X W60: 250 vs 200 T/m/s; Terra XR: 200 vs 160 T/m/s). With a slower slew the " +
        "ramps carry less area, so for the <i>same</i> bandwidth Normal needs a <i>higher</i> amplitude, and blips and ES get " +
        "longer. Fast mode therefore uses a lower peak amplitude for the same readout. The dashed ghost shows the other mode.",
      demo() {
        const seqs = [];
        for (let i = 0; i < 6; i++) seqs.push({ mode: i % 2 ? "FAST" : "NORMAL" });
        animate(seqs, 1300);
      },
    },
  ];

  function okSorted() { return cur.comb.filter((r) => r.status === "ok").sort((a, b) => a.bw - b.bw); }

  function animate(steps, dt) {
    stopDemo();
    let i = 0;
    const tick = () => {
      if (i >= steps.length) { stopDemo(); return; }
      const s = steps[i++];
      const teOnly = Object.keys(s).every((k) => k === "te");
      Object.assign(state, s);
      if (!teOnly) axisResetPending = true;
      render(true);
    };
    tick();
    demoTimer = setInterval(tick, dt);
  }
  function stopDemo() { if (demoTimer) clearInterval(demoTimer); demoTimer = null; }

  function buildLessons() {
    const box = $("lessons");
    for (const l of LESSONS) {
      const d = document.createElement("div");
      d.className = "lesson";
      d.innerHTML = `<h3>${l.title}</h3><div class="myth">${l.myth}</div><div class="truth">${l.truth}</div>` +
        `<div class="btns"><button type="button" data-a="show">Show me</button><button type="button" data-a="reveal">Reveal answer</button></div>`;
      d.querySelector('[data-a="show"]').onclick = () => {
        document.querySelectorAll(".lesson").forEach((x) => x.classList.remove("active"));
        d.classList.add("active", "open");
        activeLesson = l.id;
        showTab(l.tab);
        l.demo();
        document.querySelector(".stats").scrollIntoView({ behavior: "smooth", block: "start" });
      };
      d.querySelector('[data-a="reveal"]').onclick = () => d.classList.toggle("open");
      box.appendChild(d);
    }
  }

  // ---------------------------------------------------------------- render
  function render(fromDemo) {
    if (!fromDemo) stopDemo();
    cur = compute();
    syncControls();
    drawComb();
    drawStats();
    drawSequence();
    drawZoom();
    drawLegendES();
    drawESChart();
    drawGChart();
  }

  function bind() {
    document.querySelectorAll(".spin[data-spin]").forEach(bindSpin);
    document.querySelectorAll(".ptabs button").forEach((b) => (b.onclick = () => showTab(b.dataset.tab)));
    $("system").onchange = (e) => {
      if (e.target.value === "custom" && state.system !== "custom") {
        const base = systemOf();
        state.custom = { slewFast: base.slew.FAST, slewNormal: base.slew.NORMAL, gMax: base.gMax };
      }
      state.system = e.target.value; axisResetPending = true; render();
    };
    $("mode").onchange = (e) => { state.mode = e.target.value; axisResetPending = true; render(); };
    $("accel").onchange = (e) => { state.accel = +e.target.value; axisResetPending = true; render(); };
    $("pf").onchange = (e) => { state.pf = +e.target.value; axisResetPending = true; render(); };
    $("themeBtn").onclick = () => {
      const rootEl = document.documentElement;
      const dark = rootEl.dataset.theme ? rootEl.dataset.theme === "dark" : matchMedia("(prefers-color-scheme: dark)").matches;
      rootEl.dataset.theme = dark ? "light" : "dark";
      render();
    };
    let rt;
    window.addEventListener("resize", () => { clearTimeout(rt); rt = setTimeout(() => render(true), 120); });

    const bands = M.forbiddenEchoSpacings(HW);
    $("bandText").textContent = bands.map((b) => `${b.f} ± ${b.bw / 2} Hz → ES ${ms(b.esMin, 2)}–${ms(b.esMax, 2)} ms`).join("; ");

  }

  function renderHwList() {
    const bands = M.forbiddenEchoSpacings(HW);
    $("hwList").innerHTML = [
      `Gmax ${HW.gMax} mT/m (Fast and Normal)`,
      `Slew Fast ${HW.slew.FAST} T/m/s, Normal ${HW.slew.NORMAL} T/m/s`,
      `Gradient raster ${HW.gradRaster} µs`,
      `Pixel dwell ${HW.dwellMin}–${HW.dwellMax} µs in ${HW.dwellIncrement * 1000} ns steps`,
      ...bands.map((b) => `Resonance ${b.f} ± ${b.bw / 2} Hz → ES ${ms(b.esMin, 2)}–${ms(b.esMax, 2)} ms blocked`),
    ].map((x) => `<li>${x}</li>`).join("");
  }

  // read initial state from URL hash (shareable links)
  function readHash() {
    const h = new URLSearchParams(location.hash.slice(1));
    const num = (k) => (h.has(k) && Number.isFinite(+h.get(k)) ? +h.get(k) : undefined);
    const set = (k, v) => { if (v !== undefined) state[k] = v; };
    set("te", num("te")); set("matrix", num("n")); set("fov", num("fov")); set("bwTarget", num("bw"));
    set("accel", num("r")); set("pf", num("pf"));
    if (h.get("mode") === "NORMAL" || h.get("mode") === "FAST") state.mode = h.get("mode");
    const sys = { w60: "terraxW60", xr: "terraXR", custom: "custom" }[h.get("sys")];
    if (sys) state.system = sys;
    if (sys === "custom") {
      const c = state.custom;
      if (num("sf") !== undefined) c.slewFast = num("sf");
      if (num("sn") !== undefined) c.slewNormal = num("sn");
      if (num("gm") !== undefined) c.gMax = num("gm");
    }
  }
  function writeHash() {
    const h = `te=${state.te}&n=${state.matrix}&fov=${state.fov}&bw=${Math.round(cur.sel.bw)}&mode=${state.mode}` +
      `&r=${state.accel}` + (state.pf < 1 ? `&pf=${state.pf}` : "") +
      `&sys=${{ terraxW60: "w60", terraXR: "xr", custom: "custom" }[state.system]}` +
      (state.system === "custom" ? `&sf=${state.custom.slewFast}&sn=${state.custom.slewNormal}&gm=${state.custom.gMax}` : "");
    history.replaceState(null, "", "#" + h);
  }
  const _render = render;
  render = function (fromDemo) { _render(fromDemo); writeHash(); };

  readHash();
  bind();
  showTab("sequence");
  buildLessons();
  render();
})();
