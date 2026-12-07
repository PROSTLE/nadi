// 3D data views: ML embedding, residual surface, mission skyline, QNX process graph.
import { THREE, mat } from "./stage.js";
import { CSS2DObject } from "three/addons/renderers/CSS2DRenderer.js";

const RED = new THREE.Color(0xef5b4c);
export const CLASS_COLORS = [0x7d8896, 0xf0a33a, 0x5aa9e6, 0xc678dd, 0x4fd1c5, 0xf25f5c, 0x7b8cff, 0xa3be8c];
export const CLASS_LABELS = ["none", "Oil filter clogging", "Turbo degradation", "Wastegate stuck", "Boost leak",
  "Ignition misfire", "Coolant loss", "EGT sensor drift"];

function tag(html, cls = "") {
  const d = document.createElement("div");
  d.className = "tag3d " + cls; d.innerHTML = html;
  return new CSS2DObject(d);
}

function axes(scene, size, labels) {
  const g = new THREE.Group();
  const m = new THREE.LineBasicMaterial({ color: 0x2A3B4F });
  const dirs = [[size, 0, 0], [0, size, 0], [0, 0, size]];
  dirs.forEach((d, i) => {
    const geo = new THREE.BufferGeometry().setFromPoints([new THREE.Vector3(-d[0], -d[1], -d[2]), new THREE.Vector3(...d)]);
    g.add(new THREE.Line(geo, m));
    if (labels) { const l = tag(labels[i], "axis"); l.position.set(...d.map(v => v * 1.08)); g.add(l); }
  });
  const grid = new THREE.GridHelper(size * 2, 12, 0x172331, 0x172331);
  grid.position.y = -size; g.add(grid);
  scene.add(g);
  return g;
}

