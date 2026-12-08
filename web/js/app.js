// Nadi glass-cockpit command centre: views, instruments and the guided demo.
import { createStage, setActiveView } from "./stage.js";
import { CH, CH_LABEL, CH_DEC, FAULT_PART, store, onUpdate, connect, injectFault, chaos, newFlight, act,
         startRecording, stopRecording, trace } from "./data.js";
import { buildEngine, PARTS } from "./engine3d.js";
import { buildFlight } from "./flight3d.js";
import { buildEmbedding, buildResidualSurface, buildSkyline, CLASS_COLORS } from "./viz3d.js";
import { C, ctx2d, drawTape, drawHorizon, drawFocus, drawRadar, drawBars, drawCurve, drawConfusion, drawCampaign,
         drawTrace, drawScope, drawHist } from "./charts.js";

const $ = (s, r = document) => r.querySelector(s);
const $$ = (s, r = document) => [...r.querySelectorAll(s)];
const hex = (n) => "#" + n.toString(16).padStart(6, "0");
const FAULT_IDS = ["none", "oil_filter_clog", "turbo_degradation", "wastegate_stuck", "induction_leak", "ignition_misfire", "coolant_loss", "egt_sensor_drift"];
const FAULT_SHORT = ["NONE", "OIL FILTER", "TURBO WEAR", "WASTEGATE", "BOOST LEAK", "MISFIRE CYL 3", "COOLANT LOSS", "EGT SENSOR"];
const SHORTCH = { rpm: "RPM", map: "MAP", egt: "EGT", cht: "CHT", oilt: "OIL T", oilp: "OIL P", ff: "FUEL", vib: "VIB" };
const UNIT = { rpm: "rpm", map: "kPa", egt: "°C", cht: "°C", oilt: "°C", oilp: "kPa", ff: "L/h", vib: "g" };
const TAPE_SPAN = { rpm: 1200, map: 40, egt: 300, cht: 60, oilt: 50, oilp: 300, ff: 20, vib: 1.2 };
const LV_COL = { CALIBRATING: C.dim, NOMINAL: C.green, WATCH: C.amber, ALERT: C.red };
const LV_WORD = { CALIBRATING: "LEARNING", NOMINAL: "NOMINAL", WATCH: "CAUTION", ALERT: "ALERT" };

const fmtT = (t) => { t = Math.max(0, Math.round(t)); return `${String(Math.floor(t / 60)).padStart(2, "0")}:${String(t % 60).padStart(2, "0")}`; };
const fmtDur = (s) => s >= 60 ? `${Math.floor(s / 60)}:${String(Math.round(s % 60)).padStart(2, "0")}` : `0:${String(Math.round(s)).padStart(2, "0")}`;
function toast(msg) { const t = $("#toast"); t.textContent = msg; t.classList.add("on"); clearTimeout(toast.h); toast.h = setTimeout(() => t.classList.remove("on"), 2600); }
const calibrating = (s) => s.health.level === "CALIBRATING";

// ================================================================ annunciator
$("#annCells").innerHTML = CH.map(c => `<span class="cell" data-c="${c}">${SHORTCH[c]}</span>`).join("");
function renderAnn(s) {
  const H = s.health;
  $$("#ann .cell").forEach((el, i) => {
    const az = Math.abs(H.z[i] ?? 0), cal = calibrating(s);
    el.classList.toggle("watch", !cal && az > 3 && az <= 6);
    el.classList.toggle("alert", !cal && az > 6);
    el.classList.toggle("redline", H.redline_now && H.redline_ch === i);
  });
}

// ====================================================================== views
const views = {};
let current = null;
function setView(v) {
  if (v === current) return;
  current = v;
  $$(".view").forEach(el => el.classList.toggle("on", el.id === "v-" + v));
  $$("#tabs button").forEach(b => b.classList.toggle("on", b.dataset.view === v));
  setActiveView(v);
  if (!views[v]) views[v] = BUILD[v]();
  views[v].onShow?.();
  if (store.s) views[v].render?.(store.s);
}
$$("#tabs button").forEach(b => b.addEventListener("click", () => setView(b.dataset.view)));

