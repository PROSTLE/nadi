// Procedural 3D model of a turbocharged flat-four aero engine (Rotax 914 class),
// driven live by Nadi's sensor frames. Units: 1 = 10 cm. +X points to the propeller.
import { THREE, mat, tube, heatColor } from "./stage.js";
import { RoundedBoxGeometry } from "three/addons/geometries/RoundedBoxGeometry.js";
import { CSS2DObject } from "three/addons/renderers/CSS2DRenderer.js";

const ALU = 0x9aa3ad, DARK = 0x2c323a, STEEL = 0x6c747e, IRON = 0x3a3634, BRASS = 0xb08d57;
const CRANK_R = 0.16, ROD_L = 0.52;
const HEAD_BASE = new THREE.Color(0x7c848e);

export const PARTS = {
  crankcase:  { name: "Crankcase & crankshaft", ch: "vib", info: "Vibration sensor on the case. Misfire and turbo wear raise it." },
  cyl1: { name: "Cylinder 1", ch: "cht", info: "Air-cooled barrel, liquid-cooled head." },
  cyl2: { name: "Cylinder 2", ch: "cht", info: "Head temperature probe (CHT) sits on this head." },
  cyl3: { name: "Cylinder 3", ch: "egt", info: "Ignition misfire fault is modelled on this cylinder." },
  cyl4: { name: "Cylinder 4", ch: "cht", info: "Air-cooled barrel, liquid-cooled head." },
  gearbox: { name: "Reduction gearbox · 2.43:1", ch: "rpm", info: "Engine rpm is measured here; the propeller turns 2.43× slower." },
  prop: { name: "Propeller", ch: "rpm", info: "Governed propeller: load falls only weakly with air density." },
  turbo: { name: "Turbocharger", ch: "map", info: "Exhaust-driven compressor. Wear means it can no longer hold boost." },
  wastegate: { name: "Wastegate", ch: "map", info: "Bleeds exhaust past the turbine to control boost. Stuck shut → overboost." },
  intake: { name: "Intake plenum & runners", ch: "map", info: "Manifold pressure (MAP) sensor. A boost leak here leans the mixture." },
  exhaust: { name: "Exhaust manifold", ch: "egt", info: "Hot side: colour follows the measured exhaust gas temperature." },
  egtProbe: { name: "EGT probe", ch: "egt", info: "Thermocouple in the exhaust. It can drift on its own: a sensor fault, not an engine fault." },
  oilFilter: { name: "Oil filter", ch: "oilp", info: "A clogging filter starves the gallery: oil pressure falls, oil temperature rises." },
  oilTank: { name: "Oil tank (dry sump)", ch: "oilt", info: "Oil temperature sensor." },
  oilCooler: { name: "Oil cooler", ch: "oilt", info: "Cools the oil; airspeed helps." },
  radiator: { name: "Coolant radiator", ch: "cht", info: "Cools the cylinder heads. Coolant loss → head temperature climbs." },
  fuel: { name: "Fuel system", ch: "ff", info: "Fuel flow meter. Leaner mixture at cruise, richer at take-off." },
};

function finStack(group, len, r, count, m) {
  const g = new THREE.CylinderGeometry(r * 1.38, r * 1.38, 0.018, 40);
  for (let i = 0; i < count; i++) {
    const f = new THREE.Mesh(g, m);
    f.rotation.x = Math.PI / 2;
    f.position.z = 0.06 + (len - 0.12) * i / (count - 1);
    group.add(f);
  }
}

function label(text, cls = "") {
  const d = document.createElement("div");
  d.className = "tag3d " + cls;
  d.innerHTML = text;
  return new CSS2DObject(d);
}