// --------------------------------------------------------------- embedding
export function buildEmbedding(stage, ml) {
  const S = stage.scene;
  S.add(new THREE.AmbientLight(0xffffff, 0.6));
  const pts = ml.points;
  let mx = 0;
  pts.forEach(p => { mx = Math.max(mx, Math.abs(p[0]), Math.abs(p[1]), Math.abs(p[2])); });
  const k = 3 / mx;
  axes(S, 3.3, [`PC1 · ${(ml.pca.explained[0] * 100).toFixed(0)}%`, `PC2 · ${(ml.pca.explained[1] * 100).toFixed(0)}%`, `PC3 · ${(ml.pca.explained[2] * 100).toFixed(0)}%`]);
  const geo = new THREE.BufferGeometry();
  const pos = new Float32Array(pts.length * 3), col = new Float32Array(pts.length * 3);
  const c = new THREE.Color();
  const centroids = {};
  pts.forEach((p, i) => {
    pos.set([p[0] * k, p[1] * k, p[2] * k], i * 3);
    c.setHex(CLASS_COLORS[p[3]]); col.set([c.r, c.g, c.b], i * 3);
    const C = (centroids[p[3]] ||= [0, 0, 0, 0]);
    C[0] += p[0] * k; C[1] += p[1] * k; C[2] += p[2] * k; C[3]++;
  });
  geo.setAttribute("position", new THREE.BufferAttribute(pos, 3));
  geo.setAttribute("color", new THREE.BufferAttribute(col, 3));
  const sprite = (() => {
    const cv = document.createElement("canvas"); cv.width = cv.height = 64;
    const g = cv.getContext("2d"); const gr = g.createRadialGradient(32, 32, 0, 32, 32, 32);
    gr.addColorStop(0, "rgba(255,255,255,1)"); gr.addColorStop(0.4, "rgba(255,255,255,0.8)"); gr.addColorStop(1, "rgba(255,255,255,0)");
    g.fillStyle = gr; g.fillRect(0, 0, 64, 64);
    return new THREE.CanvasTexture(cv);
  })();
  const cloud = new THREE.Points(geo, new THREE.PointsMaterial({ size: 0.09, vertexColors: true, map: sprite, transparent: true, depthWrite: false, opacity: 0.85 }));
  S.add(cloud);
  for (const [cls, C] of Object.entries(centroids)) {
    const l = tag(`<span style="color:#${CLASS_COLORS[cls].toString(16).padStart(6, "0")}">●</span> ${CLASS_LABELS[cls]}`, "cluster");
    const cv = new THREE.Vector3(C[0] / C[3], C[1] / C[3], C[2] / C[3]);
    const away = cv.clone().setY(0).normalize().multiplyScalar(0.55);
    l.position.copy(cv).add(away).add(new THREE.Vector3(0, 0.35, 0)); S.add(l);
  }
  // live point + trail
  const live = new THREE.Mesh(new THREE.SphereGeometry(0.09, 20, 14), new THREE.MeshBasicMaterial({ color: 0xffffff }));
  const liveRing = new THREE.Mesh(new THREE.RingGeometry(0.16, 0.19, 40), new THREE.MeshBasicMaterial({ color: 0xffffff, side: THREE.DoubleSide, transparent: true }));
  live.add(liveRing);
  const liveTag = tag("LIVE", "live"); liveTag.position.set(0, -0.35, 0); live.add(liveTag);
  S.add(live);
  const N = 80, tg = new THREE.BufferGeometry();
  tg.setAttribute("position", new THREE.BufferAttribute(new Float32Array(N * 3), 3));
  const trail = new THREE.Line(tg, new THREE.LineBasicMaterial({ color: 0xffffff, transparent: true, opacity: 0.6 }));
  S.add(trail);
  const tp = [];
  stage.camera.position.set(5.5, 3.5, 6.5);
  let target = new THREE.Vector3();

  function project(H) {
    const zf = H.zf || H.z, u = H.cusum;
    const n1 = Math.hypot(...zf) + 1e-6, n2 = Math.hypot(...u) + 1e-6;
    const f = [...zf.map(v => v / n1), ...u.map(v => v / n2)];
    const out = [0, 0, 0];
    for (let j = 0; j < 3; j++) for (let i = 0; i < 16; i++) out[j] += (f[i] - ml.pca.mean[i]) * ml.pca.components[j][i];
    return out.map(v => v * k);
  }

  function update(s, dt, t) {
    liveRing.lookAt(stage.camera.position);
    liveRing.scale.setScalar(1 + 0.25 * Math.sin(t * 4));
    if (!s) return;
    const H = s.health;
    const active = H.level === "ALERT" || H.level === "WATCH";
    if (active && H.cusum && H.cusum.length) target.set(...project(H)); else target.set(0, -2.9, 0);
    live.position.lerp(target, Math.min(1, dt * 3));
    const cls = s.diag && s.diag.cls !== "none" ? CLASS_LABELS.findIndex((l, i) => i > 0 && s.diag.cls === ["none", "oil_filter_clog", "turbo_degradation", "wastegate_stuck", "induction_leak", "ignition_misfire", "coolant_loss", "egt_sensor_drift"][i]) : 0;
    const colr = active && cls > 0 ? CLASS_COLORS[cls] : 0xffffff;
    live.material.color.setHex(colr); liveRing.material.color.setHex(colr);
    liveTag.element.innerHTML = active ? `LIVE · ${cls > 0 ? CLASS_LABELS[cls] : "evidence building"}` : "LIVE · healthy (no deviation to classify)";
    tp.unshift(live.position.clone()); if (tp.length > N) tp.pop();
    const a = tg.attributes.position.array;
    for (let i = 0; i < N; i++) { const p = tp[Math.min(i, tp.length - 1)]; a.set([p.x, p.y, p.z], i * 3); }
    tg.attributes.position.needsUpdate = true;
  }
  return { update };
}