// ------------------------------------------------------------------- COMMAND
function buildCommand() {
  const stage = createStage($("#s-flight"), { view: "command", shadows: true, bloom: 0.35, bloomThreshold: 0.92, fov: 42, far: 12000, camera: [16, 6, 22], environment: false });
  const flight = buildFlight(stage);
  stage.update = (dt, t) => { flight.update(store.s, dt, t); camTick(dt); };
  // camera presets (relative to the aircraft); orbit = free
  let cam = "chase";
  const presets = { chase: [-11, 4.5, 17], side: [24, 2.5, -2] };
  function camTick(dt) {
    if (cam === "orbit") return;
    const p = presets[cam], tgt = stage.controls.target;
    const want = { x: tgt.x + p[0], y: tgt.y + p[1], z: tgt.z + p[2] };
    const k = Math.min(1, dt * 1.2);
    stage.camera.position.x += (want.x - stage.camera.position.x) * k;
    stage.camera.position.y += (want.y - stage.camera.position.y) * k;
    stage.camera.position.z += (want.z - stage.camera.position.z) * k;
  }
  stage.controls.addEventListener("start", () => { cam = "orbit"; $$("#camSeg button").forEach(b => b.classList.toggle("on", b.dataset.c === "orbit")); });
  $$("#camSeg button").forEach(b => b.addEventListener("click", () => { cam = b.dataset.c; $$("#camSeg button").forEach(x => x.classList.toggle("on", x === b)); }));

  $("#tapes").innerHTML = CH.map(c => `<canvas data-c="${c}" title="${CH_LABEL[c]}"></canvas>`).join("");
  $$("#tapes canvas").forEach(cv => cv.addEventListener("click", () => { views.twin ||= BUILD.twin(); views.twin.select(CH.indexOf(cv.dataset.c)); setView("twin"); }));

  let ramp = 240;
  $$("#rampSeg button").forEach(b => b.addEventListener("click", () => { ramp = +b.dataset.r; $$("#rampSeg button").forEach(x => x.classList.toggle("on", x === b)); }));
  $("#faults").innerHTML = FAULT_IDS.slice(1).map((f, k) => `<button data-f="${f}">${FAULT_SHORT[k + 1]}</button>`).join("");
  $$("#faults button").forEach(b => b.addEventListener("click", () => { injectFault(b.dataset.f, ramp); toast(`Injecting ${b.textContent} over ${ramp} s`); }));
  $("#repairBtn").addEventListener("click", () => { act("/api/fault?type=clear&ramp=0"); toast("Engine repaired"); });
  $("#newFlightBtn").addEventListener("click", () => { newFlight(); toast("New flight: back to the runway"); });

  function render(s) {
    const H = s.health, D = s.diag, lv = H.level, cal = calibrating(s);
    $("#hWord").textContent = LV_WORD[lv]; $("#hWord").style.color = LV_COL[lv];
    const wc = H.worst >= 0 ? CH_LABEL[CH[H.worst]] : "";
    $("#hWhat").textContent = cal ? `Fitting the twin to this engine · ${Math.round(H.calib * 100)}%`
      : lv === "NOMINAL" ? "Every sensor agrees with the twin" : lv === "WATCH" ? `${wc} is drifting from the twin` : `${wc} has left the twin's envelope`;
    const ev = cal ? H.calib : Math.min(2, H.score) / 2;
    $("#evFill").style.width = `${ev * 100}%`;
    $("#evFill").style.background = cal ? C.dim : H.score >= 1 ? C.red : H.score >= 0.5 ? C.amber : C.strong;
    $("#evL").textContent = cal ? `CALIBRATION ${Math.round(H.calib * 100)}%` : `EVIDENCE ${H.score.toFixed(2)}`;
    const on = D.cls !== "none" && D.alive;
    $("#kCause").textContent = !D.alive ? "restarting…" : on ? `${D.label.toUpperCase()} ${Math.round(D.confidence * 100)}%` : (lv === "ALERT" || lv === "WATCH") ? "gathering evidence" : "—";
    $("#kCause").style.color = on ? C.red : "";
    $("#kCheck").textContent = on ? (PARTS[FAULT_PART[D.cls]]?.name ?? "—").toUpperCase() : "—";
    $("#kCheck").style.color = on ? C.red : "";
    $("#kTtl").textContent = (lv === "WATCH" || lv === "ALERT") && D.ttl_s > 0 && D.ttl_s < 1e5 ? `${fmtDur(D.ttl_s)} · ${SHORTCH[CH[D.ttl_ch]] ?? ""}` : cal ? "—" : "NONE IN SIGHT";
    const alt = Math.round(s.inputs.alt_m), kt = Math.round(s.inputs.tas_ms * 1.944);
    $("#kPhase").textContent = alt < 1 ? (kt > 3 ? `TAKE-OFF ROLL · ${kt} KT` : "RUN-UP ON RUNWAY") : `${alt} M · ${kt} KT · THR ${Math.round(s.inputs.throttle * 100)}%`;
    // tapes
    $$("#tapes canvas").forEach((cv, i) => {
      const c = CH[i], ch = s.channels?.[i] || {};
      drawTape(cv, { label: SHORTCH[c], unit: UNIT[c], meas: H.meas[i] ?? 0, pred: H.pred[i] ?? 0, sigma: H.sigma[i] ?? 0, lo: ch.lo, hi: ch.hi,
        span: TAPE_SPAN[c], dec: CH_DEC[c], z: H.z[i], calibrating: cal });
    });
    $$("#faults button").forEach(b => b.classList.toggle("on", s.truth.fault === b.dataset.f));
    // early warning
    if (H.alert_t >= 0 && H.redline_t >= 0) {
      const L = H.redline_t - H.alert_t;
      $("#leadV").textContent = L >= 0 ? `+${fmtDur(L)}` : "—"; $("#leadV").style.color = L >= 0 ? C.text : C.red;
      $("#leadT").textContent = L >= 0 ? "Nadi warned this long before the redline alarm" : "The redline alarm fired first";
    } else if (H.alert_t >= 0) {
      $("#leadV").textContent = `+${fmtDur(H.t - H.alert_t)}`; $("#leadV").style.color = C.amber;
      $("#leadT").textContent = "Nadi alert raised · redline alarm still silent";
    } else { $("#leadV").textContent = cal ? "—" : "0:00"; $("#leadV").style.color = C.faint; $("#leadT").textContent = cal ? "Twin still learning this engine" : "No deviation from the twin"; }
    drawTimeline(s);
  }
  function drawTimeline(s) {
    const { c, w, h } = ctx2d($("#timeline"));
    const hist = store.hist, H = s.health, tmax = Math.max(900, H.t + 60);
    $("#tlSub").textContent = `T+00 → T+${Math.round(tmax / 60)} MIN`;
    const X = (t) => 2 + (w - 4) * t / tmax, bot = h - 14, top = 2;
    c.font = "9.5px JetBrains Mono, monospace";
    for (let m = 0; m * 60 <= tmax; m += tmax > 2400 ? 10 : 5) { const x = X(m * 60); c.fillStyle = C.hair; c.fillRect(Math.round(x), top, 1, bot - top); c.fillStyle = C.faint; c.fillText(`${m}m`, x + 2, h - 2); }
    hist.forEach((p, i) => { const n = hist[i + 1]; const x0 = X(p.t), x1 = n ? X(n.t) : X(H.t);
      c.fillStyle = LV_COL[p.level] || C.strong; c.globalAlpha = p.level === "NOMINAL" ? 0.4 : p.level === "CALIBRATING" ? 0.25 : 0.9; c.fillRect(x0, bot - 4, Math.max(1, x1 - x0 + 0.5), 4); });
    c.globalAlpha = 1;
    c.beginPath();
    hist.forEach((p, i) => { const mz = p.z && p.z.length ? Math.min(12, Math.max(...p.z.map(Math.abs))) : 0; const y = bot - 6 - (bot - 6 - top) * mz / 12; i ? c.lineTo(X(p.t), y) : c.moveTo(X(p.t), y); });
    c.strokeStyle = C.cyan; c.lineWidth = 1.2; c.stroke();
    let row = 0;
    const mark = (t, col, label) => { if (t < 0) return; const x = X(t); c.fillStyle = col; c.fillRect(x - 0.75, top, 1.5, bot - top); c.font = "600 10px Barlow Condensed, sans-serif"; const tw = c.measureText(label).width; c.fillText(label, x + 4 + tw > w ? x - tw - 4 : x + 4, top + 9 + 11 * row++); };
    if (s.truth.fault !== "none" && s.truth.onset_t > 0) mark(s.truth.onset_t, C.dim, "FAULT STARTS");
    mark(H.alert_t, C.amber, "NADI ALERT");
    mark(H.redline_t, C.red, "REDLINE ALARM");
    c.fillStyle = C.text; c.fillRect(X(H.t), top, 1, bot - top);
  }
  return { render };
}

