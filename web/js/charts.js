// 2D instruments and charts on canvas, in the glass-cockpit palette.
export const C = {
  bg: "#04070B", surface: "#0A1119", raised: "#101A26", hair: "#172331", strong: "#2A3B4F",
  text: "#E9EFF5", dim: "#8C9DB2", faint: "#4E6075",
  twin: "#E255D4", cyan: "#3ED6F0", green: "#3BE07F", amber: "#FFB020", red: "#FF4B4B",
};
export const FONT = { mono: "JetBrains Mono, Consolas, monospace", cond: "Barlow Condensed, Arial Narrow, sans-serif" };

export function ctx2d(cv) {
  const dpr = Math.min(2, window.devicePixelRatio || 1);
  const w = Math.max(1, cv.clientWidth), h = Math.max(1, cv.clientHeight);
  if (cv.width !== Math.round(w * dpr) || cv.height !== Math.round(h * dpr)) { cv.width = Math.round(w * dpr); cv.height = Math.round(h * dpr); }
  const c = cv.getContext("2d");
  c.setTransform(dpr, 0, 0, dpr, 0, 0);
  c.clearRect(0, 0, w, h);
  return { c, w, h };
}
const rgba = (hex, a) => { const n = parseInt(hex.slice(1), 16); return `rgba(${n >> 16},${(n >> 8) & 255},${n & 255},${a})`; };
export { rgba };
function txt(c, s, x, y, { font = `10px ${FONT.mono}`, color = C.faint, align = "left", base = "alphabetic" } = {}) {
  c.font = font; c.fillStyle = color; c.textAlign = align; c.textBaseline = base; c.fillText(s, x, y);
}

// -------------------------------------------------------------- sensor tape
// Vertical moving-tape instrument (like an airspeed tape): the scale scrolls so the
// measured value sits at the centre pointer; the magenta bug marks the twin's value;
// the red band is the redline zone. Tolerance band (±3σ) shaded magenta.
export function drawTape(cv, { label, unit, meas, pred, sigma, lo, hi, span, dec, z, calibrating }) {
  const { c, w, h } = ctx2d(cv);
  const top = 22, bot = h - 34, mid = (top + bot) / 2, H = bot - top;
  const az = Math.abs(z || 0), col = calibrating ? C.dim : az > 6 ? C.red : az > 3 ? C.amber : C.text;
  c.fillStyle = C.bg; c.fillRect(0, top, w, H);
  c.strokeStyle = C.hair; c.strokeRect(0.5, top + 0.5, w - 1, H - 1);
  txt(c, label, w / 2, 14, { font: `600 11px ${FONT.cond}`, color: az > 3 && !calibrating ? col : C.dim, align: "center" });
  const pxPer = H / span;
  const Y = (v) => mid - (v - meas) * pxPer;
  c.save(); c.beginPath(); c.rect(0, top, w, H); c.clip();
  // redline zones
  if (hi != null) { const y = Y(hi); if (y > top) { c.fillStyle = rgba(C.red, 0.35); c.fillRect(0, top, 6, y - top); } }
  if (lo != null) { const y = Y(lo); if (y < bot) { c.fillStyle = rgba(C.red, 0.35); c.fillRect(0, y, 6, bot - y); } }
  // twin tolerance band
  if (sigma > 0 && !calibrating) { const a = Y(pred + 3 * sigma), b = Y(pred - 3 * sigma); c.fillStyle = rgba(C.twin, 0.14); c.fillRect(8, a, w - 8, b - a); }
  // ticks
  const step = niceStep(span / 6);
  const v0 = Math.floor((meas - span / 2) / step) * step;
  for (let v = v0; v <= meas + span / 2 + step; v += step / 2) {
    const y = Y(v), major = Math.abs((v / step) - Math.round(v / step)) < 1e-6;
    c.fillStyle = major ? C.faint : C.hair; c.fillRect(8, Math.round(y), major ? 10 : 5, 1);
    if (major) txt(c, fmt(v, step), 21, y + 3.5, { font: `9.5px ${FONT.mono}`, color: C.faint });
  }
  // twin bug
  if (!calibrating) {
    const y = Math.max(top + 5, Math.min(bot - 5, Y(pred)));
    c.fillStyle = C.twin; c.beginPath(); c.moveTo(w - 1, y - 6); c.lineTo(w - 11, y - 6); c.lineTo(w - 15, y); c.lineTo(w - 11, y + 6); c.lineTo(w - 1, y + 6); c.closePath(); c.fill();
  }
  c.restore();
  // centre pointer (measured)
  c.fillStyle = col; c.beginPath(); c.moveTo(6, mid); c.lineTo(14, mid - 6); c.lineTo(14, mid + 6); c.closePath(); c.fill();
  c.fillRect(14, mid - 0.75, w - 30, 1.5);
  // readout
  c.fillStyle = C.raised; c.fillRect(0, bot + 4, w, 28);
  c.strokeStyle = az > 3 && !calibrating ? col : C.strong; c.strokeRect(0.5, bot + 4.5, w - 1, 27);
  txt(c, meas.toFixed(dec), w / 2, bot + 17, { font: `500 13px ${FONT.mono}`, color: col, align: "center" });
  txt(c, calibrating ? unit : pred.toFixed(dec), w / 2, bot + 28, { font: `9.5px ${FONT.mono}`, color: calibrating ? C.faint : C.twin, align: "center" });
}
function niceStep(x) { const p = Math.pow(10, Math.floor(Math.log10(x))); const m = x / p; return (m < 1.5 ? 1 : m < 3.5 ? 2 : m < 7.5 ? 5 : 10) * p; }
function fmt(v, step) { return step >= 1 ? Math.round(v).toString() : v.toFixed(step >= 0.1 ? 1 : 2); }

