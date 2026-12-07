// Nadi command centre: views, panels, charts and the guided demo.
import { createStage, setActiveView } from "./stage.js";
import { CH, CH_LABEL, CH_DEC, FAULT_PART, store, onUpdate, connect, injectFault, chaos, newFlight, act,
         startRecording, stopRecording } from "./data.js";
import { buildEngine, PARTS } from "./engine3d.js";
import { buildFlight } from "./flight3d.js";
import { buildEmbedding, buildResidualSurface, buildSkyline, buildQnxGraph, CLASS_COLORS, CLASS_LABELS } from "./viz3d.js";

const $ = (s, r = document) => r.querySelector(s);
const $$ = (s, r = document) => [...r.querySelectorAll(s)];
const hex = (n) => "#" + n.toString(16).padStart(6, "0");
const FAULT_IDS = ["none", "oil_filter_clog", "turbo_degradation", "wastegate_stuck", "induction_leak", "ignition_misfire", "coolant_loss", "egt_sensor_drift"];
const SHORT = ["none", "Oil filter", "Turbo", "Wastegate", "Boost leak", "Misfire", "Coolant", "EGT sensor"];
const LV_COL = { CALIBRATING: "#9fb3c8", NOMINAL: "#3fb68b", WATCH: "#e0a43a", ALERT: "#ef5b4c" };
const SHORTCH = { rpm: "Engine speed", map: "Boost (MAP)", egt: "Exhaust temp", cht: "Head temp", oilt: "Oil temp", oilp: "Oil pressure", ff: "Fuel flow", vib: "Vibration" };
const UNIT = { rpm: "rpm", map: "kPa", egt: "°C", cht: "°C", oilt: "°C", oilp: "kPa", ff: "L/h", vib: "g" };

const fmtT = (t) => { t = Math.max(0, Math.round(t)); return `${String(Math.floor(t / 60)).padStart(2, "0")}:${String(t % 60).padStart(2, "0")}`; };
const fmtDur = (s) => s >= 60 ? `${Math.floor(s / 60)} min ${String(Math.round(s % 60)).padStart(2, "0")} s` : `${Math.round(s)} s`;
function toast(msg) { const t = $("#toast"); t.textContent = msg; t.classList.add("on"); clearTimeout(toast.h); toast.h = setTimeout(() => t.classList.remove("on"), 2600); }

// ------------------------------------------------------------- canvas helper
function ctx2d(cv) {
  const dpr = Math.min(2, window.devicePixelRatio || 1);
  const w = cv.clientWidth, h = cv.clientHeight || +cv.getAttribute("height") || 100;
  if (cv.width !== Math.round(w * dpr) || cv.height !== Math.round(h * dpr)) { cv.width = Math.round(w * dpr); cv.height = Math.round(h * dpr); }
  const c = cv.getContext("2d");
  c.setTransform(dpr, 0, 0, dpr, 0, 0);
  c.clearRect(0, 0, w, h);
  return { c, w, h };
}

// =================================================================== views
const views = {};
let current = null;
function setView(v) {
  if (v === current) return;
  current = v;
  $$(".view").forEach(el => el.classList.toggle("on", el.id === "v-" + v));
  $$("#tabs button").forEach(b => b.classList.toggle("on", b.dataset.view === v));
  setActiveView(v);
  if (!views[v]) views[v] = BUILD[v]();
  if (views[v].onShow) views[v].onShow();
  if (store.s) views[v].render?.(store.s);
}
$$("#tabs button").forEach(b => b.addEventListener("click", () => setView(b.dataset.view)));

