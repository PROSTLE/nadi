// Overview scene: a MALE-class UAV (pusher piston engine, twin booms) flying over
// procedural terrain. Altitude, airspeed, throttle and engine state come live from Nadi.
import { THREE, mat } from "./stage.js";
import { CSS2DObject } from "three/addons/renderers/CSS2DRenderer.js";

function noise2(x, y) {
  const s = Math.sin(x * 12.9898 + y * 78.233) * 43758.5453;
  return s - Math.floor(s);
}
function smooth(x, y) {
  const xi = Math.floor(x), yi = Math.floor(y), xf = x - xi, yf = y - yi;
  const u = xf * xf * (3 - 2 * xf), v = yf * yf * (3 - 2 * yf);
  const a = noise2(xi, yi), b = noise2(xi + 1, yi), c = noise2(xi, yi + 1), d = noise2(xi + 1, yi + 1);
  return a + (b - a) * u + (c - a) * v + (a - b - c + d) * u * v;
}
function fbm(x, y) {
  let v = 0, a = 0.5, f = 1;
  for (let i = 0; i < 5; i++) { v += a * smooth(x * f, y * f); f *= 2.03; a *= 0.5; }
  return v;
}

const TILE = 240;
function terrainTile(offsetZ) {
  const seg = 120;
  const g = new THREE.PlaneGeometry(TILE, TILE, seg, seg);
  g.rotateX(-Math.PI / 2);
  const pos = g.attributes.position, col = new Float32Array(pos.count * 3);
  const c = new THREE.Color();
  for (let i = 0; i < pos.count; i++) {
    const x = pos.getX(i), z = pos.getZ(i);
    // periodic in z so tiles join seamlessly
    const zz = ((z + TILE / 2) / TILE) * Math.PI * 2;
    const h = fbm(x * 0.02 + 10, Math.cos(zz) * 2.2 + 5) * 0.55 + fbm(x * 0.05, Math.sin(zz) * 3 + 9) * 0.45;
    const ridge = Math.pow(Math.abs(x) / (TILE / 2), 1.6) * 22;
    const y = h * 18 + ridge - 6;
    pos.setY(i, y);
    const t = (y + 6) / 34;
    c.setRGB(0.13 + 0.17 * t, 0.16 + 0.14 * t, 0.15 + 0.12 * t, THREE.SRGBColorSpace);
    if (y < -2.5) c.setRGB(0.1, 0.14, 0.17, THREE.SRGBColorSpace);
    col[i * 3] = c.r; col[i * 3 + 1] = c.g; col[i * 3 + 2] = c.b;
  }
  g.setAttribute("color", new THREE.BufferAttribute(col, 3));
  g.computeVertexNormals();
  const m = new THREE.Mesh(g, new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.95, metalness: 0, flatShading: true }));
  m.position.z = offsetZ;
  m.receiveShadow = true;
  const wire = new THREE.LineSegments(new THREE.WireframeGeometry(new THREE.PlaneGeometry(TILE, TILE, 24, 24).rotateX(-Math.PI / 2)),
    new THREE.LineBasicMaterial({ color: 0x2b3542, transparent: true, opacity: 0.25 }));
  wire.position.y = -5.5; m.add(wire);
  return m;
}