// --------------------------------------------------------- residual surface
export function buildResidualSurface(stage, channels) {
  const S = stage.scene;
  S.add(new THREE.AmbientLight(0xffffff, 0.5));
  const d1 = new THREE.DirectionalLight(0xffffff, 1.2); d1.position.set(3, 6, 4); S.add(d1);
  const NC = channels.length, NT = 120, W = 8, D = 12;
  const geo = new THREE.PlaneGeometry(W, D, NC - 1, NT - 1);
  geo.rotateX(-Math.PI / 2);
  const col = new Float32Array(geo.attributes.position.count * 3);
  geo.setAttribute("color", new THREE.BufferAttribute(col, 3));
  const surf = new THREE.Mesh(geo, new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.5, metalness: 0.1, side: THREE.DoubleSide }));
  S.add(surf);
  const wire = new THREE.LineSegments(new THREE.WireframeGeometry(geo), new THREE.LineBasicMaterial({ color: 0x3ED6F0, transparent: true, opacity: 0.08 }));
  S.add(wire);
  // threshold plane at |z| = 4 sigma
  const thr = new THREE.Mesh(new THREE.PlaneGeometry(W, D), new THREE.MeshBasicMaterial({ color: 0xe0a43a, transparent: true, opacity: 0.04, side: THREE.DoubleSide, depthWrite: false }));
  thr.rotation.x = -Math.PI / 2; S.add(thr);
  const hscale = 0.35, maxz = 12;
  thr.position.y = 4 * hscale;
  const thrTag = tag("4σ", "axis"); thrTag.position.set(W / 2 + 0.3, 4 * hscale, -D / 2); S.add(thrTag);
  channels.forEach((c, i) => {
    const l = tag(c.toUpperCase(), "axis"); l.position.set(-W / 2 + i * W / (NC - 1), -0.2, D / 2 + 0.5); S.add(l);
  });
  const nowTag = tag("now", "axis"); nowTag.position.set(-W / 2 - 0.6, 0, D / 2); S.add(nowTag);
  const pastTag = tag("−2 min", "axis"); pastTag.position.set(-W / 2 - 0.6, 0, -D / 2); S.add(pastTag);
  stage.camera.position.set(12, 10, 15);
  const c = new THREE.Color();
  function refresh(hist) {
    const pos = geo.attributes.position;
    const recent = hist.slice(-NT);
    for (let r = 0; r < NT; r++) {
      const h = recent[recent.length - NT + r];   // r=NT-1 is newest (front, +z)
      for (let j = 0; j < NC; j++) {
        const idx = r * NC + j;
        const z = h && h.z && h.z.length ? Math.min(maxz, Math.abs(h.z[j])) : 0;
        pos.setY(idx, z * hscale);
        const x = z / 8;
        if (x < 0.25) c.setRGB(0.063, 0.10, 0.15, THREE.SRGBColorSpace); else if (x < 0.5) c.setRGB(0.15, 0.45, 0.55, THREE.SRGBColorSpace);
        else if (x < 0.75) c.setRGB(1.0, 0.69, 0.13, THREE.SRGBColorSpace); else c.setRGB(1.0, 0.29, 0.29, THREE.SRGBColorSpace);
        col.set([c.r, c.g, c.b], idx * 3);
      }
    }
    pos.needsUpdate = true; geo.attributes.color.needsUpdate = true; geo.computeVertexNormals();
    wire.geometry.dispose(); wire.geometry = new THREE.WireframeGeometry(geo);
  }
  let lastLen = -1;
  function update(s, dt, t, hist) { if (hist && hist.length !== lastLen) { lastLen = hist.length; refresh(hist); } }
  return { update };
}