// ----------------------------------------------------------------- COMMAND
function buildCommand() {
  const stage = createStage($("#s-flight"), { view: "command", shadows: true, bloom: 0.4, bloomThreshold: 0.9, envIntensity: 0.25, fov: 42, far: 1500, camera: [11, 6, 13] });
  const flight = buildFlight(stage);
  stage.update = (dt, t) => flight.update(store.s, dt, t);
  stage.controls.autoRotate = true; stage.controls.autoRotateSpeed = 0.25;

  const tiles = $("#tiles");
  tiles.innerHTML = CH.map((c, i) => `<div class="tile" data-i="${i}" title="${CH_LABEL[c]}"><div class="n"><span>${SHORTCH[c]}</span><span class="mono z">z —</span></div>
    <div class="v"><span class="val">—</span><small>${UNIT[c]}</small></div><div class="t">twin <span class="pred">—</span></div><div class="zb"><i></i></div></div>`).join("");
  $$(".tile", tiles).forEach(el => el.addEventListener("click", () => setView("twin")));

  let ramp = 240;
  $$("#rampSeg button").forEach(b => b.addEventListener("click", () => {
    ramp = +b.dataset.r; $$("#rampSeg button").forEach(x => x.classList.toggle("on", x === b));
  }));
  $("#faults").innerHTML = FAULT_IDS.slice(1).map((f, k) => `<button data-f="${f}"><span style="color:${hex(CLASS_COLORS[k + 1])}">●</span> ${CLASS_LABELS[k + 1]}</button>`).join("");
  $$("#faults button").forEach(b => b.addEventListener("click", () => { injectFault(b.dataset.f, ramp); toast(`Injecting ${b.textContent.trim().slice(2)} over ${ramp} s`); }));
  $("#repairBtn").addEventListener("click", () => { act("/api/fault?type=clear&ramp=0"); toast("Engine repaired"); });
  $("#newFlightBtn").addEventListener("click", () => { newFlight(); toast("New flight: Nadi re-learns the engine"); });

  function render(s) {
    const H = s.health, D = s.diag;
    const lv = H.level;
    $("#hLevel").textContent = lv === "CALIBRATING" ? "Learning this engine" : lv === "NOMINAL" ? "Nominal" : lv === "WATCH" ? "Watch" : "Alert";
    $("#hLevel").style.color = LV_COL[lv];
    const wc = H.worst >= 0 ? CH_LABEL[CH[H.worst]] : "—";
    $("#hWhat").textContent = lv === "CALIBRATING" ? `Fitting the twin to this airframe · ${Math.round(H.calib * 100)}%`
      : lv === "NOMINAL" ? "Every sensor agrees with the twin" : lv === "WATCH" ? `${wc} is drifting from the twin` : `${wc} has left the twin's envelope`;
    const arc = $("#ringArc"), txt = $("#ringTxt");
    const frac = lv === "CALIBRATING" ? H.calib : Math.min(1, H.score);
    arc.setAttribute("stroke-dashoffset", String(264 * (1 - frac)));
    arc.setAttribute("stroke", LV_COL[lv]);
    txt.textContent = lv === "CALIBRATING" ? `${Math.round(H.calib * 100)}%` : H.score < 1 ? `${Math.round(H.score * 100)}%` : H.score >= 10 ? ">10×" : `${H.score.toFixed(1)}×`;
    $("#hsub").textContent = lv === "CALIBRATING" ? "calibration" : "fault evidence vs alert threshold";
    $("#kWorst").textContent = H.worst >= 0 && H.z.length ? `${CH[H.worst].toUpperCase()} ${H.z[H.worst] >= 0 ? "+" : ""}${H.z[H.worst].toFixed(1)}σ` : "—";
    $("#kTtl").textContent = (lv === "WATCH" || lv === "ALERT") && D.ttl_s > 0 && D.ttl_s < 1e5 ? `${fmtDur(D.ttl_s)} · ${CH[D.ttl_ch]?.toUpperCase() ?? ""}` : lv === "CALIBRATING" ? "—" : "no limit in sight";
    const thr = s.inputs.throttle;
    $("#kPhase").textContent = thr > 0.85 ? "Climb · max power" : thr > 0.55 ? "Cruise" : "Descent / loiter";
    $("#kAlt").textContent = `${Math.round(s.inputs.alt_m)} m · ${Math.round(s.inputs.tas_ms * 3.6)} km/h`;
    const db = $("#diagbox"), on = D.cls !== "none" && D.alive;
    db.classList.toggle("on", on);
    $("#dName").textContent = !D.alive ? "diagnosis process restarting…" : on ? D.label : lv === "ALERT" || lv === "WATCH" ? "gathering evidence…" : "none";
    $("#dBar").style.width = on ? `${Math.round(D.confidence * 100)}%` : "0";
    $("#dBar").style.background = on ? "#ef5b4c" : "#9fb3c8";
    $("#dSub").textContent = on ? `${Math.round(D.confidence * 100)}% confidence · check ${PARTS[FAULT_PART[D.cls]]?.name ?? ""}` : "The classifier names a cause once the twin flags a deviation.";
    // tiles
    $$(".tile", tiles).forEach((el, i) => {
      const c = CH[i], z = H.z[i] ?? 0, az = Math.abs(z);
      el.querySelector(".val").textContent = (H.meas[i] ?? 0).toFixed(CH_DEC[c]);
      el.querySelector(".pred").textContent = (H.pred[i] ?? 0).toFixed(CH_DEC[c]);
      el.querySelector(".z").textContent = lv === "CALIBRATING" ? "z —" : `z ${z >= 0 ? "+" : ""}${z.toFixed(1)}`;
      const bar = el.querySelector(".zb i"), wpc = Math.min(50, az * 5);
      bar.style.width = wpc + "%"; bar.style.left = z >= 0 ? "50%" : `${50 - wpc}%`;
      el.classList.toggle("watch", lv !== "CALIBRATING" && az > 3 && az <= 6);
      el.classList.toggle("alert", lv !== "CALIBRATING" && az > 6);
    });
    // fault buttons
    $$("#faults button").forEach(b => b.classList.toggle("on", s.truth.fault === b.dataset.f));
    // lead time banner
    const lead = $("#lead");
    if (H.alert_t >= 0 && H.redline_t >= 0) {
      lead.classList.add("on");
      const L = H.redline_t - H.alert_t;
      $("#leadV").textContent = L >= 0 ? fmtDur(L) : "—";
      $("#leadV").style.color = L >= 0 ? "#e6ebf0" : "#ef5b4c";
      $("#leadT").textContent = L >= 0 ? "Nadi warned this long before the redline alarm" : "the redline alarm fired first";
    } else if (H.alert_t >= 0) {
      lead.classList.add("on");
      $("#leadV").textContent = `+${fmtDur(H.t - H.alert_t)}`;
      $("#leadV").style.color = "#e0a43a";
      $("#leadT").textContent = "Nadi alert raised · conventional redline alarm still silent";
    } else lead.classList.remove("on");
    drawTimeline(s);
  }

  function drawTimeline(s) {
    const { c, w, h } = ctx2d($("#timeline"));
    const hist = store.hist, H = s.health;
    const tmax = Math.max(900, H.t + 60);
    const X = (t) => 40 + (w - 50) * t / tmax;
    c.font = "10px Consolas, monospace"; c.fillStyle = "#56616d";
    for (let m = 0; m * 60 <= tmax; m += tmax > 2400 ? 10 : 5) { const x = X(m * 60); c.fillRect(x, h - 14, 1, 4); c.fillText(`${m}m`, x + 2, h - 3); }
    // level strip
    const top = 6, bot = h - 18;
    hist.forEach((p, i) => {
      const n = hist[i + 1]; const x0 = X(p.t), x1 = n ? X(n.t) : X(H.t);
      c.fillStyle = LV_COL[p.level] || "#2a333d"; c.globalAlpha = p.level === "NOMINAL" ? 0.35 : 0.8;
      c.fillRect(x0, bot - 4, Math.max(1, x1 - x0 + 0.5), 4);
    });
    c.globalAlpha = 1;
    // max |z| trace
    c.beginPath();
    hist.forEach((p, i) => {
      const mz = p.z && p.z.length ? Math.min(12, Math.max(...p.z.map(Math.abs))) : 0;
      const y = bot - 6 - (bot - 6 - top) * mz / 12;
      i ? c.lineTo(X(p.t), y) : c.moveTo(X(p.t), y);
    });
    c.strokeStyle = "#9fb3c8"; c.lineWidth = 1.2; c.stroke();
    c.fillStyle = "#56616d"; c.fillText("max |z|", 0, top + 8); c.fillText("level", 0, bot);
    let row = 0;
    const mark = (t, col, txt) => { if (t < 0) return; const x = X(t); c.fillStyle = col; c.fillRect(x - 1, top, 2, bot - top); const tw = c.measureText(txt).width; c.fillText(txt, x + 4 + tw > w ? x - tw - 4 : x + 4, top + 8 + 11 * row++); };
    if (s.truth.fault !== "none" && s.truth.onset_t > 0) mark(s.truth.onset_t, "#9fb3c8", "fault starts");
    mark(H.alert_t, "#e0a43a", "Nadi alert");
    mark(H.redline_t, "#ef5b4c", "redline alarm");
    c.fillStyle = "#e6ebf0"; c.fillRect(X(H.t), top, 1, bot - top);
  }
  return { render };
}

