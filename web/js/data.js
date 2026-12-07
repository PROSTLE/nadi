// Nadi dashboard - data layer.
// Live: Server-Sent Events from nadi_bridge (/api/stream, 5 Hz).
// Replay: a recorded session (data/replay.json) played back at real speed,
// used when the page is opened without a running Nadi (for example a hosted demo).

export const CH = ["rpm", "map", "egt", "cht", "oilt", "oilp", "ff", "vib"];
export const CH_LABEL = {
  rpm: "Engine speed", map: "Manifold pressure", egt: "Exhaust gas temp", cht: "Head temp",
  oilt: "Oil temp", oilp: "Oil pressure", ff: "Fuel flow", vib: "Vibration",
};
export const CH_DEC = { rpm: 0, map: 1, egt: 0, cht: 1, oilt: 1, oilp: 0, ff: 1, vib: 2 };
export const FAULT_PART = {
  oil_filter_clog: "oilFilter", turbo_degradation: "turbo", wastegate_stuck: "wastegate",
  induction_leak: "intake", ignition_misfire: "cyl3", coolant_loss: "radiator",
  egt_sensor_drift: "egtProbe",
};

const listeners = new Set();
export const store = {
  mode: "connecting",          // live | replay | connecting | offline
  s: null,                     // latest snapshot
  prev: null,
  hist: [],                    // 1 Hz samples {t, meas, pred, sigma, z, zf, cusum, level}
  events: [],                  // {t, kind, text}
  recording: null,             // array of snapshots while recording
};

export function onUpdate(fn) { listeners.add(fn); return () => listeners.delete(fn); }

function pushEvent(t, kind, text) {
  store.events.unshift({ t, kind, text, wall: Date.now() });
  if (store.events.length > 200) store.events.pop();
}

function diffEvents(p, s) {
  const H = s.health, L = p ? p.health : null;
  const name = (i) => CH_LABEL[CH[i]] || "";
  if (!p) {
    if (H.alert_t >= 0) pushEvent(H.alert_t, "alert", `Nadi alert: ${name(H.alert_ch)}`);
    if (H.redline_t >= 0) pushEvent(H.redline_t, "redline", `Redline alarm: ${name(H.redline_ch)}`);
    pushEvent(H.t, "info", `Connected (${store.mode})`);
    return;
  }
  if (L.level !== H.level) pushEvent(H.t, H.level === "ALERT" ? "alert" : "info", `Health ${L.level} → ${H.level}${H.level === "ALERT" ? ` · ${name(H.alert_ch)}` : ""}`);
  if (L.redline_t < 0 && H.redline_t >= 0) pushEvent(H.t, "redline", `Redline alarm: ${name(H.redline_ch)}`);
  if (p.diag.cls !== s.diag.cls && s.diag.cls !== "none") pushEvent(H.t, "diag", `Diagnosis: ${s.diag.label} (${Math.round(s.diag.confidence * 100)}%)`);
  if (p.truth.fault !== s.truth.fault) pushEvent(H.t, "inject", s.truth.fault === "none" ? "Engine repaired" : `Fault injected: ${s.truth.fault.replaceAll("_", " ")}`);
  s.procs.forEach((q, k) => {
    if (p.procs[k] && q.restarts > p.procs[k].restarts) pushEvent(H.t, "restart", `${q.name} restarted: ${q.reason}`);
  });
  if (H.t + 1 < L.t) pushEvent(H.t, "info", "New flight");
}

function ingest(s) {
  const p = store.s;
  if (p && s.health.t + 1 < p.health.t) { store.hist = []; }
  diffEvents(p, s);
  store.prev = p;
  store.s = s;
  const H = s.health;
  const last = store.hist[store.hist.length - 1];
  if (H.t > 0 && (!last || H.t > last.t)) {
    store.hist.push({ t: H.t, meas: H.meas, pred: H.pred, sigma: H.sigma, z: H.z, zf: H.zf || H.z,
                      cusum: H.cusum, level: H.level, inputs: s.inputs });
    if (store.hist.length > 1800) store.hist.shift();
  }
  if (store.recording) store.recording.push(s);
  for (const fn of listeners) { try { fn(s, p); } catch (e) { console.error(e); } }
}

// ------------------------------------------------------------------ live --
let es = null;
async function startLive() {
  try {
    const h = await fetch("/api/history", { cache: "no-store" }).then(r => r.ok ? r.json() : []);
    if (Array.isArray(h) && h.length) store.hist = h.map(x => ({ ...x, z: [], zf: [], cusum: [] }));
  } catch (e) { /* no history */ }
  return new Promise((resolve) => {
    let opened = false;
    es = new EventSource("/api/stream");
    es.onopen = () => { opened = true; store.mode = "live"; resolve(true); };
    es.onmessage = (e) => { try { ingest(JSON.parse(e.data)); } catch (err) { console.error(err); } };
    es.onerror = () => {
      es.close();
      if (!opened) { resolve(false); return; }
      store.mode = "connecting";
      setTimeout(startLive, 1500);
    };
    setTimeout(() => { if (!opened) { es.close(); resolve(false); } }, 2500);
  });
}

// ---------------------------------------------------------------- replay --
let replay = null;
async function startReplay(url) {
  const r = await fetch(url, { cache: "no-store" });
  if (!r.ok) return false;
  const frames = await r.json();
  if (!frames.length) return false;
  store.mode = "replay";
  replay = { frames, i: 0, t0: performance.now(), speed: 1 };
  const step = () => {
    const R = replay;
    const wall0 = R.frames[0]._wall || 0;
    const elapsed = (performance.now() - R.t0) / 1000 * R.speed;
    while (R.i < R.frames.length && ((R.frames[R.i]._wall || 0) - wall0) <= elapsed) ingest(R.frames[R.i++]);
    if (R.i >= R.frames.length) { R.i = 0; R.t0 = performance.now(); store.hist = []; }
    setTimeout(step, 100);
  };
  step();
  return true;
}

export function replaySpeed(x) { if (replay) { replay.speed = x; } }

// --------------------------------------------------------------- actions --
export async function act(url) {
  if (store.mode !== "live") { pushEvent(store.s ? store.s.health.t : 0, "info", "Replay mode: actions are disabled"); return; }
  try { await fetch(url, { method: "POST" }); } catch (e) { console.error(e); }
}
export const injectFault = (id, ramp) => act(`/api/fault?type=${id}&ramp=${ramp}`);
export const chaos = (cmd) => act(`/api/chaos?cmd=${cmd}`);
export const newFlight = () => act("/api/reset");

export function startRecording() { store.recording = []; }
export function stopRecording() {
  const rec = store.recording || [];
  store.recording = null;
  const t0 = Date.now();
  // timestamps by arrival order at 5 Hz
  rec.forEach((f, i) => { f._wall = i * 0.2; });
  const blob = new Blob([JSON.stringify(rec)], { type: "application/json" });
  const a = document.createElement("a");
  a.href = URL.createObjectURL(blob);
  a.download = `nadi-replay-${t0}.json`;
  a.click();
}

export async function connect() {
  const params = new URLSearchParams(location.search);
  if (params.get("replay")) return startReplay(params.get("replay"));
  if (await startLive()) return true;
  if (await startReplay("data/replay.json")) return true;
  store.mode = "offline";
  for (const fn of listeners) fn(null, null);
  return false;
}