// ------------------------------------------------------------ horizon band
// Horizon chart of a signed series (|z| folded into 3 layered bands of `band` σ each).
// Positive deviations in magenta tones, negative in red tones; the brightest layer is the worst.
export function drawHorizon(cv, values, band = 3) {
  const { c, w, h } = ctx2d(cv);
  c.fillStyle = C.bg; c.fillRect(0, 0, w, h);
  if (!values.length) return;
  const n = values.length, bw = w / Math.max(n, 60);
  const pos = ["#2a2346", "#6b3f8a", C.twin], neg = ["#3a1c26", "#8a2c3c", C.red];
  for (let i = 0; i < n; i++) {
    const v = values[i] || 0, a = Math.abs(v) / band, pal = v >= 0 ? pos : neg;
    for (let L = 0; L < 3; L++) {
      const f = Math.max(0, Math.min(1, a - L));
      if (f <= 0) break;
      c.fillStyle = pal[L]; c.fillRect(w - (n - i) * bw, h - f * h, Math.ceil(bw), f * h);
    }
  }
  c.fillStyle = C.hair; c.fillRect(0, h - 1, w, 1);
}

// -------------------------------------------------------------- focus chart
export function drawFocus(cv, hist, i, { lo, hi, dec, now, win = 240, unit }) {
  const { c, w, h } = ctx2d(cv);
  const L = 54, R = 10, T = 8, B = 22;
  const pts = hist.filter(p => p.t > now - win);
  c.fillStyle = C.bg; c.fillRect(L, T, w - L - R, h - T - B);
  if (pts.length < 2) { txt(c, "collecting…", w / 2, h / 2, { align: "center" }); return; }
  let mn = Infinity, mx = -Infinity;
  for (const p of pts) { const s = 3 * (p.sigma?.[i] || 0); mn = Math.min(mn, p.meas[i], p.pred[i] - s); mx = Math.max(mx, p.meas[i], p.pred[i] + s); }
  for (const lim of [lo, hi]) if (lim != null && Math.abs(lim - (mn + mx) / 2) < (mx - mn) * 1.6 + 1e-6) { mn = Math.min(mn, lim); mx = Math.max(mx, lim); }
  const pad = (mx - mn) * 0.1 + 1e-6; mn -= pad; mx += pad;
  const X = t => L + (w - L - R) * (t - (now - win)) / win, Y = v => T + (h - T - B) * (1 - (v - mn) / (mx - mn));
  // grid
  const step = niceStep((mx - mn) / 4);
  for (let v = Math.ceil(mn / step) * step; v <= mx; v += step) { c.fillStyle = C.hair; c.fillRect(L, Math.round(Y(v)), w - L - R, 1); txt(c, fmt(v, step), L - 6, Y(v) + 3.5, { align: "right" }); }
  for (let s = 0; s <= win; s += 60) { const x = X(now - win + s); c.fillStyle = C.hair; c.fillRect(Math.round(x), T, 1, h - T - B); txt(c, s === win ? "now" : `−${(win - s) / 60}m`, x, h - 6, { align: "center" }); }
  // anomaly shading where |z| > 3
  for (let k = 1; k < pts.length; k++) { const z = Math.abs(pts[k].z?.[i] || 0); if (z > 3) { c.fillStyle = rgba(z > 6 ? C.red : C.amber, 0.08); c.fillRect(X(pts[k - 1].t), T, X(pts[k].t) - X(pts[k - 1].t) + 1, h - T - B); } }
  // twin band
  c.beginPath();
  pts.forEach((p, k) => { const y = Y(p.pred[i] + 3 * (p.sigma?.[i] || 0)); k ? c.lineTo(X(p.t), y) : c.moveTo(X(p.t), y); });
  for (let k = pts.length - 1; k >= 0; k--) c.lineTo(X(pts[k].t), Y(pts[k].pred[i] - 3 * (pts[k].sigma?.[i] || 0)));
  c.closePath(); c.fillStyle = rgba(C.twin, 0.13); c.fill();
  const line = (f, col, wd, dash) => { c.beginPath(); c.setLineDash(dash || []); pts.forEach((p, k) => { const y = Y(f(p)); k ? c.lineTo(X(p.t), y) : c.moveTo(X(p.t), y); }); c.strokeStyle = col; c.lineWidth = wd; c.stroke(); c.setLineDash([]); };
  line(p => p.pred[i], C.twin, 1.6, [6, 4]);
  line(p => p.meas[i], C.text, 1.4);
  // redlines
  for (const lim of [lo, hi]) if (lim != null && lim > mn && lim < mx) { c.setLineDash([4, 4]); c.strokeStyle = C.red; c.lineWidth = 1; c.beginPath(); c.moveTo(L, Y(lim)); c.lineTo(w - R, Y(lim)); c.stroke(); c.setLineDash([]); txt(c, `REDLINE ${lim}`, L + 6, Y(lim) - 4, { color: C.red, font: `600 10px ${FONT.cond}` }); }
  // first anomaly marker
  const first = pts.find(p => Math.abs(p.z?.[i] || 0) > 6);
  if (first) { c.fillStyle = C.red; c.beginPath(); c.arc(X(first.t), Y(first.meas[i]), 4, 0, 7); c.fill(); }
  // last value label
  const last = pts[pts.length - 1];
  txt(c, last.meas[i].toFixed(dec), w - R - 4, Y(last.meas[i]) - 6, { align: "right", color: C.text, font: `500 11px ${FONT.mono}` });
}