export function buildEngine(stage, { onPick } = {}) {
  const root = new THREE.Group();
  stage.scene.add(root);
  const meshes = [];                     // pickable
  const partMats = {};                   // part -> [materials] for highlight
  const tag = (obj, part) => {
    obj.traverse(o => { if (o.isMesh) { o.userData.part = part; meshes.push(o); o.castShadow = true; o.receiveShadow = true;
      if (o.material.emissive) (partMats[part] ||= new Set()).add(o.material); } });
    return obj;
  };

  // ------------------------------------------------------------ crankcase
  const caseMat = mat(ALU, { metal: 0.75, rough: 0.35 });
  const crankcase = new THREE.Group();
  const block = new THREE.Mesh(new RoundedBoxGeometry(2.2, 0.74, 0.82, 6, 0.12), caseMat);
  crankcase.add(block);
  const sump = new THREE.Mesh(new RoundedBoxGeometry(1.6, 0.22, 0.6, 4, 0.08), mat(DARK, { metal: 0.5, rough: 0.6 }));
  sump.position.y = -0.46; crankcase.add(sump);
  for (const z of [-0.42, 0.42]) {          // bolt rows
    for (let i = 0; i < 9; i++) {
      const b = new THREE.Mesh(new THREE.CylinderGeometry(0.025, 0.025, 0.03, 10), mat(STEEL));
      b.rotation.x = Math.PI / 2; b.position.set(-0.95 + i * 0.24, 0.25, z); crankcase.add(b);
    }
  }
  root.add(tag(crankcase, "crankcase"));

  // crankshaft (visible in x-ray)
  const crank = new THREE.Group();
  const shaftMat = mat(0xc9ced4, { metal: 0.9, rough: 0.2 });
  const shaft = new THREE.Mesh(new THREE.CylinderGeometry(0.06, 0.06, 2.6, 24), shaftMat);
  shaft.rotation.z = Math.PI / 2; crank.add(shaft);
  root.add(crank);

  // ------------------------------------------------------------ cylinders
  // [x along crank, side (+1 right bank / -1 left bank), phase]
  const CYL = [[-0.55, 1, 0], [0.55, -1, 2 * Math.PI], [0.35, 1, Math.PI], [-0.35, -1, 3 * Math.PI]];
  const cyl = [];
  const barrelMat = mat(0x8b939c, { metal: 0.7, rough: 0.45 });
  const finMat = mat(0x7d858e, { metal: 0.7, rough: 0.5 });
  CYL.forEach(([x, side, phase], i) => {
    const g = new THREE.Group();
    g.position.set(x, 0.05, side * 0.41);
    if (side < 0) g.rotation.y = Math.PI;          // local +Z points outward
    const L = 0.62, R = 0.24;
    const bm = barrelMat.clone(), fm = finMat.clone();
    const barrel = new THREE.Mesh(new THREE.CylinderGeometry(R, R, L, 36, 1, true), bm);
    barrel.rotation.x = Math.PI / 2; barrel.position.z = L / 2; g.add(barrel);
    finStack(g, L, R, 9, fm);
    const headMat = mat(0x7c848e, { metal: 0.6, rough: 0.4, emissive: 0x000000 });
    const head = new THREE.Mesh(new RoundedBoxGeometry(0.62, 0.62, 0.26, 4, 0.06), headMat);
    head.position.z = L + 0.12; g.add(head);
    const cover = new THREE.Mesh(new RoundedBoxGeometry(0.5, 0.18, 0.2, 3, 0.05), mat(0x1d2228, { metal: 0.3, rough: 0.5 }));
    cover.position.set(0, 0.36, L + 0.1); g.add(cover);
    const plugMat = mat(0xe8e6df, { metal: 0.1, rough: 0.3, emissive: 0x000000 });
    const plug = new THREE.Mesh(new THREE.CylinderGeometry(0.03, 0.03, 0.16, 12), plugMat);
    plug.position.set(0.16, 0.38, L + 0.22); plug.rotation.x = -0.5; g.add(plug);
    // coolant fittings on head (liquid-cooled heads)
    const fit = new THREE.Mesh(new THREE.CylinderGeometry(0.035, 0.035, 0.12, 12), mat(BRASS, { metal: 0.9, rough: 0.3 }));
    fit.position.set(-0.2, 0.33, L + 0.12); g.add(fit);
    // piston + rod (x-ray)
    const piston = new THREE.Mesh(new THREE.CylinderGeometry(R * 0.92, R * 0.92, 0.2, 32), mat(0xd8dde2, { metal: 0.6, rough: 0.3, emissive: 0x2a3440 }));
    piston.rotation.x = Math.PI / 2; piston.visible = false; g.add(piston);
    const rod = new THREE.Mesh(new THREE.BoxGeometry(0.06, 0.05, 1), mat(0xb9c0c7, { metal: 0.9, rough: 0.25 }));
    rod.visible = false; g.add(rod);
    // combustion flash (x-ray)
    const flash = new THREE.PointLight(0xff8a3c, 0, 1.2);
    flash.position.z = L - 0.05; g.add(flash);
    const flashBall = new THREE.Mesh(new THREE.SphereGeometry(0.19, 16, 12),
      new THREE.MeshBasicMaterial({ color: 0xff9a40, transparent: true, opacity: 0 }));
    flashBall.position.z = L - 0.02; g.add(flashBall);
    root.add(tag(g, `cyl${i + 1}`));
    cyl.push({ g, x, side, phase, barrel, bm, fm, head, headMat, plugMat, piston, rod, flash, flashBall, L, R });
  });

  // ------------------------------------------------------- gearbox + prop
  const gearbox = new THREE.Group();
  const gb = new THREE.Mesh(new THREE.CylinderGeometry(0.42, 0.5, 0.5, 40), caseMat);
  gb.rotation.z = Math.PI / 2; gb.position.x = 1.35; gearbox.add(gb);
  const nose = new THREE.Mesh(new THREE.CylinderGeometry(0.16, 0.28, 0.3, 32), mat(ALU, { metal: 0.8, rough: 0.3 }));
  nose.rotation.z = -Math.PI / 2; nose.position.x = 1.73; gearbox.add(nose);
  root.add(tag(gearbox, "gearbox"));

  const prop = new THREE.Group();
  prop.position.x = 1.98; prop.scale.setScalar(0.62);
  const hubMat = mat(0x20252b, { metal: 0.6, rough: 0.3 });
  const spinner = new THREE.Mesh(new THREE.ConeGeometry(0.2, 0.42, 32), hubMat);
  spinner.rotation.z = -Math.PI / 2; spinner.position.x = 0.16; prop.add(spinner);
  const bladeShape = new THREE.Shape();
  bladeShape.moveTo(-0.05, 0.15); bladeShape.bezierCurveTo(-0.16, 0.7, -0.12, 1.5, -0.03, 2.1);
  bladeShape.lineTo(0.03, 2.1); bladeShape.bezierCurveTo(0.1, 1.5, 0.14, 0.7, 0.05, 0.15);
  const bladeGeo = new THREE.ExtrudeGeometry(bladeShape, { depth: 0.03, bevelEnabled: true, bevelSize: 0.01, bevelThickness: 0.01, bevelSegments: 2 });
  const bladeMat = mat(0x15181c, { metal: 0.2, rough: 0.5 });
  const tipMat = mat(0xd9a521, { metal: 0.2, rough: 0.5 });
  for (let k = 0; k < 3; k++) {
    const b = new THREE.Group();
    const m = new THREE.Mesh(bladeGeo, bladeMat);
    m.rotation.y = 1.15;
    const tip = new THREE.Mesh(new THREE.BoxGeometry(0.05, 0.1, 0.1), tipMat);
    tip.position.set(0, 2.05, 0); tip.rotation.y = 1.15;
    b.add(m); b.add(tip);
    b.rotation.x = k * 2 * Math.PI / 3;
    prop.add(b);
  }
  const disc = new THREE.Mesh(new THREE.RingGeometry(0.16, 1.32, 64),
    new THREE.MeshBasicMaterial({ color: 0xc8d0d8, transparent: true, opacity: 0.0, side: THREE.DoubleSide, depthWrite: false }));
  disc.rotation.y = Math.PI / 2; disc.position.x = 0.02;
  root.add(prop); root.add(disc); disc.position.x = 1.99;
  tag(prop, "prop");

  // ------------------------------------------------------------ turbo (rear, low)
  const turbo = new THREE.Group();
  turbo.position.set(-1.65, -0.55, 0);
  const hotMat = mat(IRON, { metal: 0.7, rough: 0.55, emissive: 0x000000 });
  const coldMat = mat(0xb7bec6, { metal: 0.85, rough: 0.25 });
  const tHouse = new THREE.Mesh(new THREE.TorusGeometry(0.2, 0.11, 18, 40), hotMat);
  tHouse.position.z = 0.22; turbo.add(tHouse);
  const cHouse = new THREE.Mesh(new THREE.TorusGeometry(0.22, 0.12, 18, 40), coldMat);
  cHouse.position.z = -0.24; turbo.add(cHouse);
  const core = new THREE.Mesh(new THREE.CylinderGeometry(0.12, 0.12, 0.38, 24), mat(STEEL, { metal: 0.8, rough: 0.35 }));
  core.rotation.x = Math.PI / 2; turbo.add(core);
  const wheel = new THREE.Group();
  for (let k = 0; k < 10; k++) {
    const bl = new THREE.Mesh(new THREE.BoxGeometry(0.012, 0.16, 0.06), mat(0xd7dce1, { metal: 0.95, rough: 0.15 }));
    bl.position.y = 0.08; const piv = new THREE.Group(); piv.add(bl); piv.rotation.z = k * Math.PI / 5; bl.rotation.x = 0.4;
    wheel.add(piv);
  }
  wheel.position.z = -0.42; turbo.add(wheel);
  const inlet = new THREE.Mesh(new THREE.CylinderGeometry(0.12, 0.15, 0.1, 24, 1, true), coldMat);
  inlet.rotation.x = Math.PI / 2; inlet.position.z = -0.4; turbo.add(inlet);
  root.add(tag(turbo, "turbo"));

  const wastegate = new THREE.Group();
  const wg = new THREE.Mesh(new THREE.CylinderGeometry(0.09, 0.09, 0.12, 24), mat(0x7a2f22, { metal: 0.4, rough: 0.5, emissive: 0x000000 }));
  wg.position.set(-1.65, -0.24, 0.48); wastegate.add(wg);
  const wgRod = new THREE.Mesh(new THREE.CylinderGeometry(0.012, 0.012, 0.3, 8), mat(STEEL));
  wgRod.position.set(-1.65, -0.38, 0.4); wgRod.rotation.x = 0.6; wastegate.add(wgRod);
  root.add(tag(wastegate, "wastegate"));

  // ------------------------------------------------------------ exhaust
  const exhaustMat = mat(0x5a524c, { metal: 0.6, rough: 0.6, emissive: 0x000000 });
  const exhaust = new THREE.Group();
  const exPaths = [];
  cyl.forEach((c) => {
    const hx = c.x, hz = c.side * (0.41 + c.L + 0.12);
    const pts = [[hx, -0.25, hz], [hx - 0.1, -0.55, hz * 0.95], [hx - 0.4, -0.75, hz * 0.6], [-1.2, -0.72, c.side * 0.35], [-1.55, -0.6, 0.32]];
    const t = tube(pts, 0.055, exhaustMat);
    exhaust.add(t); exPaths.push(t.userData.curve);
  });
  root.add(tag(exhaust, "exhaust"));
  const tail = tube([[-1.65, -0.75, 0.25], [-1.7, -1.0, 0.2], [-1.9, -1.15, 0.1]], 0.08, exhaustMat);
  root.add(tag(tail, "exhaust"));

  const egtProbe = new THREE.Group();
  const probe = new THREE.Mesh(new THREE.CylinderGeometry(0.018, 0.018, 0.28, 10), mat(0xd0d4d8, { metal: 0.9, rough: 0.2 }));
  const p0 = exPaths[0].getPoint(0.45);
  probe.position.copy(p0).add(new THREE.Vector3(0, 0.05, 0.12)); probe.rotation.x = 0.8;
  egtProbe.add(probe);
  root.add(tag(egtProbe, "egtProbe"));

  // ------------------------------------------------------------ intake
  const intakeMat = mat(0x3c4652, { metal: 0.5, rough: 0.35 });
  const intake = new THREE.Group();
  const plenum = new THREE.Mesh(new RoundedBoxGeometry(1.5, 0.22, 0.5, 4, 0.08), intakeMat);
  plenum.position.set(0, 0.68, 0); intake.add(plenum);
  cyl.forEach((c) => {
    const hz = c.side * (0.41 + c.L + 0.05);
    intake.add(tube([[c.x * 0.8, 0.68, c.side * 0.2], [c.x, 0.7, hz * 0.6], [c.x, 0.45, hz]], 0.05, intakeMat));
  });
  const charge = tube([[-1.65, -0.55, -0.45], [-1.75, -0.1, -0.5], [-1.5, 0.55, -0.3], [-0.75, 0.68, 0]], 0.075, intakeMat);
  intake.add(charge);
  root.add(tag(intake, "intake"));
  const leakJet = new THREE.Points(new THREE.BufferGeometry(), new THREE.PointsMaterial({ color: 0xbfe3ff, size: 0.05, transparent: true, opacity: 0, depthWrite: false }));
  root.add(leakJet);

  // ------------------------------------------------------------ oil system
  const oilMat = mat(0x2b2a26, { metal: 0.4, rough: 0.5 });
  const oilTank = new THREE.Group();
  const tank = new THREE.Mesh(new THREE.CylinderGeometry(0.22, 0.22, 0.7, 32), mat(0x59616b, { metal: 0.7, rough: 0.35 }));
  tank.position.set(-0.6, -0.3, -1.45); oilTank.add(tank);
  const cap = new THREE.Mesh(new THREE.CylinderGeometry(0.08, 0.08, 0.06, 16), mat(0xc23b22, { metal: 0.3, rough: 0.5 }));
  cap.position.set(-0.6, 0.08, -1.45); oilTank.add(cap);
  root.add(tag(oilTank, "oilTank"));

  const oilFilter = new THREE.Group();
  const filterMat = mat(0xd2691e, { metal: 0.3, rough: 0.45, emissive: 0x000000 });
  const filt = new THREE.Mesh(new THREE.CylinderGeometry(0.15, 0.15, 0.36, 32), filterMat);
  filt.rotation.z = Math.PI / 2; filt.position.set(-1.32, 0.05, -0.55); oilFilter.add(filt);
  const fBand = new THREE.Mesh(new THREE.CylinderGeometry(0.155, 0.155, 0.05, 32), mat(0x24282d));
  fBand.rotation.z = Math.PI / 2; fBand.position.set(-1.2, 0.05, -0.55); oilFilter.add(fBand);
  root.add(tag(oilFilter, "oilFilter"));

  const oilCooler = new THREE.Group();
  const oc = new THREE.Mesh(new THREE.BoxGeometry(0.1, 0.45, 0.8), mat(0x3b3f44, { metal: 0.6, rough: 0.5 }));
  oc.position.set(1.2, -0.75, -0.2); oilCooler.add(oc);
  for (let i = 0; i < 12; i++) {
    const f = new THREE.Mesh(new THREE.BoxGeometry(0.12, 0.43, 0.012), mat(0x55595f));
    f.position.set(1.2, -0.75, -0.58 + i * 0.07); oilCooler.add(f);
  }
  root.add(tag(oilCooler, "oilCooler"));

  const oilLines = [
    [[-0.6, -0.62, -1.45], [-0.9, -0.7, -1.0], [-1.32, -0.2, -0.7], [-1.32, 0.05, -0.72]],     // tank -> filter
    [[-1.5, 0.05, -0.55], [-1.6, 0.25, -0.3], [-1.1, 0.3, -0.38]],                              // filter -> gallery
    [[0.6, -0.5, -0.3], [1.0, -0.7, -0.3], [1.2, -0.75, -0.2]],                                  // case -> cooler
    [[1.2, -0.95, 0.1], [0.4, -1.0, -0.9], [-0.6, -0.4, -1.3]],                                  // cooler -> tank
  ].map(p => { const t = tube(p, 0.03, oilMat, 40); root.add(t); return t.userData.curve; });

  // ------------------------------------------------------------ coolant
  const radiator = new THREE.Group();
  const radCore = new THREE.Mesh(new THREE.BoxGeometry(0.08, 0.6, 1.1), mat(0x2f3740, { metal: 0.5, rough: 0.5 }));
  radCore.position.set(0.9, 1.15, 0); radiator.add(radCore);
  const radMats = [];
  for (let i = 0; i < 16; i++) {
    const mm = mat(0x4d5763, { metal: 0.6, rough: 0.45, emissive: 0x000000 });
    radMats.push(mm);
    const f = new THREE.Mesh(new THREE.BoxGeometry(0.1, 0.58, 0.01), mm);
    f.position.set(0.9, 1.15, -0.52 + i * 0.07); radiator.add(f);
  }
  root.add(tag(radiator, "radiator"));
  const coolLines = [
    [[0.9, 0.9, 0.5], [0.6, 0.75, 0.9], [0.35, 0.45, 1.15]],
    [[0.9, 0.9, -0.5], [0.6, 0.75, -0.9], [0.55, 0.45, -1.15]],
    [[-0.35, 0.45, -1.15], [-0.2, 0.95, -0.7], [0.85, 1.3, -0.45]],
  ].map(p => { const t = tube(p, 0.028, mat(0x1f3b57, { metal: 0.3, rough: 0.5 }), 40); root.add(tag(t, "radiator")); return t.userData.curve; });

  // ------------------------------------------------------------ fuel
  const fuel = new THREE.Group();
  const pump = new THREE.Mesh(new RoundedBoxGeometry(0.22, 0.18, 0.22, 3, 0.04), mat(0x2b5f8a, { metal: 0.4, rough: 0.4 }));
  pump.position.set(0.2, -0.55, 0.75); fuel.add(pump);
  const fuelLine = tube([[0.2, -0.55, 0.86], [0.2, 0.2, 1.0], [0.0, 0.62, 0.3]], 0.022, mat(0x3b7fb8, { metal: 0.2, rough: 0.4 }), 32);
  fuel.add(fuelLine);
  root.add(tag(fuel, "fuel"));
  const fuelCurve = fuelLine.userData.curve;

  // ------------------------------------------------------------ flow particles
  function flow(curves, color, n, size) {
    const geo = new THREE.BufferGeometry();
    const pos = new Float32Array(n * 3);
    geo.setAttribute("position", new THREE.BufferAttribute(pos, 3));
    const pts = new THREE.Points(geo, new THREE.PointsMaterial({ color, size, transparent: true, opacity: 0.95, depthWrite: false, blending: THREE.AdditiveBlending }));
    pts.userData = { curves, n, u: Array.from({ length: n }, (_, i) => i / n) };
    root.add(pts);
    return pts;
  }
  const oilFlow = flow(oilLines, 0xffb347, 160, 0.045);
  const coolFlow = flow(coolLines, 0x58b6ff, 90, 0.04);
  const exFlow = flow(exPaths, 0xff6a2a, 160, 0.06);
  const fuelFlow = flow([fuelCurve], 0x7fd0ff, 30, 0.035);
  function advance(pts, speed, dt) {
    const { curves, n, u } = pts.userData;
    const a = pts.geometry.attributes.position.array;
    const v = new THREE.Vector3();
    for (let i = 0; i < n; i++) {
      u[i] = (u[i] + speed * dt * (0.8 + 0.4 * ((i * 7919) % 13) / 13)) % 1;
      const c = curves[i % curves.length];
      c.getPointAt(u[i], v);
      a[i * 3] = v.x; a[i * 3 + 1] = v.y; a[i * 3 + 2] = v.z;
    }
    pts.geometry.attributes.position.needsUpdate = true;
  }

  // ------------------------------------------------------------ sensors
  const SENS = {
    rpm: [1.35, 0.5, 0.0], map: [0.5, 0.85, 0.0], egt: probe.position.toArray(), cht: [-0.35 + 0, 0.42, -(0.41 + 0.74)],
    oilt: [-0.6, 0.12, -1.45], oilp: [-1.32, 0.25, -0.55], ff: [0.2, -0.38, 0.75], vib: [0.0, 0.0, 0.45],
  };
  const sensors = {};
  for (const [ch, p] of Object.entries(SENS)) {
    const dot = new THREE.Mesh(new THREE.SphereGeometry(0.035, 16, 12), new THREE.MeshBasicMaterial({ color: 0x3ED6F0 }));
    dot.position.set(...p);
    const ring = new THREE.Mesh(new THREE.RingGeometry(0.05, 0.065, 32), new THREE.MeshBasicMaterial({ color: 0x3ED6F0, transparent: true, opacity: 0.7, side: THREE.DoubleSide, depthWrite: false }));
    dot.add(ring);
    const l = label(`<b>${ch.toUpperCase()}</b><span>--</span>`, "sensor");
    l.position.set(0, ch === "oilt" ? -0.2 : 0.13, ch === "oilt" ? -0.1 : 0);
    dot.add(l);
    root.add(dot);
    sensors[ch] = { dot, ring, l };
  }

  // ------------------------------------------------------------ lights / floor
  const sun = new THREE.DirectionalLight(0xffffff, 1.1);
  sun.position.set(3, 6, 4); sun.castShadow = true;
  sun.shadow.mapSize.set(2048, 2048);
  Object.assign(sun.shadow.camera, { left: -4, right: 4, top: 4, bottom: -4 });
  stage.scene.add(sun);
  stage.scene.add(new THREE.HemisphereLight(0x3ED6F0, 0x1a1d22, 0.35));
  const rim = new THREE.DirectionalLight(0x6e8fb3, 0.8); rim.position.set(-4, 2, -5); stage.scene.add(rim);
  const floor = new THREE.Mesh(new THREE.CircleGeometry(5, 64), new THREE.MeshStandardMaterial({ color: 0x0f1318, roughness: 0.95, metalness: 0 }));
  floor.rotation.x = -Math.PI / 2; floor.position.y = -1.3; floor.receiveShadow = true;
  stage.scene.add(floor);
  const ringFloor = new THREE.Mesh(new THREE.RingGeometry(3.2, 3.22, 128), new THREE.MeshBasicMaterial({ color: 0x2a3340 }));
  ringFloor.rotation.x = -Math.PI / 2; ringFloor.position.y = -1.29; stage.scene.add(ringFloor);

  for (const set of Object.values(partMats)) for (const mm of set) mm.userData.e0 = mm.emissive.clone();
  const flows = [];

  // ------------------------------------------------------------ picking
  const ray = new THREE.Raycaster(), mouse = new THREE.Vector2();
  let downAt = null;
  stage.labels.domElement.addEventListener("pointerdown", e => { downAt = [e.clientX, e.clientY]; });
  stage.labels.domElement.addEventListener("pointerup", e => {
    if (!downAt || Math.hypot(e.clientX - downAt[0], e.clientY - downAt[1]) > 5) return;
    const r = stage.renderer.domElement.getBoundingClientRect();
    mouse.set(((e.clientX - r.left) / r.width) * 2 - 1, -((e.clientY - r.top) / r.height) * 2 + 1);
    ray.setFromCamera(mouse, stage.camera);
    const hit = ray.intersectObjects(meshes, false).find(h => h.object.visible);
    if (hit && onPick) onPick(hit.object.userData.part);
  });

  // ------------------------------------------------------------ state
  let crankAngle = 0, propAngle = 0, turboAngle = 0, xray = false, explode = 0, explodeTarget = 0;
  let selected = null, faultPart = null;
  const tmpC = new THREE.Color();
  const base = new Map();
  meshes.forEach(m => base.set(m, m.position.clone()));
  const explodeDir = {
    cyl1: [0, 0, 1], cyl2: [0, 0, -1], cyl3: [0, 0, 1], cyl4: [0, 0, -1], gearbox: [1, 0, 0], prop: [1, 0, 0],
    turbo: [-1, -0.4, 0], wastegate: [-1, -0.2, 0.4], intake: [0, 1, 0], oilFilter: [-0.6, 0.3, -0.6],
    oilTank: [0, 0, -1], oilCooler: [0.6, -0.6, 0], radiator: [0.4, 0.8, 0], exhaust: [0, -0.8, 0], egtProbe: [0, -0.6, 0.6], fuel: [0, -0.4, 0.8],
  };

  function setXray(on) {
    xray = on;
    cyl.forEach(c => {
      c.bm.transparent = c.fm.transparent = on; c.bm.needsUpdate = c.fm.needsUpdate = true;
      c.bm.opacity = on ? 0.12 : 1; c.fm.opacity = on ? 0.08 : 1;
      c.bm.depthWrite = c.fm.depthWrite = !on;
      c.piston.visible = c.rod.visible = on;
      c.headMat.transparent = on; c.headMat.opacity = on ? 0.3 : 1; c.headMat.depthWrite = !on; c.headMat.needsUpdate = true;
    });
    caseMat.transparent = on; caseMat.needsUpdate = true; caseMat.opacity = on ? 0.25 : 1; caseMat.depthWrite = !on;
  }

  function update(s, dt, t) {
    explode += (explodeTarget - explode) * Math.min(1, dt * 4);
    for (const m of meshes) {
      const d = explodeDir[m.userData.part];
      const b = base.get(m);
      if (d && m.parent === root) m.position.set(b.x + d[0] * explode, b.y + d[1] * explode, b.z + d[2] * explode);
    }
    // groups: move whole group for cylinders etc.
    for (const [p, d] of Object.entries(explodeDir)) {
      const grp = { cyl1: cyl[0].g, cyl2: cyl[1].g, cyl3: cyl[2].g, cyl4: cyl[3].g, gearbox, turbo, wastegate, intake, oilFilter, oilTank, oilCooler, radiator, exhaust, egtProbe, fuel }[p];
      if (!grp) continue;
      grp.userData.base ||= grp.position.clone();
      const b = grp.userData.base;
      grp.position.set(b.x + d[0] * explode * 0.9, b.y + d[1] * explode * 0.9, b.z + d[2] * explode * 0.9);
    }
    prop.position.x = 1.98 + explode * 0.9; disc.position.x = 1.99 + explode * 0.9;

    if (!s) return;
    for (const set of Object.values(partMats)) for (const mm of set) mm.emissive.copy(mm.userData.e0);
    [oilFlow, coolFlow, exFlow, fuelFlow, leakJet].forEach(f => { f.visible = explode < 0.08; });
    const H = s.health, m = H.meas, P = H.pred;
    const rpm = m[0] || 0, map = m[1], egt = m[2], cht = m[3], oilt = m[4], oilp = m[5], ff = m[6], vib = m[7];
    // Visual speeds are scaled down so the eye can follow them.
    const vis = rpm / 5800;
    crankAngle += dt * (2 + 14 * vis);
    propAngle += dt * (3 + 30 * vis);
    turboAngle += dt * (4 + 40 * Math.max(0, (map - 60) / 60));
    crank.rotation.x = crankAngle;
    prop.rotation.x = propAngle;
    disc.material.opacity = 0.02 + 0.05 * vis;
    wheel.rotation.z = turboAngle;

    // vibration shake
    const shake = Math.max(0, vib - 0.7) * 0.02;
    root.position.set((Math.random() - 0.5) * shake, (Math.random() - 0.5) * shake, (Math.random() - 0.5) * shake);

    // pistons, rods, combustion
    const misfire = s.truth && s.truth.fault === "ignition_misfire" ? s.truth.severity : 0;
    cyl.forEach((c, i) => {
      const th = crankAngle + c.phase;
      const xr = CRANK_R * Math.cos(th) + Math.sqrt(ROD_L * ROD_L - (CRANK_R * Math.sin(th)) ** 2);
      const z = xr - 0.21;                              // piston pin, local axis
      const cz = -0.41 + CRANK_R * Math.cos(th);         // crank pin
      c.piston.position.z = z;
      const cy = CRANK_R * Math.sin(th);
      c.rod.position.set(0, cy * 0.5, (z + cz) / 2);
      c.rod.rotation.x = Math.atan2(cy, z - cz);
      c.rod.scale.z = Math.hypot(cy, z - cz);
      // power stroke near TDC every other turn
      const cyc = ((th % (4 * Math.PI)) + 4 * Math.PI) % (4 * Math.PI);
      let fire = cyc < 0.5 ? 1 - cyc / 0.5 : 0;
      if (i === 2 && misfire > 0 && Math.sin(t * 7) > 1 - 2 * misfire) fire = 0;
      c.flash.intensity = xray ? fire * 6 : 0;
      c.flashBall.material.opacity = xray ? fire * 0.95 : 0;
      // head temperature
      const hx = (cht - 60) / 70;
      heatColor(hx, tmpC);
      c.headMat.color.copy(tmpC).lerp(HEAD_BASE, 0.45);
      c.headMat.emissive.copy(tmpC).multiplyScalar(Math.max(0, hx - 0.55) * 1.2);
      c.plugMat.emissive.setRGB(0, 0, 0);
      if (i === 2 && misfire > 0.05) c.plugMat.emissive.setRGB(1, 0.2, 0.1).multiplyScalar(0.5 + 0.5 * Math.sin(t * 9));
    });

    // exhaust / turbo heat (EGT 500..950 C)
    const ex = (egt - 450) / 520;
    heatColor(ex, tmpC);
    exhaustMat.emissive.copy(tmpC).multiplyScalar(Math.max(0, ex - 0.35) * 1.6);
    hotMat.emissive.copy(tmpC).multiplyScalar(Math.max(0, ex - 0.4) * 1.3);
    exFlow.material.opacity = 0.25 + 0.6 * Math.max(0, ex);

    // flows
    advance(oilFlow, 0.04 + 0.5 * Math.max(0, oilp) / 420, dt);
    oilFlow.material.color.setHex(oilp < 200 ? 0xff6a3c : 0xffb347);
    const coolLoss = s.truth && s.truth.fault === "coolant_loss" ? s.truth.severity : 0;
    advance(coolFlow, 0.18 * (1 - 0.7 * coolLoss), dt);
    coolFlow.material.opacity = 0.9 - 0.7 * coolLoss;
    advance(exFlow, 0.3 + 0.9 * vis, dt);
    advance(fuelFlow, 0.05 + ff / 60, dt);

    // boost leak jet
    const leak = s.truth && s.truth.fault === "induction_leak" ? s.truth.severity : 0;
    if (leak > 0.02) {
      const n = 60, a = new Float32Array(n * 3);
      for (let i = 0; i < n; i++) {
        const k = ((t * 1.5 + i / n) % 1);
        a[i * 3] = -1.6 + 0.05 * Math.sin(i); a[i * 3 + 1] = 0.3 + k * 0.6 * leak * 2; a[i * 3 + 2] = -0.45 - k * 0.5;
      }
      leakJet.geometry.setAttribute("position", new THREE.BufferAttribute(a, 3));
      leakJet.material.opacity = 0.8 * leak;
    } else leakJet.material.opacity = 0;

    // radiator glow with coolant loss
    radMats.forEach(mm => mm.emissive.setRGB(coolLoss * 0.6, coolLoss * 0.1, 0));

    // sensors
    CHN.forEach((ch, i) => {
      const S = sensors[ch];
      const z = H.z ? H.z[i] : 0, az = Math.abs(z || 0);
      const col = H.level === "CALIBRATING" ? 0x4E6075 : az > 6 ? 0xFF4B4B : az > 3 ? 0xFFB020 : 0x3ED6F0;
      S.dot.material.color.setHex(col); S.ring.material.color.setHex(col);
      S.ring.scale.setScalar(1 + 0.4 * Math.sin(t * 3 + i) * (az > 3 ? 1 : 0.2));
      S.ring.lookAt(stage.camera.position);
      const dec = { rpm: 0, map: 1, egt: 0, cht: 1, oilt: 1, oilp: 0, ff: 1, vib: 2 }[ch];
      S.l.element.innerHTML = `<b>${ch.toUpperCase()}</b><span>${(m[i] ?? 0).toFixed(dec)}</span><i>twin ${(P[i] ?? 0).toFixed(dec)}</i>`;
      S.l.element.classList.toggle("hot", az > 6 && H.level !== "CALIBRATING");
    });

    // fault highlight: the part the diagnosis names (or the injected one before diagnosis)
    const diagPart = s.diag && s.diag.cls !== "none" ? FAULTMAP[s.diag.cls] : null;
    faultPart = diagPart;
    for (const [p, set] of Object.entries(partMats)) {
      if (p !== faultPart && p !== selected) continue;
      for (const mm of set) {
        if (p === faultPart) mm.emissive.setRGB(0.9, 0.12, 0.08).multiplyScalar(0.45 + 0.35 * Math.sin(t * 5));
        else mm.emissive.setRGB(0.18, 0.28, 0.42);
      }
    }
  }

  return {
    root, update, setXray, PARTS,
    setExplode: (k) => { explodeTarget = k; },
    select: (p) => { selected = p; },
    get xray() { return xray; },
  };
}

const CHN = ["rpm", "map", "egt", "cht", "oilt", "oilp", "ff", "vib"];
const FAULTMAP = {
  oil_filter_clog: "oilFilter", turbo_degradation: "turbo", wastegate_stuck: "wastegate",
  induction_leak: "intake", ignition_misfire: "cyl3", coolant_loss: "radiator", egt_sensor_drift: "egtProbe",
};