// -------------------------------------------------------------------- ENGINE
function buildEngineView() {
  const stage = createStage($("#s-engine"), { view: "engine", shadows: true, bloom: 0.4, bloomThreshold: 0.92, envIntensity: 0.55, exposure: 0.9, fov: 38, camera: [4.6, 2.8, 5.6], target: [0, -0.1, 0], background: 0x04070B });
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
    $("#partName").textContent = p ? PARTS[p].name.toUpperCase() : "ROTAX 914-CLASS";
    $("#partInfo").textContent = p ? PARTS[p].info : "Turbocharged flat-four, liquid-cooled heads, dry-sump oil, 2.43:1 propeller gearbox. Every colour, flow and speed here is driven by the live sensor stream.";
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
    const H = s.health, D = s.diag, cal = calibrating(s);
    const fp = D.cls !== "none" ? FAULT_PART[D.cls] : null;
    $$("button", list).forEach(b => b.classList.toggle("fault", b.dataset.p === fp));
    const p = selected ? PARTS[selected] : fp ? PARTS[fp] : null;
    const show = p ? [CH.indexOf(p.ch)] : [0, 2, 3, 5];
    $("#partKv").innerHTML = show.map(i => { const c = CH[i], z = H.z[i] ?? 0, az = Math.abs(z);
      return `<div class="readout"><span class="n">${CH_LABEL[c]}</span><span class="v" style="color:${!cal && az > 6 ? C.red : !cal && az > 3 ? C.amber : C.text}">${H.meas[i].toFixed(CH_DEC[c])} <small style="font-size:11px;color:${C.faint}">${UNIT[c]}</small></span><span class="t">TWIN ${H.pred[i].toFixed(CH_DEC[c])}</span><span class="z">${cal ? "twin learning" : `deviation ${z >= 0 ? "+" : ""}${z.toFixed(1)}σ`}</span></div>`; }).join("")
      + (fp ? `<div class="readout"><span class="n" style="color:${C.red}">Suspect part</span><span class="v" style="color:${C.red};font-size:15px">${PARTS[fp].name.toUpperCase()}</span></div>` : "");
  }
  return { render, toggle, select };
}