// -------------------------------------------------------- mission skyline
export function buildSkyline(stage, board) {
  const S = stage.scene;
  S.add(new THREE.AmbientLight(0xffffff, 0.55));
  const d1 = new THREE.DirectionalLight(0xffffff, 1.3); d1.position.set(-4, 8, 6); S.add(d1);
  const faults = ["oil_filter_clog", "turbo_degradation", "wastegate_stuck", "induction_leak", "ignition_misfire", "coolant_loss", "egt_sensor_drift"];
  const g = new THREE.Group(); S.add(g);
  const floor = new THREE.Mesh(new THREE.PlaneGeometry(16, 14), new THREE.MeshStandardMaterial({ color: 0x0A1119, roughness: 1 }));
  floor.rotation.x = -Math.PI / 2; floor.position.set(0, -0.01, 0); S.add(floor);
  faults.forEach((f, fi) => {
    const runs = board.runs.filter(r => r.fault === f && r.nadi != null && r.nadi >= r.onset)
      .sort((a, b) => (b.lead ?? 1e9) - (a.lead ?? 1e9));
    const x = -6.6 + fi * 2.2;
    runs.forEach((r, i) => {
      const z = -6 + i * 0.27;
      const never = r.lead == null;
      const h = never ? 4.6 : Math.max(0.05, r.lead / 60 * 0.3);
      const m = new THREE.Mesh(new THREE.BoxGeometry(0.22, h, 0.2),
        never ? new THREE.MeshStandardMaterial({ color: CLASS_COLORS[fi + 1], transparent: true, opacity: 0.16, roughness: 0.6, depthWrite: false })
              : new THREE.MeshStandardMaterial({ color: CLASS_COLORS[fi + 1], roughness: 0.6, metalness: 0.0, envMapIntensity: 0.2 }));
      m.position.set(x, h / 2, z); g.add(m);
    });
    const l = tag(`${["Oil filter", "Turbo", "Wastegate", "Boost leak", "Misfire", "Coolant", "EGT sensor"][fi]}<br><small>${runs.length} missions</small>`, "axis");
    l.position.set(x, 0, 7); S.add(l);
  });
  // minute ticks
  for (let m = 2; m <= 14; m += 4) {
    const y = m * 0.3;
    const line = new THREE.Line(new THREE.BufferGeometry().setFromPoints([new THREE.Vector3(-7.8, y, -6.3), new THREE.Vector3(7.8, y, -6.3)]), new THREE.LineBasicMaterial({ color: 0x2c3642 }));
    S.add(line);
    const l = tag(`${m} min earlier`, "axis"); l.position.set(-8.6, y, -6.3); S.add(l);
  }
  const note = tag("translucent: the redline alarm never fired in that flight", "axis"); note.position.set(0, 5.0, -6.3); S.add(note);
  stage.camera.position.set(15, 10, 17);
  return { update() {} };
}