function buildUav() {
  const uav = new THREE.Group();
  const skin = mat(0xc9ced4, { metal: 0.35, rough: 0.45 });
  const grey = mat(0x8e959d, { metal: 0.4, rough: 0.5 });
  const dark = mat(0x23282e, { metal: 0.4, rough: 0.5 });
  // fuselage pod (nose towards -Z)
  const body = new THREE.Mesh(new THREE.CapsuleGeometry(0.42, 4.2, 12, 24), skin);
  body.rotation.x = Math.PI / 2; uav.add(body);
  const dome = new THREE.Mesh(new THREE.SphereGeometry(0.5, 24, 16, 0, Math.PI * 2, 0, Math.PI / 2), grey);
  dome.position.set(0, 0.18, -1.7); dome.scale.set(1, 0.8, 1.5); uav.add(dome);
  const turret = new THREE.Mesh(new THREE.SphereGeometry(0.26, 24, 16), dark);
  turret.position.set(0, -0.42, -1.6); uav.add(turret);
  // wing
  const wingShape = new THREE.Shape();
  wingShape.moveTo(-8.5, -0.25); wingShape.lineTo(8.5, -0.25); wingShape.lineTo(8.5, 0.35); wingShape.lineTo(-8.5, 0.35);
  const wing = new THREE.Mesh(new THREE.ExtrudeGeometry(wingShape, { depth: 0.08, bevelEnabled: true, bevelSize: 0.05, bevelThickness: 0.04, bevelSegments: 2 }), skin);
  wing.rotation.x = Math.PI / 2; wing.position.set(0, 0.32, -0.1); uav.add(wing);
  for (const x of [-8.4, 8.4]) {
    const tip = new THREE.Mesh(new THREE.BoxGeometry(0.08, 0.5, 0.7), grey);
    tip.position.set(x, 0.55, 0.05); tip.rotation.z = x > 0 ? -0.3 : 0.3; uav.add(tip);
  }
  // twin booms + tails
  for (const x of [-1.7, 1.7]) {
    const boom = new THREE.Mesh(new THREE.CylinderGeometry(0.1, 0.08, 5.2, 16), skin);
    boom.rotation.x = Math.PI / 2; boom.position.set(x, 0.3, 2.4); uav.add(boom);
    const fin = new THREE.Mesh(new THREE.BoxGeometry(0.06, 1.1, 0.8), skin);
    fin.position.set(x, 0.85, 4.75); fin.rotation.x = -0.25; uav.add(fin);
  }
  const tailplane = new THREE.Mesh(new THREE.BoxGeometry(3.6, 0.05, 0.6), skin);
  tailplane.position.set(0, 1.35, 4.9); uav.add(tailplane);
  // engine nacelle at the back (pusher)
  const nacelle = new THREE.Mesh(new THREE.CylinderGeometry(0.42, 0.3, 0.9, 24), grey);
  nacelle.rotation.x = Math.PI / 2; nacelle.position.z = 2.45; uav.add(nacelle);
  const glowMat = new THREE.MeshBasicMaterial({ color: 0xff7a33, transparent: true, opacity: 0.0 });
  const glow = new THREE.Mesh(new THREE.SphereGeometry(0.16, 16, 12), glowMat);
  glow.position.set(0.3, -0.25, 2.7); uav.add(glow);
  const prop = new THREE.Group();
  prop.position.z = 3.0;
  for (let k = 0; k < 3; k++) {
    const b = new THREE.Mesh(new THREE.BoxGeometry(0.12, 1.5, 0.03), dark);
    b.position.y = 0.75; const p = new THREE.Group(); p.add(b); p.rotation.z = k * 2 * Math.PI / 3; b.rotation.y = 0.4; prop.add(p);
  }
  uav.add(prop);
  const disc = new THREE.Mesh(new THREE.CircleGeometry(1.55, 48), new THREE.MeshBasicMaterial({ color: 0xc9ced4, transparent: true, opacity: 0.07, side: THREE.DoubleSide, depthWrite: false }));
  disc.position.z = 3.01; uav.add(disc);
  // nav lights
  const red = new THREE.Mesh(new THREE.SphereGeometry(0.07, 8, 8), new THREE.MeshBasicMaterial({ color: 0xff3030 }));
  red.position.set(-8.5, 0.35, 0); uav.add(red);
  const green = new THREE.Mesh(new THREE.SphereGeometry(0.07, 8, 8), new THREE.MeshBasicMaterial({ color: 0x30ff60 }));
  green.position.set(8.5, 0.35, 0); uav.add(green);
  const strobe = new THREE.Mesh(new THREE.SphereGeometry(0.06, 8, 8), new THREE.MeshBasicMaterial({ color: 0xffffff }));
  strobe.position.set(0, 0.6, 0.6); uav.add(strobe);
  uav.traverse(o => { if (o.isMesh) o.castShadow = true; });
  return { uav, prop, glow, glowMat, strobe, nacelle };
}