// ---------------------------------------------------------------------- TWIN
function buildTwin() {
  let sel = null, ml = null;
  fetch("data/ml.json").then(r => r.json()).then(j => ml = j).catch(() => {});
  $("#rank").innerHTML = CH.map((c, i) => `<div class="rk" data-i="${i}"><div><div class="n">${SHORTCH[c]}</div><div class="z">—</div></div><canvas></canvas><div><div class="ev">CUSUM</div><div class="eb"><i></i></div></div></div>`).join("");
  $$("#rank .rk").forEach(el => el.addEventListener("click", () => select(+el.dataset.i)));
  function select(i) { sel = i; if (store.s) render(store.s); }
  const stage = createStage($("#s-surface"), { view: "twin", bloom: 0.3, fov: 40, camera: [12, 10, 15], target: [0, 0.6, 0], envIntensity: 0.3, background: 0x04070B });
  const surf = buildResidualSurface(stage, CH);
  stage.update = (dt, t) => surf.update(store.s, dt, t, store.hist);
  function render(s) {
    const H = s.health, cal = calibrating(s), hist = store.hist;
    // evidence per channel = |cusum| (1 = alert threshold); sort rows by it
    const ev = CH.map((c, i) => Math.abs(H.cusum?.[i] ?? 0));
    const order = CH.map((c, i) => i).sort((a, b) => ev[b] - ev[a] || Math.abs(H.z[b] ?? 0) - Math.abs(H.z[a] ?? 0));
    const rank = $("#rank");
    order.forEach((i, k) => { const el = rank.querySelector(`.rk[data-i="${i}"]`); if (rank.children[k] !== el) rank.insertBefore(el, rank.children[k]); });
    const focus = sel ?? (cal ? 5 : order[0]);
    const win = hist.filter(p => p.t > H.t - 240);
    $$("#rank .rk").forEach(el => {
      const i = +el.dataset.i, z = H.z[i] ?? 0, az = Math.abs(z);
      el.classList.toggle("sel", i === focus);
      el.classList.toggle("watch", !cal && az > 3 && az <= 6); el.classList.toggle("alert", !cal && az > 6);
      el.querySelector(".z").textContent = cal ? "learning" : `${z >= 0 ? "+" : ""}${z.toFixed(1)}σ`;
      const e = Math.min(1, ev[i]); const bar = el.querySelector(".eb i");
      bar.style.width = `${e * 100}%`; bar.style.background = ev[i] >= 1 ? C.red : ev[i] >= 0.5 ? C.amber : C.cyan;
      drawHorizon(el.querySelector("canvas"), win.map(p => (p.zf && p.zf.length ? p.zf[i] : p.z && p.z.length ? p.z[i] : 0)), 3);
    });
    const c = CH[focus], ch = s.channels?.[focus] || {};
    $("#focusTitle").textContent = `Focus · ${CH_LABEL[c]} (${UNIT[c]})`;
    drawFocus($("#focus"), hist, focus, { lo: ch.lo, hi: ch.hi, dec: CH_DEC[c], now: H.t, win: 240, unit: UNIT[c] });
    // fingerprint: |zf| per channel normalised; learned weight profile of the diagnosed class
    const zf = H.zf && H.zf.length ? H.zf : H.z;
    const mx = Math.max(...zf.map(Math.abs), 1e-6);
    const active = !cal && (H.level === "WATCH" || H.level === "ALERT" || mx > 2);
    const nowV = active ? zf.map(v => Math.abs(v) / mx) : zf.map(() => 0.04);
    let sig = null, sigLabel = "";
    const k = FAULT_IDS.indexOf(s.diag.cls);
    if (ml && k > 0) { const w = ml.weights[k - 1].slice(0, 8).map(Math.abs), m = Math.max(...w); sig = w.map(v => v / m); sigLabel = `┄ ${FAULT_SHORT[k]} learned profile`; }
    drawRadar($("#radar"), CH.map(c => SHORTCH[c]), nowV, sig, { title: active ? "solid = deviation now" : "no deviation", sigLabel });
  }
  return { render, select };
}