// ------------------------------------------------------------------ ENGINE
function buildEngineView() {
  const stage = createStage($("#s-engine"), { view: "engine", shadows: true, bloom: 0.4, bloomThreshold: 0.92, envIntensity: 0.55, exposure: 0.9, fov: 38, camera: [4.6, 2.8, 5.6], target: [0, -0.1, 0] });
  stage.controls.minDistance = 2.5; stage.controls.maxDistance = 14;
  let selected = null;
  const eng = buildEngine(stage, { onPick: (p) => select(p) });
  stage.update = (dt, t) => eng.update(store.s, dt, t);
  const list = $("#partList");
  list.innerHTML = Object.entries(PARTS).map(([k, p]) => `<button data-p="${k}">${p.name}</button>`).join("");
  $$("button", list).forEach(b => b.addEventListener("click", () => select(b.dataset.p === selected ? null : b.dataset.p)));
  function select(p) {
    selected = p; eng.select(p);
    $$("button", list).forEach(b => b.classList.toggle("on", b.dataset.p === p));
    if (!p) { $("#partName").textContent = "Rotax 914-class flat-four"; $("#partInfo").textContent = "Turbocharged, 4 cylinders, liquid-cooled heads, dry-sump oil, 2.43:1 propeller gearbox. Every colour, flow and speed here is driven by the live sensor stream."; }
    else { $("#partName").textContent = PARTS[p].name; $("#partInfo").textContent = PARTS[p].info; }
    if (store.s) render(store.s);
  }
  const tg = { xray: false, explode: false, labels: true, spin: false };
  $$("#engToggles button").forEach(b => b.addEventListener("click", () => toggle(b.dataset.t)));
  function toggle(k, v) {
    tg[k] = v ?? !tg[k];
    $(`#engToggles button[data-t=${k}]`).classList.toggle("on", tg[k]);
    if (k === "xray") eng.setXray(tg.xray);
    if (k === "explode") eng.setExplode(tg.explode ? 1 : 0);
    if (k === "labels") $("#s-engine").classList.toggle("hide-labels", !tg.labels);
    if (k === "spin") { stage.controls.autoRotate = tg.spin; stage.controls.autoRotateSpeed = 1.2; }
  }
  function render(s) {
    const H = s.health, D = s.diag;
    const fp = D.cls !== "none" ? FAULT_PART[D.cls] : null;
    $$("button", list).forEach(b => b.classList.toggle("fault", b.dataset.p === fp));
    const p = selected ? PARTS[selected] : null;
    const show = p ? [CH.indexOf(p.ch)] : [0, 1, 2, 3];
    $("#partKv").innerHTML = show.map(i => {
      const c = CH[i];
      return `<span>${CH_LABEL[c]}</span><span>${H.meas[i].toFixed(CH_DEC[c])} ${UNIT[c]}</span><span>twin predicts</span><span style="color:var(--twin)">${H.pred[i].toFixed(CH_DEC[c])}</span><span>deviation</span><span>${H.level === "CALIBRATING" ? "learning" : (H.z[i] >= 0 ? "+" : "") + (H.z[i] ?? 0).toFixed(1) + "σ"}</span>`;
    }).join("") + (fp ? `<span style="color:var(--alert)">Suspect</span><span style="color:#ffb3aa">${PARTS[fp].name}</span>` : "");
  }
  return { render, toggle, select };
}