// --------------------------------------------------------- QNX process graph
export function buildQnxGraph(stage) {
  const S = stage.scene;
  S.add(new THREE.AmbientLight(0xffffff, 0.5));
  const d1 = new THREE.DirectionalLight(0xffffff, 1.2); d1.position.set(2, 8, 6); S.add(d1);
  const nodes = {
    nadi_super:  { p: [-4.2, 2.6, 0], sub: "supervisor · FIFO 40", c: 0x9fb3c8 },
    nadi_engine: { p: [-4.2, 0, 0], sub: "engine bus · FIFO 55", c: 0x9fb3c8 },
    shm:         { p: [-1.2, 0, 0], sub: "shared memory · seqlock", c: 0x55606d, kind: "bus" },
    nadi_twin:   { p: [1.4, 2.6, 0], sub: "TWIN · FIFO 60 · pulse 10 ms", c: 0x3fb68b, big: true },
    nadi_diag:   { p: [1.4, -2.4, 0], sub: "diagnosis · SPORADIC 20→5", c: 0x9fb3c8 },
    nadi_bridge: { p: [4.4, 0, 0], sub: "ground link · FIFO 10", c: 0x9fb3c8 },
    "/dev/nadi/health": { p: [4.4, 2.8, 0], sub: "resource manager", c: 0x6e8fb3, kind: "dev" },
    "/dev/nadi/fault":  { p: [-4.2, -2.5, 0], sub: "resource manager", c: 0x6e8fb3, kind: "dev" },
    dashboard:   { p: [6.9, 0, 0], sub: "operator", c: 0x55606d, kind: "dev" },
  };
  const objs = {};
  for (const [name, n] of Object.entries(nodes)) {
    let geo;
    if (n.kind === "bus") geo = new THREE.CylinderGeometry(0.35, 0.35, 3.2, 32).rotateZ(0).rotateX(0);
    else if (n.kind === "dev") geo = new THREE.OctahedronGeometry(0.38, 0);
    else geo = new THREE.BoxGeometry(n.big ? 1.6 : 1.3, n.big ? 0.9 : 0.75, 0.6);
    const m = new THREE.Mesh(geo, new THREE.MeshStandardMaterial({ color: 0x1c242d, roughness: 0.45, metalness: 0.3, emissive: n.c, emissiveIntensity: n.big ? 0.45 : 0.18 }));
    m.userData.e0 = new THREE.Color(n.c);
    m.add(new THREE.LineSegments(new THREE.EdgesGeometry(geo), new THREE.LineBasicMaterial({ color: n.c, transparent: true, opacity: 0.9 })));
    m.position.set(...n.p);
    if (n.kind === "bus") m.rotation.z = Math.PI / 2;
    S.add(m);
    const l = tag(`<b>${name}</b><i>${n.sub}</i>`, "node"); l.position.set(0, n.kind === "bus" ? 0.7 : 0.75, 0);
    if (n.kind === "bus") { l.position.set(0, 0, 0); const holder = new THREE.Object3D(); holder.position.set(n.p[0], n.p[1] + 0.75, 0); holder.add(l); S.add(holder); }
    else m.add(l);
    objs[name] = { m, l, n };
  }
  const edges = [
    ["nadi_engine", "shm", 100, 0x9fb3c8], ["shm", "nadi_twin", 100, 0x3fb68b], ["nadi_twin", "shm", 1, 0x3fb68b],
    ["shm", "nadi_diag", 4, 0x9fb3c8], ["nadi_diag", "shm", 4, 0x9fb3c8], ["shm", "nadi_bridge", 5, 0x6e8fb3],
    ["nadi_bridge", "dashboard", 5, 0x6e8fb3], ["nadi_twin", "/dev/nadi/health", 0.5, 0x6e8fb3],
    ["/dev/nadi/fault", "nadi_engine", 0.2, 0xe0a43a], ["nadi_super", "nadi_engine", 0.3, 0x55606d],
    ["nadi_super", "nadi_twin", 0.3, 0x55606d], ["nadi_super", "nadi_diag", 0.3, 0x55606d],
  ];
  const pulses = [];
  edges.forEach(([a, b, rate, color]) => {
    const A = new THREE.Vector3(...nodes[a].p), B = new THREE.Vector3(...nodes[b].p);
    const mid = A.clone().add(B).multiplyScalar(0.5); mid.z += (a < b ? 0.6 : -0.6);
    const curve = new THREE.QuadraticBezierCurve3(A, mid, B);
    S.add(new THREE.Line(new THREE.BufferGeometry().setFromPoints(curve.getPoints(30)), new THREE.LineBasicMaterial({ color: 0x2c3642 })));
    const n = Math.max(1, Math.min(8, Math.round(Math.log2(rate + 1) * 2)));
    for (let i = 0; i < n; i++) {
      const p = new THREE.Mesh(new THREE.SphereGeometry(0.06, 10, 8), new THREE.MeshBasicMaterial({ color }));
      p.userData = { curve, u: i / n, speed: 0.15 + Math.log10(rate + 1) * 0.35, from: a, to: b };
      S.add(p); pulses.push(p);
    }
  });

  const flash = {};
  let lastRestarts = null;

  function update(s, dt, t) {
    pulses.forEach(p => {
      const d = p.userData;
      let sp = d.speed;
      const dead = s && ((d.from === "nadi_diag" || d.to === "nadi_diag") && !s.diag.alive);
      p.visible = !dead;
      d.u = (d.u + sp * dt) % 1;
      d.curve.getPoint(d.u, p.position);
    });
    if (!s) return;
    if (lastRestarts) s.procs.forEach((q, i) => { if (q.restarts > lastRestarts[i]) flash[q.name] = 1.5; });
    lastRestarts = s.procs.map(q => q.restarts);
    for (const [name, o] of Object.entries(objs)) {
      const f = flash[name] || 0;
      if (f > 0) flash[name] = f - dt;
      o.m.material.emissive.copy(o.m.userData.e0).lerp(RED, Math.min(1, Math.max(0, f)));
      if (name === "nadi_diag") {
        if (!s.diag.alive) o.m.material.emissiveIntensity = 0.02;
        else if (s.diag.chaos === 1) { o.m.material.emissive.setHex(0xe0a43a); o.m.material.emissiveIntensity = 0.5; o.m.scale.setScalar(1 + 0.05 * Math.sin(t * 12)); }
        else { o.m.material.emissiveIntensity = 0.18; o.m.scale.setScalar(1); }
      }
      if (name === "nadi_twin") {
        o.l.element.innerHTML = `<b>nadi_twin</b><i>FIFO ${s.rt.prio} · ${s.rt.timer}</i><i>period ${(s.rt.period_avg / 1000).toFixed(3)} ms · late ${s.rt.misses}/${s.rt.loops.toLocaleString()}</i>`;
        o.m.rotation.y = Math.sin(t * 0.8) * 0.15;
      }
    }
  }
  return { update };
}