// ------------------------------------------------------------------- LEARNING
function buildLearn() {
  const st = { ml: null, emb: null, sky: null, mode: "emb", camp: null };
  const note = {
    emb: "Each dot is one sample of the twin's residual pattern from simulated faulty flights, reduced from 16 features to 3 by PCA. The white dot is this engine, live: during a fault it travels into the cloud of the cause.",
    sky: "Every bar is one held-out test flight with a fault. Height = how long before the conventional redline alarm Nadi warned. Translucent = the redline alarm never fired at all.",
  };
  const setMode = (m) => {
    st.mode = m;
    $$("#learnSeg button").forEach(b => b.classList.toggle("on", b.dataset.m === m));
    $("#s-emb").classList.toggle("on", m === "emb"); $("#s-sky").classList.toggle("on", m === "sky");
    $("#embNote").textContent = note[m];
    $("#embSub").textContent = m === "emb" ? "PCA of training samples" : "350 held-out test flights";
    if (m === "sky" && !st.sky) fetch("data/scoreboard.json").then(r => r.json()).then(b => {
      const s2 = createStage($("#s-sky"), { view: "learn", bloom: 0.15, bloomThreshold: 0.95, envIntensity: 0.2, exposure: 0.85, fov: 42, camera: [15, 10, 17], target: [0, 1.4, 0], autoRotate: 0.3, background: 0x04070B });
      st.sky = buildSkyline(s2, b);
    });
  };
  $$("#learnSeg button").forEach(b => b.addEventListener("click", () => setMode(b.dataset.m)));
  $("#probs").innerHTML = FAULT_IDS.slice(1).map((f, k) => `<div><span>${FAULT_SHORT[k + 1]}</span><span class="b"><i style="background:${hex(CLASS_COLORS[k + 1])}"></i></span><span>0%</span></div>`).join("");

  fetch("data/ml.json").then(r => r.json()).then(ml => {
    st.ml = ml;
    const s1 = createStage($("#s-emb"), { view: "learn", bloom: 0.7, fov: 45, camera: [5.5, 3.5, 6.5], autoRotate: 0.5, background: 0x04070B });
    st.emb = buildEmbedding(s1, ml);
    s1.update = (dt, t) => st.emb.update(store.s, dt, t);
    $("#mAcc").textContent = (ml.holdout_accuracy * 100).toFixed(2) + "%";
    $("#mN").textContent = ml.n_samples.toLocaleString();
    $("#mEp").textContent = (ml.history[ml.history.length - 1].epoch + 1).toLocaleString();
    animate(); drawConfusion($("#cConf"), ml.confusion, FAULT_SHORT.slice(1));
  }).catch(e => console.error(e));
  fetch("data/campaign.json").then(r => r.json()).then(c => { st.camp = c; drawCamp(); }).catch(() => {});
  function drawCamp() {
    const c = st.camp; if (!c) return;
    $("#campTitle").textContent = `Test campaign · ${c.missions.toLocaleString()} held-out flights`;
    $("#campSub").textContent = `${c.healthy_flights} healthy flights (${c.healthy_hours} h): ${c.false_alerts} false alerts · lead over redline alarm`;
    drawCampaign($("#camp"), c.faults, c.faults.map((f, k) => hex(CLASS_COLORS[k + 1])), FAULT_SHORT.slice(1));
  }
  let prog = 0;
  function animate() { prog = 0; const step = () => { prog = Math.min(1, prog + 0.015); drawCurve($("#cLoss"), st.ml.history, prog); if (prog < 1) requestAnimationFrame(step); }; step(); }
  function render(s) {
    const D = s.diag, H = s.health, act = H.level === "WATCH" || H.level === "ALERT";
    $("#pState").textContent = !D.alive ? "process restarting" : act ? `run #${D.runs.toLocaleString()}` : "idle · engine healthy";
    $$("#probs > div").forEach((el, k) => { const p = act ? (D.prob[k + 1] ?? 0) : 0; el.querySelector("i").style.width = `${Math.round(p * 100)}%`; el.lastElementChild.textContent = `${Math.round(p * 100)}%`; });
    // explanation: contribution of each feature to the winning class's logit (weight × feature)
    const ml = st.ml, k = FAULT_IDS.indexOf(D.cls);
    if (ml && act && k > 0 && H.zf?.length && H.cusum?.length) {
      const n1 = Math.hypot(...H.zf) + 1e-6, n2 = Math.hypot(...H.cusum) + 1e-6;
      const f = [...H.zf.map(v => v / n1), ...H.cusum.map(v => v / n2)];
      const rows = f.map((v, i) => ({ label: `${i < 8 ? "dir" : "cusum"} · ${SHORTCH[CH[i % 8]]}`, v: ml.weights[k - 1][i] * v, color: hex(CLASS_COLORS[k]) }))
        .sort((a, b) => Math.abs(b.v) - Math.abs(a.v)).slice(0, 9);
      $("#whySub").textContent = `${FAULT_SHORT[k]} · ${Math.round(D.confidence * 100)}%`;
      drawBars($("#why"), rows, { posLabel: `toward ${FAULT_SHORT[k]} ▸`, negLabel: "◂ against" });
    } else {
      $("#whySub").textContent = "feature × weight";
      drawBars($("#why"), [], { title: act ? "gathering evidence…" : "No deviation: nothing to explain" });
    }
  }
  setMode("emb");
  return { render, setMode, onShow() { if (st.ml) { animate(); drawConfusion($("#cConf"), st.ml.confusion, FAULT_SHORT.slice(1)); } drawCamp(); } };
}