// --------------------------------------------------------------- radar
export function drawRadar(cv, labels, now, sig, { title, sigLabel }) {
  const { c, w, h } = ctx2d(cv);
  const cx = w / 2, cy = h / 2 + 4, R = Math.min(w, h) / 2 - 34, n = labels.length;
  const ang = k => -Math.PI / 2 + k * 2 * Math.PI / n;
  for (const s of [0.25, 0.5, 0.75, 1]) {
    c.beginPath(); for (let k = 0; k <= n; k++) { const a = ang(k % n); const x = cx + Math.cos(a) * R * s, y = cy + Math.sin(a) * R * s; k ? c.lineTo(x, y) : c.moveTo(x, y); }
    c.strokeStyle = s === 1 ? C.strong : C.hair; c.lineWidth = 1; c.stroke();
  }
  for (let k = 0; k < n; k++) { const a = ang(k); c.strokeStyle = C.hair; c.beginPath(); c.moveTo(cx, cy); c.lineTo(cx + Math.cos(a) * R, cy + Math.sin(a) * R); c.stroke();
    txt(c, labels[k], cx + Math.cos(a) * (R + 16), cy + Math.sin(a) * (R + 16) + 4, { align: "center", font: `600 10.5px ${FONT.cond}`, color: C.dim }); }
  const poly = (vals, stroke, fill, dash) => {
    c.beginPath(); vals.forEach((v, k) => { const a = ang(k), r = R * Math.max(0.04, Math.min(1, v)); const x = cx + Math.cos(a) * r, y = cy + Math.sin(a) * r; k ? c.lineTo(x, y) : c.moveTo(x, y); }); c.closePath();
    if (fill) { c.fillStyle = fill; c.fill(); }
    c.setLineDash(dash || []); c.strokeStyle = stroke; c.lineWidth = 2; c.stroke(); c.setLineDash([]);
  };
  if (sig) poly(sig, C.amber, null, [4, 4]);
  if (now) poly(now, now.some(v => v > 0.04) ? C.red : C.dim, now.some(v => v > 0.04) ? rgba(C.red, 0.2) : rgba(C.dim, 0.08));
  txt(c, title, 4, h - 6, { color: C.faint, font: `10px ${FONT.mono}` });
  if (sigLabel) txt(c, sigLabel, w - 4, h - 6, { color: C.amber, font: `10px ${FONT.mono}`, align: "right" });
}