// -------------------------------------------------------------------- TWIN
function buildTwin() {
  const grid = $("#twinGrid");
  grid.innerHTML = CH.map((c, i) => `<div class="chart" data-i="${i}"><header><b>${CH_LABEL[c]} <small>${UNIT[c]}</small></b><span class="v"><span class="m">—</span><i class="p">—</i></span></header><canvas></canvas></div>`).join("");
  const stage = createStage($("#s-surface"), { view: "twin", bloom: 0.25, fov: 40, camera: [12, 10, 15], target: [0, 0.6, 0], envIntensity: 0.3 });
  const surf = buildResidualSurface(stage, CH);
  stage.update = (dt, t) => surf.update(store.s, dt, t, store.hist);
  function render(s) {
    const H = s.health, win = 240, hist = store.hist.filter(p => p.t > H.t - win);
    $$(".chart", grid).forEach((el, i) => {
      const c = CH[i];
      el.querySelector(".m").textContent = H.meas[i].toFixed(CH_DEC[c]);
      el.querySelector(".p").textContent = `twin ${H.pred[i].toFixed(CH_DEC[c])}`;
      const az = Math.abs(H.z[i] ?? 0);
      el.classList.toggle("watch", H.level !== "CALIBRATING" && az > 3 && az <= 6);
      el.classList.toggle("alert", H.level !== "CALIBRATING" && az > 6);
      const { c: g, w, h } = ctx2d(el.querySelector("canvas"));
      if (hist.length < 2) return;
      let lo = Infinity, hi = -Infinity;
      hist.forEach(p => { const sg = 3 * (p.sigma?.[i] ?? 0); lo = Math.min(lo, p.meas[i], p.pred[i] - sg); hi = Math.max(hi, p.meas[i], p.pred[i] + sg); });
      const ch = s.channels?.[i];
      const pad = (hi - lo) * 0.12 + 1e-6; lo -= pad; hi += pad;
      const X = (t) => (w - 4) * (t - (H.t - win)) / win + 2, Y = (v) => h - 2 - (h - 6) * (v - lo) / (hi - lo);
      // band
      g.beginPath();
      hist.forEach((p, k) => { const y = Y(p.pred[i] + 3 * p.sigma[i]); k ? g.lineTo(X(p.t), y) : g.moveTo(X(p.t), y); });
      for (let k = hist.length - 1; k >= 0; k--) { const p = hist[k]; g.lineTo(X(p.t), Y(p.pred[i] - 3 * p.sigma[i])); }
      g.closePath(); g.fillStyle = "rgba(110,143,179,0.16)"; g.fill();
      const line = (f, col, wd) => { g.beginPath(); hist.forEach((p, k) => { const y = Y(f(p)); k ? g.lineTo(X(p.t), y) : g.moveTo(X(p.t), y); }); g.strokeStyle = col; g.lineWidth = wd; g.stroke(); };
      line(p => p.pred[i], "#6e8fb3", 1.4);
      line(p => p.meas[i], "#e6ebf0", 1.3);
      for (const lim of [ch?.lo, ch?.hi]) if (lim != null && lim > lo && lim < hi) { g.setLineDash([4, 3]); g.strokeStyle = "#ef5b4c"; g.beginPath(); g.moveTo(0, Y(lim)); g.lineTo(w, Y(lim)); g.stroke(); g.setLineDash([]); }
      g.fillStyle = "#56616d"; g.font = "10px Consolas, monospace";
      g.fillText(hi.toFixed(CH_DEC[c]), 4, 11); g.fillText(lo.toFixed(CH_DEC[c]), 4, h - 4);
    });
  }
  return { render };
}