export function buildFlight(stage) {
  const S = stage.scene;
  S.background = new THREE.Color(0x0c1117);
  S.fog = new THREE.Fog(0x0c1117, 60, 230);
  const hemi = new THREE.HemisphereLight(0xa9c1d9, 0x1b2026, 0.6); S.add(hemi);
  const sun = new THREE.DirectionalLight(0xfff1dc, 1.6); sun.position.set(-40, 60, -30); sun.castShadow = true;
  sun.shadow.mapSize.set(2048, 2048); Object.assign(sun.shadow.camera, { left: -30, right: 30, top: 30, bottom: -30, far: 200 });
  S.add(sun);

  const tiles = [terrainTile(0), terrainTile(-TILE)];
  const world = new THREE.Group(); tiles.forEach(t => world.add(t)); S.add(world);

  // sky dome
  const sky = new THREE.Mesh(new THREE.SphereGeometry(600, 32, 16), new THREE.ShaderMaterial({
    side: THREE.BackSide, depthWrite: false, fog: false,
    uniforms: { top: { value: new THREE.Color(0x0a1420) }, bottom: { value: new THREE.Color(0x24313f) } },
    vertexShader: "varying vec3 p; void main(){ p = normalize(position); gl_Position = projectionMatrix*modelViewMatrix*vec4(position,1.0); }",
    fragmentShader: "uniform vec3 top; uniform vec3 bottom; varying vec3 p; void main(){ float h = clamp(p.y*1.6+0.3,0.0,1.0); gl_FragColor = vec4(mix(bottom, top, h),1.0); }",
  }));
  S.add(sky);

  // clouds
  const clouds = new THREE.Group();
  const cm = new THREE.MeshStandardMaterial({ color: 0x9aa8b6, transparent: true, opacity: 0.18, roughness: 1, depthWrite: false });
  for (let i = 0; i < 40; i++) {
    const c = new THREE.Mesh(new THREE.SphereGeometry(3 + Math.random() * 5, 10, 8), cm);
    c.scale.y = 0.35; c.position.set((Math.random() - 0.5) * 160, 8 + Math.random() * 14, -Math.random() * 240);
    clouds.add(c);
  }
  S.add(clouds);

  const { uav, prop, glow, glowMat, strobe } = buildUav();
  S.add(uav);
  uav.scale.setScalar(0.8);

  const halo = new THREE.Mesh(new THREE.RingGeometry(3.6, 3.75, 96), new THREE.MeshBasicMaterial({ color: 0x3fb68b, transparent: true, opacity: 0.5, side: THREE.DoubleSide, depthWrite: false }));
  halo.rotation.x = -Math.PI / 2; uav.add(halo); halo.position.y = -0.6;

  const callout = document.createElement("div");
  callout.className = "tag3d callout";
  const co = new CSS2DObject(callout); co.position.set(0, 1.2, 3.0); uav.add(co);

  // contrail of recent positions (relative), shows health colour history
  const trailN = 120;
  const trailGeo = new THREE.BufferGeometry();
  trailGeo.setAttribute("position", new THREE.BufferAttribute(new Float32Array(trailN * 3), 3));
  trailGeo.setAttribute("color", new THREE.BufferAttribute(new Float32Array(trailN * 3), 3));
  const trail = new THREE.Line(trailGeo, new THREE.LineBasicMaterial({ vertexColors: true, transparent: true, opacity: 0.7 }));
  S.add(trail);
  const trailPts = [];

  stage.camera.position.set(11, 6, 13);
  stage.controls.target.set(0, 0, 0);
  stage.controls.maxDistance = 60; stage.controls.minDistance = 6;

  let scroll = 0, roll = 0, alt = 0, pitch = 0;
  const lvlCol = { CALIBRATING: 0x7d8896, NOMINAL: 0x3fb68b, WATCH: 0xe0a43a, ALERT: 0xef5b4c };

  function update(s, dt, t) {
    const inp = s ? s.inputs : { alt_m: 900, tas_ms: 48, throttle: 0.68 };
    const H = s ? s.health : null;
    const tas = inp.tas_ms || 0;
    scroll += dt * (2 + tas * 0.55);
    tiles.forEach((m, i) => { m.position.z = ((scroll + i * TILE) % (2 * TILE)) - TILE; });
    clouds.children.forEach(c => { c.position.z += dt * (2 + tas * 0.55); if (c.position.z > 60) c.position.z -= 300; });
    const targetAlt = Math.min(30, 4 + (inp.alt_m || 0) / 80);
    alt += (targetAlt - alt) * Math.min(1, dt * 0.8);
    world.position.y = -alt;
    const climb = targetAlt - alt;
    pitch += (Math.max(-0.2, Math.min(0.25, climb * 0.05)) - pitch) * Math.min(1, dt * 2);
    roll = Math.sin(t * 0.12) * 0.12;
    uav.rotation.set(pitch, 0, roll);
    uav.position.y = Math.sin(t * 0.7) * 0.15;
    prop.rotation.z += dt * (10 + 40 * (inp.throttle || 0));
    strobe.visible = (t % 1.2) < 0.08;
    // engine glow from EGT
    const egt = H ? H.meas[2] : 700;
    glowMat.opacity = Math.max(0, (egt - 500) / 500);
    glow.scale.setScalar(0.8 + glowMat.opacity * 1.5);
    const lv = H ? H.level : "CALIBRATING";
    halo.material.color.setHex(lvlCol[lv]);
    halo.material.opacity = lv === "ALERT" ? 0.35 + 0.35 * Math.sin(t * 6) : 0.4;
    halo.scale.setScalar(1 + (lv === "ALERT" ? 0.08 * Math.sin(t * 6) : 0));
    if (s) {
      const d = s.diag, warn = lv === "ALERT" ? (d.alive && d.cls !== "none" ? d.label : "Engine deviating from twin") : lv === "WATCH" ? "Drift building" : lv === "CALIBRATING" ? `Learning engine ${Math.round(H.calib * 100)}%` : "Engine matches twin";
      callout.innerHTML = `<b>ENGINE</b><span class="lv ${lv}">${lv === "CALIBRATING" ? "LEARNING" : lv}</span><i>${warn}</i>`;
    }
    // trail
    trailPts.unshift({ y: uav.position.y, c: new THREE.Color(lvlCol[lv]) });
    if (trailPts.length > trailN) trailPts.pop();
    const pa = trailGeo.attributes.position.array, ca = trailGeo.attributes.color.array;
    for (let i = 0; i < trailN; i++) {
      const p = trailPts[Math.min(i, trailPts.length - 1)] || { y: 0, c: new THREE.Color(0x3fb68b) };
      pa[i * 3] = 0; pa[i * 3 + 1] = p.y - 0.05; pa[i * 3 + 2] = 3.2 + i * 0.5;
      const fade = 1 - i / trailN;
      ca[i * 3] = p.c.r * fade; ca[i * 3 + 1] = p.c.g * fade; ca[i * 3 + 2] = p.c.b * fade;
    }
    trailGeo.attributes.position.needsUpdate = true; trailGeo.attributes.color.needsUpdate = true;
  }
  return { update };
}