// ---------------------------------------------------------- attribution bars
export function drawBars(cv, rows, { title, posLabel, negLabel }) {
  const { c, w, h } = ctx2d(cv);
  if (!rows.length) { txt(c, title || "", w / 2, h / 2, { align: "center", color: C.faint, font: `11px ${FONT.mono}` }); return; }
  const L = 118, mid = L + (w - L - 8) / 2, half = (w - L - 8) / 2;
  const rh = Math.min(30, (h - 28) / rows.length);
  const mx = Math.max(...rows.map(r => Math.abs(r.v)), 1e-6);
  rows.forEach((r, k) => {
    const y = 6 + k * rh;
    txt(c, r.label, L - 8, y + rh / 2 + 4, { align: "right", font: `600 11px ${FONT.cond}`, color: C.dim });
    c.fillStyle = C.bg; c.fillRect(L, y + 4, w - L - 8, rh - 8);
    const len = half * Math.abs(r.v) / mx;
    c.fillStyle = r.v >= 0 ? r.color || C.amber : C.cyan;
    c.fillRect(r.v >= 0 ? mid : mid - len, y + 6, len, rh - 12);
  });
  c.fillStyle = C.strong; c.fillRect(mid, 4, 1, rows.length * rh);
  txt(c, negLabel || "", mid - 6, h - 6, { align: "right", color: C.cyan, font: `600 10.5px ${FONT.cond}` });
  txt(c, posLabel || "", mid + 6, h - 6, { color: C.amber, font: `600 10.5px ${FONT.cond}` });
}

// -------------------------------------------------------------- training curve
export function drawCurve(cv, hist, p = 1) {
  const { c, w, h } = ctx2d(cv);
  const n = Math.max(2, Math.round(hist.length * p)), e1 = hist[hist.length - 1].epoch;
  const X = e => 2 + (w - 4) * e / e1;
  const lo = Math.log10(0.02), hi = Math.log10(2.2);
  const Y = v => 4 + (h - 16) * (1 - (Math.log10(Math.max(0.02, v)) - lo) / (hi - lo));
  const g = c.createLinearGradient(0, 0, 0, h); g.addColorStop(0, rgba(C.cyan, 0.3)); g.addColorStop(1, rgba(C.cyan, 0));
  c.beginPath(); hist.slice(0, n).forEach((r, k) => k ? c.lineTo(X(r.epoch), Y(r.train_loss)) : c.moveTo(X(r.epoch), Y(r.train_loss)));
  c.lineTo(X(hist[n - 1].epoch), h - 12); c.lineTo(X(0), h - 12); c.closePath(); c.fillStyle = g; c.fill();
  const line = (f, col, dash) => { c.beginPath(); c.setLineDash(dash); hist.slice(0, n).forEach((r, k) => k ? c.lineTo(X(r.epoch), Y(f(r))) : c.moveTo(X(r.epoch), Y(f(r)))); c.strokeStyle = col; c.lineWidth = 1.5; c.stroke(); c.setLineDash([]); };
  line(r => r.train_loss, C.cyan, []); line(r => r.val_loss, C.twin, [4, 3]);
  txt(c, "loss (log) · train", 2, h - 1, { color: C.cyan, font: `10px ${FONT.mono}` });
  txt(c, "validation", w - 2, h - 1, { color: C.twin, font: `10px ${FONT.mono}`, align: "right" });
}