// ------------------------------------------------------------------- LEARN
function buildLearn() {
  const st = { ml: null, emb: null, sky: null, mode: "emb", embStage: null };
  const explain = {
    emb: `<p><b>What the diagnosis model learned.</b> Each dot is one sample of the twin's residual pattern from simulated faulty flights, reduced from 16 features to 3 by PCA. Faults form separate clouds because each one disturbs the sensors in its own way. The <b>glowing dot is this engine, live</b>: healthy it rests below the clouds; during a fault it travels into the cloud of the cause.</p>`,
    sky: `<p><b>350 held-out test flights.</b> Every bar is one flight with a fault, on random seeds never used for tuning. Height is how long before the conventional redline alarm Nadi warned. Translucent bars are flights where the redline alarm never fired at all, while Nadi still caught the fault.</p>`,
  };
  const setMode = (m) => {
    st.mode = m;
    $$("#learnSeg button").forEach(b => b.classList.toggle("on", b.dataset.m === m));
    $("#s-emb").classList.toggle("on", m === "emb"); $("#s-sky").classList.toggle("on", m === "sky");
    $("#learnExplain").innerHTML = explain[m];
    if (m === "sky" && !st.sky) loadSky();
  };
  $$("#learnSeg button").forEach(b => b.addEventListener("click", () => setMode(b.dataset.m)));
  $("#probs").innerHTML = FAULT_IDS.slice(1).map((f, k) => `<div><span>${CLASS_LABELS[k + 1]}</span><span class="b"><i style="background:${hex(CLASS_COLORS[k + 1])}"></i></span><span>0%</span></div>`).join("");

  fetch("data/ml.json").then(r => r.json()).then(ml => {
    st.ml = ml;
    const s1 = createStage($("#s-emb"), { view: "learn", bloom: 0.7, fov: 45, camera: [5.5, 3.5, 6.5], autoRotate: 0.5 });
    st.emb = buildEmbedding(s1, ml);
    s1.update = (dt, t) => st.emb.update(store.s, dt, t);
    $("#mAcc").textContent = (ml.holdout_accuracy * 100).toFixed(2) + "%";
    $("#mN").textContent = ml.n_samples.toLocaleString();
    $("#mEp").textContent = (ml.history[ml.history.length - 1].epoch + 1).toLocaleString();
    animateCurves();
    drawConf(); drawWeights();
  }).catch(e => { $("#learnExplain").innerHTML = "<p>ml.json not found: run <code>make train</code>.</p>"; console.error(e); });

  function loadSky() {
    fetch("data/scoreboard.json").then(r => r.json()).then(b => {
      const s2 = createStage($("#s-sky"), { view: "learn", bloom: 0.15, bloomThreshold: 0.95, envIntensity: 0.2, exposure: 0.85, fov: 42, camera: [15, 10, 17], target: [0, 1.4, 0], autoRotate: 0.3 });
      st.sky = buildSkyline(s2, b);
    });
  }

  let prog = 0;
  function animateCurves() {
    prog = 0;
    const step = () => { prog = Math.min(1, prog + 0.012); drawCurves(prog); if (prog < 1) requestAnimationFrame(step); };
    step();
  }
  function drawCurves(p) {
    const ml = st.ml; if (!ml) return;
    const { c, w, h } = ctx2d($("#cLoss"));
    const H = ml.history, n = Math.max(2, Math.round(H.length * p));
    const e1 = H[H.length - 1].epoch;
    const X = (e) => 30 + (w - 60) * e / e1;
    const ly = (v) => { const a = Math.log10(0.02), b = Math.log10(2.2); return h - 16 - (h - 26) * (Math.log10(Math.max(0.02, v)) - a) / (b - a); };
    const ay = (v) => h - 16 - (h - 26) * v;
    c.strokeStyle = "#1e252d"; c.lineWidth = 1;
    [0.03, 0.1, 0.3, 1].forEach(v => { c.beginPath(); c.moveTo(30, ly(v)); c.lineTo(w - 30, ly(v)); c.stroke(); });
    c.font = "10px Consolas, monospace"; c.fillStyle = "#56616d";
    [0.03, 0.1, 0.3, 1].forEach(v => c.fillText(String(v), 2, ly(v) + 3));
    ["0%", "50%", "100%"].forEach((t, k) => c.fillText(t, w - 28, ay(k / 2) + 3));
    c.fillText("epoch", w / 2 - 14, h - 3); c.fillText("loss (log)", 32, 10); c.fillText("accuracy ┄", w - 90, 10);
    const draw = (f, col, dash, y) => { c.beginPath(); c.setLineDash(dash); H.slice(0, n).forEach((r, k) => { const yy = y(f(r)); k ? c.lineTo(X(r.epoch), yy) : c.moveTo(X(r.epoch), yy); }); c.strokeStyle = col; c.lineWidth = 1.5; c.stroke(); c.setLineDash([]); };
    draw(r => r.train_loss, "#e6ebf0", [], ly); draw(r => r.val_loss, "#6e8fb3", [], ly);
    draw(r => r.train_acc, "#e6ebf0", [3, 3], ay); draw(r => r.val_acc, "#6e8fb3", [3, 3], ay);
  }
  function drawConf() {
    const ml = st.ml, M = ml.confusion, k = M.length;
    const { c, w, h } = ctx2d($("#cConf"));
    const L = 70, T = 16, cs = Math.min((w - L - 4) / k, (h - T - 4) / k);
    c.font = "10px Inter, Segoe UI, sans-serif";
    for (let i = 0; i < k; i++) {
      const tot = M[i].reduce((a, b) => a + b, 0) || 1;
      c.fillStyle = "#8592a0"; c.textAlign = "right"; c.fillText(SHORT[i + 1], L - 5, T + cs * i + cs / 2 + 3);
      for (let j = 0; j < k; j++) {
        const v = M[i][j] / tot;
        c.fillStyle = i === j ? `rgba(63,182,139,${0.15 + 0.85 * v})` : v > 0 ? `rgba(239,91,76,${0.25 + 0.75 * Math.sqrt(v)})` : "#10151a";
        c.fillRect(L + cs * j + 1, T + cs * i + 1, cs - 2, cs - 2);
        c.fillStyle = v > 0.5 ? "#0b0e12" : "#8592a0"; c.textAlign = "center";
        if (M[i][j]) c.fillText(M[i][j] > 999 ? (M[i][j] / 1000).toFixed(1) + "k" : String(M[i][j]), L + cs * j + cs / 2, T + cs * i + cs / 2 + 3);
      }
    }
    c.textAlign = "left"; c.fillStyle = "#56616d"; c.fillText("predicted →  (rows: true fault)", L, 10);
  }
  function drawWeights() {
    const W = st.ml.weights, k = W.length, n = W[0].length;
    const { c, w, h } = ctx2d($("#cW"));
    const L = 70, T = 4, B = 30, cw = (w - L - 4) / n, chh = (h - T - B) / k;
    let mx = 0; W.forEach(r => r.forEach(v => mx = Math.max(mx, Math.abs(v))));
    c.font = "10px Inter, Segoe UI, sans-serif";
    for (let i = 0; i < k; i++) {
      c.fillStyle = "#8592a0"; c.textAlign = "right"; c.fillText(SHORT[i + 1], L - 5, T + chh * i + chh / 2 + 3);
      for (let j = 0; j < n; j++) {
        const v = W[i][j] / mx;
        c.fillStyle = v >= 0 ? `rgba(224,164,58,${Math.abs(v)})` : `rgba(110,143,179,${Math.abs(v)})`;
        c.fillRect(L + cw * j + 0.5, T + chh * i + 0.5, cw - 1, chh - 1);
      }
    }
    c.textAlign = "center"; c.fillStyle = "#56616d";
    CH.forEach((ch, j) => { c.fillText(ch, L + cw * j + cw / 2, h - B + 12); c.fillText(ch, L + cw * (j + 8) + cw / 2, h - B + 12); });
    c.fillText("direction of deviation", L + cw * 4, h - 4); c.fillText("accumulated evidence (CUSUM)", L + cw * 12, h - 4);
    c.fillStyle = "#2d3742"; c.fillRect(L + cw * 8 - 0.5, T, 1, h - B - T);
  }
  function render(s) {
    const D = s.diag, act = s.health.level === "WATCH" || s.health.level === "ALERT";
    $("#pState").textContent = !D.alive ? "process restarting" : act ? `run #${D.runs.toLocaleString()}` : "idle: engine healthy";
    $$("#probs > div").forEach((el, k) => {
      const p = act ? (D.prob[k + 1] ?? 0) : 0;
      el.querySelector("i").style.width = `${Math.round(p * 100)}%`;
      el.lastElementChild.textContent = `${Math.round(p * 100)}%`;
    });
  }
  setMode("emb");
  return { render, setMode, onShow() { if (st.ml) animateCurves(); } };
}