// ----------------------------------------------------------------------- QNX
function buildQnx() {
  let winMs = 1000;
  $$("#winSeg button").forEach(b => b.addEventListener("click", () => { winMs = +b.dataset.w; $$("#winSeg button").forEach(x => x.classList.toggle("on", x === b)); }));
  $$("#p-procs .chaosrow button").forEach(b => b.addEventListener("click", () => startChaos(b.dataset.c)));
  const log = [];
  let running = null;
  function periodsIn(t0, t1) {
    const tw = trace.ev.filter(e => e.who === 1 && e.t0 >= t0 && e.t0 <= t1).sort((a, b) => a.t0 - b.t0);
    const p = []; for (let i = 1; i < tw.length; i++) { const d = tw[i].t0 - tw[i - 1].t0; if (d > 0.5 && d < 50) p.push(d); }   // skip gaps and the seam where a recording loops
    return p;
  }
  // longest gap between two activations of process `who` (no gap filter: a starved process shows up here)
  function maxGap(who, t0, t1) {
    const ev = trace.ev.filter(e => e.who === who && e.t0 >= t0 && e.t0 <= t1);
    let g = 0; for (let i = 1; i < ev.length; i++) g = Math.max(g, ev[i].t0 - ev[i - 1].t0);
    return ev.length > 1 ? g : null;
  }
  function startChaos(cmd) {
    if (store.mode !== "live") { toast("Chaos tests need a live Nadi"); return; }
    const t0 = performance.now();
    const before = periodsIn(t0 - 4000, t0);
    chaos(cmd); toast(`Chaos: ${cmd}`);
    running = { cmd, t0, before };
    setTimeout(() => {
      const after = periodsIn(t0, performance.now());
      const stat = (a) => a.length ? { max: Math.max(...a), late: a.filter(x => x > 15).length, n: a.length } : null;
      const A = stat(after), Bf = stat(before);
      const esc = cmd === "escalate" && store.s && store.s.diag.esc ? { ...store.s.diag.esc, bus: maxGap(0, t0, performance.now()) } : null;
      log.unshift({ cmd, A, B: Bf, esc, at: new Date().toLocaleTimeString() });
      running = null; drawLog();
    }, cmd === "hog" ? 16000 : cmd === "escalate" ? 7000 : 6000);
  }
  function drawLog() {
    $("#chaosLog").innerHTML = (running ? [`<div><b>${running.cmd.toUpperCase()}</b> running… measuring the twin</div>`] : []).concat(log.map(l =>
      l.esc ? `<div>${l.at} <b>ESCALATE</b> · diag asked for priority ${l.esc.req}, ran at <b style="color:${l.esc.got >= l.esc.req ? C.red : C.cyan}">${l.esc.got}</b>${l.esc.got >= l.esc.req ? " · GRANTED" : " · refused by the OS"} · longest sensor-bus gap ${l.esc.bus != null ? l.esc.bus.toFixed(0) : "—"} ms · twin worst period ${l.A ? l.A.max.toFixed(3) : "—"} ms</div>`
      : `<div>${l.at} <b>${l.cmd.toUpperCase()}</b> · twin worst period ${l.A ? l.A.max.toFixed(3) : "—"} ms (before ${l.B ? l.B.max.toFixed(3) : "—"}) · late ${l.A ? l.A.late : 0}/${l.A ? l.A.n : 0}</div>`)).join("") + campaign;
  }
  // results of the recorded chaos campaign on the target (tools/chaos_campaign.py)
  let campaign = "";
  fetch("data/qnx_chaos.json").then(r => r.ok ? r.json() : null).then(d => {
    if (!d) return;
    const by = {};
    for (const r of d.rows) { const k = `${r.test}/${r.phase}`; (by[k] ||= []).push(r); }
    const worst = k => by[k] ? Math.max(...by[k].map(r => r.max_ms ?? 0)) : null;
    const late = k => by[k] ? by[k].reduce((a, r) => a + r.late, 0) : 0;
    const cyc = k => by[k] ? by[k].reduce((a, r) => a + r.cycles, 0) : 0;
    const line = (k, label) => by[k] ? `<div><b>${label}</b> · twin worst period ${worst(k).toFixed(3)} ms · late ${late(k)}/${cyc(k).toLocaleString()}</div>` : "";
    campaign = `<div style="color:${C.cyan}">RECORDED CAMPAIGN ON ${d.os === "QNX" ? "QNX 8.0" : d.os} · ${d.repeats}× EACH</div>`
      + line("baseline/baseline", "BASELINE") + line("cpu_hog/during", "DURING CPU HOG") + line("hang/during", "DURING HANG") + line("crash/during", "DURING CRASH");
    drawLog();
  }).catch(() => {});
  drawLog();
  const lastR = {};
  function render(s) {
    const R = s.rt;
    $("#rtAvg").textContent = `${(R.period_avg / 1000).toFixed(3)} ms`;
    $("#rtMiss").textContent = `${R.misses}/${R.loops.toLocaleString()}`;
    $("#rtExec").textContent = `${R.exec_avg.toFixed(1)} µs`;
    const pol = { 0: `${R.policy} ${R.prio}`, 1: "FIFO 55", 2: `${s.diag.policy} 20→5`, 3: "FIFO 10" };
    $("#procRows").innerHTML = s.procs.map((q, i) => {
      const fl = q.since_restart_s >= 0 && q.since_restart_s < 6;
      const cpus = q.runmask == null ? "—" : q.runmask ? [...Array(64).keys()].filter(c => (BigInt(q.runmask) >> BigInt(c)) & 1n).join(",") : "any";
      const sec = q.sectype && q.sectype !== "-" ? ` title="security type ${q.sectype}"` : "";
      return `<tr class="${fl ? "flash" : ""}"${sec}><td>${q.name}</td><td>${[`FIFO 55`, `${R.policy.replace("SCHED_", "")} ${R.prio}`, `${(s.diag.policy || "").replace("SCHED_", "")}`, "FIFO 10"][i]}</td><td>${cpus}</td><td>${q.pid}</td><td>${q.restarts}${q.restarts ? ` · ${q.reason}` : ""}</td></tr>`;
    }).join("");
    s.procs.forEach(q => lastR[q.name] = q.restarts);
    $("#respSub").textContent = s.os === "QNX" ? "|period − 10 ms| · since boot · QNX 8.0" : `|period − 10 ms| · since boot · ${s.os}`;
    drawHist($("#resp"), R.hist, { binUs: 25 });
    if (running) drawLog();
    procsLabel = { 1: `${R.policy.replace("SCHED_", "")} ${R.prio} · ${R.timer}`, 0: "FIFO 55 · sensor bus", 4: "FIFO 40 · watchdog", 2: `${(s.diag.policy || "").replace("SCHED_", "")} · budget 20/100 ms`, 3: "FIFO 10 · ground link" };
  }
  let procsLabel = {};
  // the trace and oscilloscope redraw every frame for smooth scrolling
  function frame() {
    requestAnimationFrame(frame);
    if (current !== "qnx") return;
    const now = performance.now() - 250;          // draw slightly behind real time so polled events have arrived
    $("#traceSub").textContent = trace.source === "live" ? "live from every process, via shared memory" : trace.source !== "none" ? trace.source : "no trace yet";
    drawTrace($("#trace"), trace.ev, { now, winMs, procs: procsLabel });
    const per = periodsIn(now - 2000, now);
    // scale to the data: ±0.3 ms on quiet hardware, wider when the host (e.g. a VM) is noisy
    const dev = per.length ? per.map(p => Math.abs(p - 10)).sort((a, b) => a - b)[Math.floor(per.length * 0.98)] : 0;
    const span = dev < 0.25 ? 0.3 : dev < 0.9 ? 1 : 3;
    drawScope($("#scope"), per, { target: 10, span });
    if (per.length) $("#rtJit").textContent = `${(Math.max(...per.map(p => Math.abs(p - 10))) * 1000).toFixed(0)} µs`;
  }
  requestAnimationFrame(frame);
  return { render };
}