// -------------------------------------------------------------- confusion
export function drawConfusion(cv, M, names) {
  const { c, w, h } = ctx2d(cv);
  const k = M.length, L = 76, T = 4, cs = Math.min((w - L - 4) / k, (h - T - 18) / k);
  for (let i = 0; i < k; i++) {
    const tot = M[i].reduce((a, b) => a + b, 0) || 1;
    txt(c, names[i], L - 6, T + cs * i + cs / 2 + 4, { align: "right", font: `600 10.5px ${FONT.cond}`, color: C.dim });
    for (let j = 0; j < k; j++) {
      const v = M[i][j] / tot;
      c.fillStyle = i === j ? rgba(C.green, 0.15 + 0.75 * v) : v > 0 ? rgba(C.red, 0.35 + 0.65 * Math.sqrt(v)) : C.bg;
      c.fillRect(L + cs * j + 1, T + cs * i + 1, cs - 2, cs - 2);
      if (M[i][j] && cs > 22) txt(c, M[i][j] > 999 ? (M[i][j] / 1000).toFixed(1) + "k" : String(M[i][j]), L + cs * j + cs / 2, T + cs * i + cs / 2 + 3.5, { align: "center", color: v > 0.5 ? C.bg : C.text, font: `9.5px ${FONT.mono}` });
    }
  }
  txt(c, "predicted →", L, T + cs * k + 13, { font: `10px ${FONT.mono}` });
}

// ----------------------------------------------------- campaign strip plot
export function drawCampaign(cv, rows, colors, names, maxMin = 15) {
  const { c, w, h } = ctx2d(cv);
  const L = 92, R = 250, T = 4, B = 20;
  const rh = (h - T - B) / rows.length;
  const X = s => L + (w - L - R) * Math.min(1, Math.max(0, s / 60 / maxMin));
  for (let m = 0; m <= maxMin; m += 3) { const x = X(m * 60); c.fillStyle = C.hair; c.fillRect(Math.round(x), T, 1, h - T - B); txt(c, `${m} min`, x, h - 5, { align: "center" }); }
  rows.forEach((r, k) => {
    const y = T + k * rh + rh / 2;
    txt(c, names[k], L - 8, y + 4, { align: "right", font: `600 11px ${FONT.cond}`, color: C.dim });
    let seed = 1 + k * 97;
    const jit = () => ((seed = (seed * 16807) % 2147483647) / 2147483647 - 0.5) * rh * 0.55;
    for (const v of r.leads) { c.fillStyle = rgba(colors[k], 0.75); c.beginPath(); c.arc(X(v), y + jit(), 2.1, 0, 7); c.fill(); }
    if (r.leads.length) {
      const s = [...r.leads].sort((a, b) => a - b), q = f => s[Math.floor(f * (s.length - 1))];
      c.fillStyle = rgba(C.text, 0.85); c.fillRect(X(q(0.25)), y - 1, X(q(0.75)) - X(q(0.25)), 2);
      c.fillRect(X(q(0.5)) - 1, y - rh * 0.32, 2, rh * 0.64);
    }
    const right = r.leads.length ? `${r.detected}/${r.n} found · median ${Math.round(r.median / 6) / 10} min` : `${r.detected}/${r.n} found · redline never fired`;
    txt(c, right, w - R + 10, y + 4, { font: `10px ${FONT.mono}`, color: r.leads.length ? C.text : C.amber });
  });
}

// --------------------------------------------------------- scheduler trace
const LANES = [[1, "nadi_twin"], [0, "nadi_engine"], [4, "nadi_super"], [2, "nadi_diag"], [3, "nadi_bridge"]];
export function drawTrace(cv, ev, { now, winMs, procs }) {
  const { c, w, h } = ctx2d(cv);
  const L = 150, R = 8, T = 4, B = 18, lh = (h - T - B) / LANES.length;
  const X = t => L + (w - L - R) * (1 - (now - t) / winMs);
  const grid = winMs <= 250 ? 10 : winMs <= 1200 ? 100 : 500;
  for (let g = 0; g <= winMs; g += grid) { const x = X(now - g); c.fillStyle = g % (grid * 5) === 0 ? C.strong : C.hair; c.fillRect(Math.round(x), T, 1, h - T - B); if (g % (grid * (winMs <= 250 ? 5 : 2)) === 0) txt(c, g === 0 ? "now" : `−${g} ms`, x, h - 4, { align: "center" }); }
  LANES.forEach(([who, name], k) => {
    const y = T + k * lh;
    c.fillStyle = C.hair; c.fillRect(L, Math.round(y + lh - 1), w - L - R, 1);
    const p = procs?.[who];
    txt(c, name, 8, y + lh / 2, { font: `500 12px ${FONT.mono}`, color: C.text });
    txt(c, p || "", 8, y + lh / 2 + 14, { font: `600 10.5px ${FONT.cond}`, color: who === 2 ? C.amber : C.faint });
  });
  const minW = 1.5;
  for (const e of ev) {
    if (e.t0 + e.dur < now - winMs || e.t0 > now) continue;
    const k = LANES.findIndex(l => l[0] === e.who); if (k < 0) continue;
    const y = T + k * lh + 6, hh = lh - 13;
    const x0 = X(e.t0), x1 = X(e.t0 + e.dur);
    let col = e.who === 1 ? C.cyan : e.who === 2 ? C.amber : C.dim, a = 1, yy = y, hy = hh;
    if (e.kind === 1) { const low = e.prio <= 10; a = low ? 0.35 : 0.95; if (low) { yy = y + hh * 0.55; hy = hh * 0.45; } }
    if (e.kind === 2) { col = C.red; }
    c.fillStyle = rgba(col, a);
    c.fillRect(x0, yy, Math.max(minW, x1 - x0), hy);
    if (e.kind === 2) txt(c, "RESTART", x0 + 4, y + 10, { color: C.red, font: `600 10px ${FONT.cond}` });
  }
}