// --------------------------------------------------------------------- QNX
function buildQnx() {
  const stage = createStage($("#s-qnx"), { view: "qnx", bloom: 0.7, bloomThreshold: 0.3, envIntensity: 0.3, fov: 40, camera: [0.2, 2.5, 15.5], target: [0.2, 0.1, 0] });
  const g = buildQnxGraph(stage);
  stage.update = (dt, t) => g.update(store.s, dt, t);
  $$("#p-chaos button").forEach(b => b.addEventListener("click", () => { chaos(b.dataset.c); toast(`Chaos: ${b.dataset.c}`); }));
  const lastR = {};
  function render(s) {
    const R = s.rt;
    $("#rtPol").textContent = `${R.policy} ${R.prio}`;
    $("#rtAvg").textContent = `${(R.period_avg / 1000).toFixed(3)} ms`;
    $("#rtLoops").textContent = R.loops.toLocaleString();
    $("#rtMiss").textContent = `${R.misses} (${R.loops ? (100 * R.misses / R.loops).toFixed(3) : 0}%)`;
    $("#rtMinMax").textContent = `${(R.period_min / 1000).toFixed(3)} · ${(R.period_max / 1000).toFixed(3)} ms`;
    $("#rtExec").textContent = `${R.exec_avg.toFixed(1)} µs avg · ${R.exec_max.toFixed(0)} max`;
    $("#rtTimer").textContent = R.timer;
    const { c, w, h } = ctx2d($("#cJit"));
    const tot = R.hist.reduce((a, b) => a + b, 0) || 1, n = R.hist.length, bw = (w - 10) / n;
    R.hist.forEach((v, i) => {
      const f = v / tot, bh = f > 0 ? Math.max(2, (h - 22) * Math.log10(1 + 9 * f)) : 0;
      c.fillStyle = i === 0 ? "#3fb68b" : i < 4 ? "#9fb3c8" : "#e0a43a";
      c.fillRect(5 + i * bw + 1, h - 14 - bh, bw - 2, bh);
    });
    c.fillStyle = "#56616d"; c.font = "10px Consolas, monospace";
    c.fillText("0", 5, h - 2); c.fillText("100 µs", 5 + 4 * bw, h - 2); c.fillText("≥375 µs", w - 48, h - 2);
    c.fillText(`${(100 * R.hist[0] / tot).toFixed(2)}% within 25 µs`, w - 150, 10);
    $("#procRows").innerHTML = s.procs.map(q => {
      const fl = lastR[q.name] != null && q.restarts > lastR[q.name];
      return `<tr class="${fl || (q.since_restart_s >= 0 && q.since_restart_s < 6) ? "flash" : ""}"><td>${q.name}</td><td>${q.pid}</td><td>${q.restarts}</td><td>${q.restarts ? q.reason : "—"}</td></tr>`;
    }).join("");
    s.procs.forEach(q => lastR[q.name] = q.restarts);
  }
  return { render };
}