const BUILD = { command: buildCommand, engine: buildEngineView, twin: buildTwin, learn: buildLearn, qnx: buildQnx };

// ================================================================ top bar
onUpdate((s) => {
  if (!s) { $("#offline").classList.add("on"); $("#linkChip").textContent = "OFFLINE"; return; }
  $("#offline").classList.remove("on");
  const H = s.health;
  $("#clock").innerHTML = `T+${fmtT(s.t)}<small>${s.warp > 1 ? `SIM ×${s.warp} WHILE LEARNING` : "REAL TIME"}</small>`;
  const lv = $("#lvl"); lv.className = "chip " + H.level; lv.textContent = LV_WORD[H.level];
  const link = $("#linkChip");
  link.textContent = store.mode === "live" ? `${s.os === "QNX" ? "QNX 8.0" : "LINUX DEV"} · LIVE` : store.mode === "replay" ? "REPLAY · QNX 8.0" : store.mode;
  $("#flightId").textContent = `engine twin · ${s.os === "QNX" ? "running on QNX 8.0" : s.os}`;
  $("#events").innerHTML = store.events.slice(0, 40).map(e => `<li class="${e.kind}"><time>T+${fmtT(e.t)}</time><span>${e.text}</span></li>`).join("");
  $("#evCount").textContent = `${store.events.length}`;
  renderAnn(s);
  if (views[current]?.render) views[current].render(s);
});