// -------------------------------------------------------------- oscilloscope
export function drawScope(cv, periods, { target = 10, span = 0.3 }) {
  const { c, w, h } = ctx2d(cv);
  const L = 58, R = 6, T = 4, B = 16;
  c.fillStyle = C.bg; c.fillRect(L, T, w - L - R, h - T - B);
  const Y = v => T + (h - T - B) * (0.5 - (v - target) / (2 * span));
  for (let k = -2; k <= 2; k++) { const v = target + k * span / 2; c.fillStyle = k === 0 ? C.strong : C.hair; c.fillRect(L, Math.round(Y(v)), w - L - R, 1); txt(c, k === 0 ? `${target.toFixed(3)}` : `${k > 0 ? "+" : "−"}${Math.abs(k * span / 2 * 1000).toFixed(0)} µs`, L - 6, Y(v) + 3.5, { align: "right" }); }
  for (let g = 1; g < 10; g++) { c.fillStyle = C.hair; c.fillRect(Math.round(L + (w - L - R) * g / 10), T, 1, h - T - B); }
  if (periods.length < 2) return;
  const n = periods.length, X = i => L + (w - L - R) * i / (n - 1);
  c.beginPath();
  periods.forEach((p, i) => { const y = Math.max(T, Math.min(h - B, Y(p))); i ? c.lineTo(X(i), y) : c.moveTo(X(i), y); });
  c.strokeStyle = C.cyan; c.lineWidth = 1.3; c.shadowColor = C.cyan; c.shadowBlur = 6; c.stroke(); c.shadowBlur = 0;
  periods.forEach((p, i) => { if (Math.abs(p - target) > span) { c.fillStyle = C.red; c.fillRect(X(i) - 1, p > target ? T : h - B - 6, 3, 6); } });
  txt(c, `${n} cycles · ${(n * target / 1000).toFixed(1)} s`, w - R - 4, h - 3, { align: "right" });
}

export function drawHist(cv, bins, { binUs = 25 }) {
  const { c, w, h } = ctx2d(cv);
  const L = 8, R = 8, T = 18, B = 18;
  const tot = bins.reduce((a, b) => a + b, 0) || 1, n = bins.length, bw = (w - L - R) / n;
  const lmax = Math.log10(1 + tot);
  bins.forEach((v, i) => {
    const bh = v > 0 ? Math.max(2, (h - T - B) * Math.log10(1 + v) / lmax) : 0;
    c.fillStyle = i === 0 ? C.green : i < 4 ? C.cyan : C.amber;
    c.fillRect(L + i * bw + 1, h - B - bh, bw - 2, bh);
  });
  c.fillStyle = C.strong; c.fillRect(L, h - B, w - L - R, 1);
  txt(c, "0", L, h - 4); txt(c, `${binUs * 4} µs`, L + 4 * bw, h - 4, { align: "center" }); txt(c, `≥${binUs * (n - 1)} µs`, w - R, h - 4, { align: "right" });
  txt(c, `${(100 * bins[0] / tot).toFixed(2)}% within ${binUs} µs`, w - R, 11, { align: "right", color: C.text, font: `500 11px ${FONT.mono}` });
}