const BUILD = { command: buildCommand, engine: buildEngineView, twin: buildTwin, learn: buildLearn, qnx: buildQnx };

// ============================================================== top bar
onUpdate((s) => {
  if (!s) { $("#offline").classList.add("on"); $("#mode").textContent = "offline"; return; }
  $("#offline").classList.remove("on");
  const H = s.health;
  $("#clock").textContent = `T+${fmtT(s.t)}${s.warp > 1 ? ` · ${s.warp}× sim` : ""}`;
  const lv = $("#lvl"); lv.className = "pill " + H.level; lv.textContent = H.level === "CALIBRATING" ? "LEARNING" : H.level;
  $("#mode").textContent = store.mode === "live" ? "● live" : store.mode === "replay" ? "▶ replay" : store.mode;
  $("#mode").style.color = store.mode === "live" ? "#3fb68b" : "";
  $("#os").textContent = s.os === "QNX" ? "QNX 8.0" : s.os;
  // event log
  $("#events").innerHTML = store.events.slice(0, 60).map(e => `<li class="${e.kind}"><time>T+${fmtT(e.t)}</time><span>${e.text}</span></li>`).join("");
  $("#evCount").textContent = `${store.events.length}`;
  if (views[current]?.render) views[current].render(s);
});

// ========================================================= guided demo
const sleep = (ms) => new Promise(r => setTimeout(r, ms));
let demo = null;
async function waitFor(pred, timeoutMs, minMs = 7000) {
  const t0 = performance.now();
  while (demo && !demo.skip && performance.now() - t0 < timeoutMs) {
    if (store.s && pred(store.s) && performance.now() - t0 >= minMs) return true;
    await sleep(200);
  }
  if (demo) demo.skip = false;
  return false;
}
const wait = (ms) => waitFor(() => false, ms, 0);
function cap(n, total, html) { $("#capStep").textContent = `GUIDED DEMO · ${n}/${total}`; $("#capTxt").innerHTML = html; $("#caption").classList.add("on"); }