// ============================================================ guided demo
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
  $("#demoBtn").textContent = "■ STOP DEMO";
  const N = 10;
  try {
    setView("command");
    if (store.mode === "live" && store.s && store.s.t > 20) { newFlight(); await sleep(1500); }   // always start on the runway
    cap(1, N, "A medium-altitude drone on the runway. Its <b>turbocharged piston engine</b> is watched by Nadi, running on board on <b>QNX 8.0</b>: a physics twin predicts every engine sensor, <b>100 times a second</b>.");
    await wait(9000); if (!demo) return;
    if (store.s?.health.level === "CALIBRATING") {
      cap(2, N, "Take-off and climb. The first minutes are for <b>learning this particular engine</b>: no two engines are alike, so the twin calibrates itself to this one (shown 8× faster).");
      await waitFor(s => s.health.level !== "CALIBRATING", 75000); if (!demo) return;
    }
    setView("engine"); views.engine.toggle("xray", true); views.engine.toggle("spin", true);
    cap(3, N, "The engine, live: head and exhaust colours are the measured temperatures; oil, coolant, exhaust and fuel flows and the propeller speed all come from the sensor stream.");
    await wait(9000); if (!demo) return;
    views.engine.toggle("spin", false); views.engine.toggle("xray", false);
    if (store.mode === "live") injectFault("oil_filter_clog", 150);
    setView("twin");
    cap(4, N, "We inject a <b>slowly clogging oil filter</b>. Oil pressure sags a little, oil temperature creeps up. Every sensor is still far from its redline, so a normal alarm stays silent.");
    await waitFor(s => s.health.level === "WATCH" || s.health.level === "ALERT", 150000); if (!demo) return;
    cap(5, N, "But the twin knows what oil pressure <b>should</b> be at this power and altitude. The gap leaves the magenta tolerance band, and oil pressure jumps to the top of the anomaly ranking.");
    await waitFor(s => s.health.level === "ALERT", 120000); if (!demo) return;
    setView("engine");
    cap(6, N, "<b>Alert.</b> Nadi names the likely cause and lights up the part to check, so the crew knows what to inspect before the next flight.");
    await wait(8000); if (!demo) return;
    setView("learn"); views.learn.setMode("emb");
    cap(7, N, "Why it thinks so: the live residual pattern lands in the <b>oil-filter cluster</b>, and the bars show which features pushed the model to that answer.");
    await wait(10000); if (!demo) return;
    setView("command");
    cap(8, N, "Back in the cockpit view: the early-warning panel counts how long Nadi has been warning while the conventional redline alarm is still silent.");
    const fired = await waitFor(s => s.health.redline_t >= 0, 90000); if (!demo) return;
    if (fired) {
      const H = store.s.health;
      cap(8, N, `The conventional redline alarm fires only now: <b>${fmtDur(H.redline_t - H.alert_t)} after Nadi</b>. In a slow real-world fault that gap is minutes: land, inspect, replace a filter instead of an engine.`);
      await wait(9000); if (!demo) return;
    }
    setView("qnx");
    cap(9, N, "Why QNX: this is the live scheduler trace from the aircraft. We <b>crash the diagnosis process</b>: the supervisor restarts it, and the twin's 10 ms beat in the top lane never stops.");
    if (store.mode === "live") $("#p-procs .chaosrow button[data-c=crash]").click();
    await wait(10000); if (!demo) return;
    if (store.mode === "live") $("#p-procs .chaosrow button[data-c=hog]").click();
    cap(10, N, "Now diagnosis <b>hogs the CPU</b>. QNX's sporadic scheduler gives it 20 ms per 100 ms at priority 20, then drops it to priority 5. The twin's period stays at 10.000 ms.");
    await wait(14000);
  } finally { stopDemo(); }
}
function stopDemo() {
  demo = null;
  document.body.classList.remove("demo-on");
  $("#caption").classList.remove("on");
  $("#demoBtn").textContent = "▶ GUIDED DEMO";
}
$("#demoBtn").addEventListener("click", runDemo);

// =============================================================== controls
$("#recBtn").addEventListener("click", () => {
  const b = $("#recBtn");
  if (store.recording) { stopRecording(); b.classList.remove("on"); b.textContent = "● REC"; toast("Replay file downloaded"); }
  else { startRecording(); b.classList.add("on"); b.textContent = "■ STOP REC"; toast("Recording the session"); }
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

const params = new URLSearchParams(location.search);
setView(params.get("view") || "command");
connect();
if (params.get("demo") === "1") setTimeout(runDemo, 1500);