async function runDemo() {
  if (demo) return stopDemo();
  demo = { skip: false };
  document.body.classList.add("demo-on");
  $("#demoBtn").textContent = "■ Stop demo";
  const N = 10;
  try {
    setView("command");
    cap(1, N, "A medium-altitude drone with a <b>turbocharged piston engine</b>. Nadi runs on <b>QNX 8.0</b> on board: a physics twin predicts what all eight engine sensors should read, <b>100 times a second</b>.");
    await wait(8000); if (!demo) return;
    if (store.s?.health.level === "CALIBRATING") {
      cap(2, N, "First minutes of flight: Nadi <b>learns this particular engine</b>. No two engines are identical, so the twin calibrates itself to this one (shown sped up).");
      await waitFor(s => s.health.level !== "CALIBRATING", 75000); if (!demo) return;
    }
    setView("engine"); views.engine.toggle("xray", true); views.engine.toggle("spin", true);
    cap(3, N, "The engine, live. Head and exhaust colours are the measured temperatures; oil, coolant, exhaust and fuel flows and the propeller speed all come from the sensor stream.");
    await wait(9000); if (!demo) return;
    views.engine.toggle("spin", false);
    if (store.mode === "live") { injectFault("oil_filter_clog", 150); }
    setView("twin");
    cap(4, N, "We inject a <b>slowly clogging oil filter</b>. Oil pressure sags a little, oil temperature creeps up: every sensor is still far from its redline, so a normal alarm stays silent.");
    await waitFor(s => s.health.level === "WATCH" || s.health.level === "ALERT", 150000); if (!demo) return;
    cap(5, N, "But the twin knows what oil pressure <b>should</b> be at this power and altitude. The gap leaves the tolerance band: the ridge rising in the residual surface.");
    await waitFor(s => s.health.level === "ALERT", 120000); if (!demo) return;
    setView("engine"); views.engine.toggle("xray", false);
    cap(6, N, "<b>ALERT.</b> Nadi names the likely cause and lights up the suspect part, so the crew knows what to check before the next flight.");
    await wait(8000); if (!demo) return;
    setView("learn"); views.learn.setMode("emb");
    cap(7, N, "Why it thinks so: the live residual pattern (the glowing dot) lands in the <b>oil-filter cloud</b> learned from tens of thousands of simulated fault samples.");
    await wait(10000); if (!demo) return;
    setView("command");
    cap(8, N, "Back in the command view: the banner counts how long Nadi has been warning while the conventional redline alarm is still silent.");
    const fired = await waitFor(s => s.health.redline_t >= 0, 90000); if (!demo) return;
    if (fired) {
      const H = store.s.health;
      cap(8, N, `The conventional redline alarm fires only now: <b>${fmtDur(H.redline_t - H.alert_t)} after Nadi</b>. In a slow real-world fault that gap is minutes of warning: land, inspect, replace a filter instead of an engine.`);
      await wait(9000); if (!demo) return;
    }
    setView("qnx");
    cap(9, N, "Why QNX: we <b>crash the diagnosis process</b>. The supervisor restarts it, while the twin, at FIFO priority 60 with a 10 ms timer pulse, does not miss a cycle.");
    if (store.mode === "live") chaos("crash");
    await wait(9000); if (!demo) return;
    if (store.mode === "live") chaos("hog");
    cap(10, N, "Now diagnosis <b>hogs the CPU</b>. QNX's sporadic scheduler caps it at 20 ms per 100 ms. Watch the period stay at 10.000 ms. Earlier warnings, a named cause, on a hard real-time OS.");
    await wait(12000);
  } finally { stopDemo(); }
}
function stopDemo() {
  demo = null;
  document.body.classList.remove("demo-on");
  $("#caption").classList.remove("on");
  $("#demoBtn").textContent = "▶ Guided demo";
}
$("#demoBtn").addEventListener("click", runDemo);

// ============================================================= controls
$("#recBtn").addEventListener("click", () => {
  const b = $("#recBtn");
  if (store.recording) { stopRecording(); b.classList.remove("on"); b.textContent = "● Rec"; toast("Replay file downloaded"); }
  else { startRecording(); b.classList.add("on"); b.textContent = "■ Stop rec"; toast("Recording the session"); }
});
window.addEventListener("keydown", (e) => {
  if (e.target.tagName === "INPUT") return;
  const map = { 1: "command", 2: "engine", 3: "twin", 4: "learn", 5: "qnx" };
  if (map[e.key]) setView(map[e.key]);
  else if (e.key === "d" || e.key === "D") runDemo();
  else if (e.key === "Escape" && demo) stopDemo();
  else if (e.key === "ArrowRight" && demo) demo.skip = true;
  else if ((e.key === "x" || e.key === "X") && current === "engine") views.engine.toggle("xray");
  else if ((e.key === "e" || e.key === "E") && current === "engine") views.engine.toggle("explode");
});

const startView = new URLSearchParams(location.search).get("view") || "command";
setView(startView);
connect();
if (new URLSearchParams(location.search).get("demo") === "1") setTimeout(runDemo, 1500);
