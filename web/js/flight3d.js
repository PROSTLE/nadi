// Command view scene: a MALE-class UAV (pusher piston engine, inverted-V tail) flying the
// real flight profile from the engine stream: it sits on the runway during run-up, rolls,
// rotates and climbs on the live altitude / airspeed, then cruises over GPU-generated terrain.
// Units: 1 = 1 m horizontally; altitude is drawn at ALT_SCALE so the ground stays in view.
import { THREE } from "./stage.js";
import { CSS2DObject } from "three/addons/renderers/CSS2DRenderer.js";

const ALT_SCALE = 0.16;          // 900 m flies 144 m above the valley floor in the scene
const TERRAIN = 5200, SEG = 260;
const SUN_DIR = new THREE.Vector3(-0.55, 0.32, -0.77).normalize();

// ------------------------------------------------------------------ GLSL noise
const NOISE = /* glsl */`
float h21(vec2 p){ p = fract(p * vec2(123.34, 456.21)); p += dot(p, p + 45.32); return fract(p.x * p.y); }
float vnoise(vec2 p){ vec2 i = floor(p), f = fract(p); vec2 u = f * f * (3.0 - 2.0 * f);
  return mix(mix(h21(i), h21(i + vec2(1,0)), u.x), mix(h21(i + vec2(0,1)), h21(i + vec2(1,1)), u.x), u.y); }
float fbm(vec2 p){ float v = 0.0, a = 0.5; for (int k = 0; k < 6; k++){ v += a * vnoise(p); p = p * 2.03 + 17.1; a *= 0.5; } return v; }
float ridge(vec2 p){ float v = 0.0, a = 0.5; for (int k = 0; k < 5; k++){ float n = 1.0 - abs(vnoise(p) * 2.0 - 1.0); v += a * n * n; p = p * 2.1 + 9.7; a *= 0.5; } return v; }
uniform vec2 uOff; uniform float uRunZ;
float terrainH(vec2 w){
  vec2 p = w + uOff;
  float hills = fbm(p * 0.0021) * 70.0 - 28.0;
  float side = smoothstep(260.0, 1500.0, abs(w.x));
  float mnt = ridge(p * 0.0011 + 3.0) * 520.0 * side;
  float h = hills * (0.45 + 0.55 * side) + mnt;
  // the runway and its apron are flat
  float rz = w.y - uRunZ;
  float onRun = (1.0 - smoothstep(40.0, 140.0, abs(w.x))) * (1.0 - smoothstep(0.0, 260.0, max(rz - 30.0, -rz - 1300.0)));
  return mix(h, -0.5, onRun);
}`;

function terrainMaterial(uniforms) {
  const m = new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.96, metalness: 0.0 });
  m.onBeforeCompile = (sh) => {
    Object.assign(sh.uniforms, uniforms);
    sh.vertexShader = sh.vertexShader
      .replace("#include <common>", "#include <common>\n" + NOISE + "\nvarying float vH; varying float vSlope; varying vec2 vW;")
      .replace("#include <beginnormal_vertex>", `
        float e = 6.0;
        float hc = terrainH(position.xz);
        float hx = terrainH(position.xz + vec2(e, 0.0));
        float hz = terrainH(position.xz + vec2(0.0, e));
        vec3 objectNormal = normalize(vec3(hc - hx, e, hc - hz));
        vSlope = objectNormal.y; vH = hc; vW = position.xz + uOff;`)
      .replace("#include <begin_vertex>", "vec3 transformed = vec3(position.x, hc, position.z);");
    sh.fragmentShader = sh.fragmentShader
      .replace("#include <common>", "#include <common>\nvarying float vH; varying float vSlope; varying vec2 vW;\nfloat fh(vec2 p){ p = fract(p * vec2(123.34, 456.21)); p += dot(p, p + 45.32); return fract(p.x * p.y); }\nfloat fn(vec2 p){ vec2 i = floor(p), f = fract(p); vec2 u = f*f*(3.0-2.0*f); return mix(mix(fh(i), fh(i+vec2(1,0)), u.x), mix(fh(i+vec2(0,1)), fh(i+vec2(1,1)), u.x), u.y); }")
      .replace("#include <color_fragment>", `
        float n = fn(vW * 0.05) * 0.5 + fn(vW * 0.006) * 0.5;
        vec3 grass = mix(vec3(0.045, 0.085, 0.035), vec3(0.09, 0.13, 0.05), n);
        vec3 dry   = vec3(0.15, 0.14, 0.085);
        vec3 rock  = mix(vec3(0.20, 0.19, 0.18), vec3(0.30, 0.28, 0.26), n);
        vec3 snow  = vec3(0.80, 0.83, 0.86);
        vec3 c = mix(grass, dry, smoothstep(0.35, 0.75, fn(vW * 0.0015)));
        c = mix(c, rock, smoothstep(0.86, 0.68, vSlope) * smoothstep(20.0, 90.0, vH) + smoothstep(140.0, 260.0, vH) * 0.6);
        c = mix(c, snow, smoothstep(300.0, 380.0, vH + n * 60.0) * smoothstep(0.55, 0.8, vSlope));
        // fields and roads near the valley floor
        float field = step(0.5, fract(vW.x * 0.004 + fn(vW * 0.002))) * (1.0 - smoothstep(10.0, 40.0, vH));
        c = mix(c, c * vec3(1.25, 1.2, 0.85), field * 0.35);
        diffuseColor.rgb = c;`);
  };
  return m;
}

// ------------------------------------------------------------------ sky
function sky() {
  return new THREE.Mesh(new THREE.SphereGeometry(9000, 48, 24), new THREE.ShaderMaterial({
    side: THREE.BackSide, depthWrite: false, fog: false,
    uniforms: { uSun: { value: SUN_DIR } },
    vertexShader: "varying vec3 vDir; void main(){ vDir = normalize(position); gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); gl_Position.z = gl_Position.w; }",
    fragmentShader: `
      uniform vec3 uSun; varying vec3 vDir;
      void main(){
        float h = vDir.y;
        vec3 zenith = vec3(0.035, 0.075, 0.14), mid = vec3(0.17, 0.25, 0.35), horizon = vec3(0.78, 0.56, 0.40), ground = vec3(0.10, 0.11, 0.12);
        vec3 c = mix(horizon, mid, smoothstep(0.0, 0.18, h));
        c = mix(c, zenith, smoothstep(0.18, 0.75, h));
        c = mix(ground, c, smoothstep(-0.05, 0.0, h));
        float s = max(dot(normalize(vDir), uSun), 0.0);
        c += vec3(1.0, 0.72, 0.45) * (pow(s, 6.0) * 0.35 + pow(s, 60.0) * 0.8) + vec3(1.0, 0.95, 0.85) * smoothstep(0.9993, 0.9997, s);
        gl_FragColor = vec4(c, 1.0);
      }`,
  }));
}

// ------------------------------------------------------------------ clouds
function cloudTexture() {
  const cv = document.createElement("canvas"); cv.width = cv.height = 128;
  const g = cv.getContext("2d");
  const img = g.createImageData(128, 128);
  for (let y = 0; y < 128; y++) for (let x = 0; x < 128; x++) {
    const dx = (x - 64) / 64, dy = (y - 64) / 64, r = Math.sqrt(dx * dx + dy * dy);
    let n = 0, a = 0.5, f = 3;
    for (let k = 0; k < 4; k++) { n += a * (Math.sin(x * 0.09 * f + k * 7) * Math.cos(y * 0.11 * f + k * 3) * 0.5 + 0.5); f *= 2; a *= 0.5; }
    const alpha = Math.max(0, 1 - r) ** 1.6 * (0.55 + 0.45 * n);
    const i = (y * 128 + x) * 4;
    img.data[i] = img.data[i + 1] = img.data[i + 2] = 255; img.data[i + 3] = Math.round(alpha * 255);
  }
  g.putImageData(img, 0, 0);
  const t = new THREE.CanvasTexture(cv); t.colorSpace = THREE.SRGBColorSpace; return t;
}

// ------------------------------------------------------------------ UAV
function loftSurface(sections, mat) {
  // sections: array of arrays of Vector3 (same count each); builds a closed-ring loft
  const n = sections[0].length, pos = [], idx = [];
  sections.forEach(s => s.forEach(p => pos.push(p.x, p.y, p.z)));
  for (let i = 0; i < sections.length - 1; i++) for (let j = 0; j < n; j++) {
    const a = i * n + j, b = i * n + (j + 1) % n, c = (i + 1) * n + j, d = (i + 1) * n + (j + 1) % n;
    idx.push(a, c, b, b, c, d);
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute("position", new THREE.Float32BufferAttribute(pos, 3));
  g.setIndex(idx); g.computeVertexNormals();
  return new THREE.Mesh(g, mat);
}
function airfoil(chord, thick, n = 18) {
  // symmetric NACA-like section in the local (x = chord, y = thickness) plane, leading edge at 0
  const up = [], lo = [];
  for (let i = 0; i <= n; i++) {
    const x = (1 - Math.cos(Math.PI * i / n)) / 2;
    const t = 5 * thick * (0.2969 * Math.sqrt(x) - 0.126 * x - 0.3516 * x * x + 0.2843 * x ** 3 - 0.1036 * x ** 4);
    up.push([x * chord, t * chord]); lo.push([x * chord, -t * chord]);
  }
  return up.concat(lo.reverse().slice(1, -1));
}
function wing(span, rootChord, tipChord, dihedral, sweep, thick, mat, side) {
  const st = [];
  const N = 10;
  for (let i = 0; i <= N; i++) {
    const s = i / N, chord = rootChord + (tipChord - rootChord) * s;
    const y = side * s * span, z0 = sweep * s * span;
    st.push(airfoil(chord, thick).map(([x, t]) => new THREE.Vector3(y, t + Math.abs(y) * Math.tan(dihedral), z0 + x - chord * 0.3)));
  }
  return loftSurface(st, mat);
}

function buildUav() {
  const uav = new THREE.Group();
  const skin = new THREE.MeshStandardMaterial({ color: 0xb4bcc4, metalness: 0.25, roughness: 0.5 });
  const darker = new THREE.MeshStandardMaterial({ color: 0x7d868f, metalness: 0.3, roughness: 0.55 });
  const black = new THREE.MeshStandardMaterial({ color: 0x15181c, metalness: 0.3, roughness: 0.45 });
  const glass = new THREE.MeshStandardMaterial({ color: 0x0b1420, metalness: 0.9, roughness: 0.08 });

  // fuselage: lathe profile along the body axis (nose at -z)
  const prof = [];
  const L = 8.3;
  for (let i = 0; i <= 40; i++) {
    const s = i / 40;
    let r;
    if (s < 0.12) r = 0.42 * Math.sin((s / 0.12) * Math.PI / 2) ** 0.7;          // rounded nose
    else if (s < 0.55) r = 0.42 + 0.06 * Math.sin((s - 0.12) / 0.43 * Math.PI);  // payload bay
    else r = 0.42 - (s - 0.55) / 0.45 * 0.26;                                     // tail cone
    prof.push(new THREE.Vector2(Math.max(0.02, r), s * L));
  }
  const fus = new THREE.Mesh(new THREE.LatheGeometry(prof, 40), skin);
  fus.rotation.x = Math.PI / 2; fus.position.z = -L * 0.42; fus.scale.set(1, 1, 1.12);   // nose forward (-z), slightly oval
  uav.add(fus);
  // satcom bulge on top of the nose
  const dome = new THREE.Mesh(new THREE.SphereGeometry(0.5, 32, 20), skin);
  dome.scale.set(0.95, 0.62, 1.9); dome.position.set(0, 0.2, -2.55); uav.add(dome);
  // EO/IR turret under the nose
  const turret = new THREE.Group(); turret.position.set(0, -0.48, -2.6);
  const ball = new THREE.Mesh(new THREE.SphereGeometry(0.26, 32, 20), darker); turret.add(ball);
  const lens = new THREE.Mesh(new THREE.CircleGeometry(0.1, 24), glass); lens.position.set(0, -0.05, -0.25); lens.rotation.y = Math.PI; turret.add(lens);
  const yoke = new THREE.Mesh(new THREE.CylinderGeometry(0.12, 0.16, 0.18, 20), darker); yoke.position.y = 0.2; turret.add(yoke);
  uav.add(turret);
  // wing: high aspect ratio, slight dihedral, mounted mid-fuselage
  for (const side of [1, -1]) {
    const w = wing(8.4, 1.15, 0.5, 0.045, 0.06, 0.15, skin, side); w.position.set(0, 0.28, -0.2); uav.add(w);
    // control-surface lines (aileron / flap hinge)
    const hinge = new THREE.Mesh(new THREE.BoxGeometry(7.4, 0.012, 0.02), darker);
    hinge.position.set(side * 4.6, 0.36 + 4.6 * Math.tan(0.045), 0.3); uav.add(hinge);
    const tipLight = new THREE.Mesh(new THREE.SphereGeometry(0.05, 10, 8), new THREE.MeshBasicMaterial({ color: side > 0 ? 0x30ff70 : 0xff3030 }));
    tipLight.position.set(side * 8.42, 0.28 + 8.4 * Math.tan(0.045), 0.0); uav.add(tipLight);
  }
  // inverted-V tail + ventral fin
  for (const side of [1, -1]) {
    const t = wing(2.1, 0.75, 0.38, 0, 0.18, 0.11, skin, side);
    t.rotation.z = -side * 0.7; t.position.set(0, 0.0, 3.95); uav.add(t);
  }
  const vfin = wing(0.9, 0.6, 0.35, 0, 0.25, 0.1, skin, 1); vfin.rotation.z = -Math.PI / 2; vfin.position.set(0, -0.2, 3.6); uav.add(vfin);
  // engine cooling scoops and exhaust
  for (const side of [1, -1]) {
    const scoop = new THREE.Mesh(new THREE.BoxGeometry(0.12, 0.16, 0.5), darker); scoop.position.set(side * 0.3, 0.25, 2.4); uav.add(scoop);
  }
  const exhaustGlowMat = new THREE.MeshBasicMaterial({ color: 0xff7a33, transparent: true, opacity: 0, depthWrite: false });
  const exhaust = new THREE.Mesh(new THREE.SphereGeometry(0.11, 14, 10), exhaustGlowMat); exhaust.position.set(0.22, -0.2, 4.45); uav.add(exhaust);
  // pusher propeller
  const prop = new THREE.Group(); prop.position.z = 4.95;
  const spinner = new THREE.Mesh(new THREE.ConeGeometry(0.16, 0.42, 24), black); spinner.rotation.x = Math.PI / 2; spinner.position.z = 0.15; prop.add(spinner);
  const bladeGeo = new THREE.BoxGeometry(0.16, 1.25, 0.035); bladeGeo.translate(0, 0.66, 0);
  for (let k = 0; k < 3; k++) { const b = new THREE.Mesh(bladeGeo, black); const piv = new THREE.Group(); b.rotation.y = 0.35; piv.add(b); piv.rotation.z = k * 2 * Math.PI / 3; prop.add(piv); }
  uav.add(prop);
  const disc = new THREE.Mesh(new THREE.CircleGeometry(1.3, 48), new THREE.MeshBasicMaterial({ color: 0xc8d0d8, transparent: true, opacity: 0, side: THREE.DoubleSide, depthWrite: false }));
  disc.position.z = 4.96; uav.add(disc);
  // antennas
  for (const [x, z, h] of [[0, -1.2, 0.35], [0, 1.4, 0.25]]) { const a = new THREE.Mesh(new THREE.BoxGeometry(0.03, h, 0.18), darker); a.position.set(x, 0.42 + h / 2, z); a.rotation.x = 0.3; uav.add(a); }
  // landing gear (retracts after take-off)
  const gear = new THREE.Group();
  const strutMat = new THREE.MeshStandardMaterial({ color: 0x9aa2aa, metalness: 0.7, roughness: 0.3 });
  const tyre = new THREE.CylinderGeometry(0.17, 0.17, 0.1, 20); tyre.rotateZ(Math.PI / 2);
  const leg = (x, z, len) => {
    const g = new THREE.Group(); g.position.set(x, -0.3, z);
    const s = new THREE.Mesh(new THREE.CylinderGeometry(0.035, 0.035, len, 8), strutMat); s.position.y = -len / 2; g.add(s);
    const w = new THREE.Mesh(tyre, black); w.position.y = -len; g.add(w);
    gear.add(g); return g;
  };
  const gears = [leg(0, -2.0, 0.75), leg(0.95, 0.35, 0.85), leg(-0.95, 0.35, 0.85)];
  gears[1].rotation.z = 0.35; gears[2].rotation.z = -0.35;
  uav.add(gear);
  const strobe = new THREE.Mesh(new THREE.SphereGeometry(0.05, 8, 8), new THREE.MeshBasicMaterial({ color: 0xffffff })); strobe.position.set(0, 0.5, 0.9); uav.add(strobe);
  const beacon = new THREE.PointLight(0xffffff, 0, 25); strobe.add(beacon);
  uav.traverse(o => { if (o.isMesh) { o.castShadow = true; } });
  return { uav, prop, disc, exhaustGlowMat, exhaust, gears, strobe, beacon, groundY: 1.33 };
}

// ------------------------------------------------------------------ runway
function runway() {
  const g = new THREE.Group();
  const cv = document.createElement("canvas"); cv.width = 64; cv.height = 1024;
  const c = cv.getContext("2d");
  c.fillStyle = "#2a2d31"; c.fillRect(0, 0, 64, 1024);
  for (let i = 0; i < 3000; i++) { c.fillStyle = `rgba(${Math.random() > 0.5 ? 255 : 0},${Math.random() > 0.5 ? 255 : 0},255,0.03)`; c.fillRect(Math.random() * 64, Math.random() * 1024, 2, 2); }
  c.fillStyle = "#d9dde2";
  for (let y = 40; y < 1000; y += 36) c.fillRect(31, y, 2, 18);          // centre line
  for (let k = 0; k < 6; k++) { c.fillRect(6 + k * 4, 996, 2, 22); c.fillRect(56 - k * 4, 996, 2, 22); }   // threshold bars
  c.fillRect(1, 0, 1.5, 1024); c.fillRect(61.5, 0, 1.5, 1024);
  const t = new THREE.CanvasTexture(cv); t.colorSpace = THREE.SRGBColorSpace; t.anisotropy = 8;
  const strip = new THREE.Mesh(new THREE.PlaneGeometry(30, 1200), new THREE.MeshStandardMaterial({ map: t, roughness: 0.9 }));
  strip.rotation.x = -Math.PI / 2; strip.position.set(0, 0.05, -580); strip.receiveShadow = true; g.add(strip);
  const lights = new THREE.InstancedMesh(new THREE.SphereGeometry(0.13, 6, 4), new THREE.MeshBasicMaterial({ color: 0xc9a46a }), 120);
  const m = new THREE.Matrix4(); let i = 0;
  for (let z = 0; z < 1200 && i < 120; z += 20) { m.makeTranslation(-16, 0.3, -z); lights.setMatrixAt(i++, m); m.makeTranslation(16, 0.3, -z); lights.setMatrixAt(i++, m); }
  g.add(lights);
  return g;
}

// ------------------------------------------------------------------ scene
export function buildFlight(stage) {
  const S = stage.scene;
  S.background = new THREE.Color(0x0b1622);
  S.fog = new THREE.Fog(0x6f6a66, 900, 4200);
  S.add(sky());
  S.environment = null;
  stage.renderer.toneMappingExposure = 1.05;
  const hemi = new THREE.HemisphereLight(0x9fb7cf, 0x2a2520, 0.75); S.add(hemi);
  const sun = new THREE.DirectionalLight(0xffd9b0, 2.0);
  sun.castShadow = true; sun.shadow.mapSize.set(2048, 2048);
  Object.assign(sun.shadow.camera, { left: -30, right: 30, top: 30, bottom: -30, near: 1, far: 400 });
  sun.shadow.bias = -0.0005;
  S.add(sun); S.add(sun.target);

  const uniforms = { uOff: { value: new THREE.Vector2(0, 0) }, uRunZ: { value: 0 } };
  const geo = new THREE.PlaneGeometry(TERRAIN, TERRAIN, SEG, SEG); geo.rotateX(-Math.PI / 2);
  const ground = new THREE.Mesh(geo, terrainMaterial(uniforms)); ground.receiveShadow = true; ground.frustumCulled = false;
  S.add(ground);
  const water = new THREE.Mesh(new THREE.PlaneGeometry(TERRAIN, TERRAIN), new THREE.MeshStandardMaterial({ color: 0x1a2b3a, roughness: 0.15, metalness: 0.6 }));
  water.rotation.x = -Math.PI / 2; water.position.y = -12; S.add(water);
  const rw = runway(); S.add(rw);

  // clouds: clusters of soft sprites in two layers
  const ctex = cloudTexture();
  const clouds = new THREE.Group(); S.add(clouds);
  const cmat = new THREE.SpriteMaterial({ map: ctex, color: 0xe9dfd6, transparent: true, opacity: 0.85, depthWrite: false, fog: true });
  const cshade = new THREE.SpriteMaterial({ map: ctex, color: 0x8b8f99, transparent: true, opacity: 0.7, depthWrite: false, fog: true });
  for (let c = 0; c < 46; c++) {
    const cl = new THREE.Group();
    const layer = c % 3 === 0 ? 320 : 170;
    cl.position.set((Math.random() - 0.5) * 3600, layer + Math.random() * 60, -Math.random() * 4200 + 600);
    const puffs = 7 + Math.floor(Math.random() * 9), size = 60 + Math.random() * 80;
    for (let p = 0; p < puffs; p++) {
      const s = new THREE.Sprite(p < puffs * 0.35 ? cshade : cmat);
      const k = size * (0.6 + Math.random() * 0.7);
      s.scale.set(k * 1.6, k, 1);
      s.position.set((Math.random() - 0.5) * size * 2.2, (p < puffs * 0.35 ? -0.15 : 0.12) * size + Math.random() * size * 0.25, (Math.random() - 0.5) * size);
      cl.add(s);
    }
    clouds.add(cl);
  }

  const U = buildUav();
  S.add(U.uav);

  const callout = document.createElement("div"); callout.className = "tag3d callout";
  const co = new CSS2DObject(callout); co.position.set(0, 2.2, 0); U.uav.add(co);

  stage.camera.near = 0.5; stage.camera.far = 12000; stage.camera.updateProjectionMatrix();
  stage.camera.position.set(16, 6, 22);
  stage.controls.maxDistance = 220; stage.controls.minDistance = 8;
  stage.controls.maxPolarAngle = Math.PI * 0.62;

  let dist = 0, altVis = 0, pitch = 0, gearPos = 1, lastT = null, vy = 0;
  const prevTarget = new THREE.Vector3();
  const lvlCol = { CALIBRATING: "#8C9DB2", NOMINAL: "#3BE07F", WATCH: "#FFB020", ALERT: "#FF4B4B" };

  function update(s, dt, t) {
    const inp = s ? s.inputs : { alt_m: 0, tas_ms: 0, throttle: 0.3 };
    const warp = s ? Math.max(1, s.warp || 1) : 1;
    // new flight: back to the runway
    if (s && lastT != null && s.t + 1 < lastT) { dist = 0; altVis = 0; gearPos = 1; }
    if (s && lastT == null && (inp.alt_m || 0) > 30) {
      // page opened mid-flight: start well past the runway, gear up, at altitude
      dist = 9000; gearPos = 0; altVis = inp.alt_m * ALT_SCALE;
    }
    if (s) lastT = s.t;
    const tas = inp.tas_ms || 0;
    dist += tas * dt * warp;
    uniforms.uOff.value.set(0, -dist);
    uniforms.uRunZ.value = dist + 70;
    rw.position.z = dist + 70;          // start 70 m past the threshold
    rw.visible = dist < 7000;
    clouds.children.forEach(c => { c.position.z += tas * dt * warp; if (c.position.z > 900) { c.position.z -= 5000; c.position.x = (Math.random() - 0.5) * 3600; } });

    const targetAlt = (inp.alt_m || 0) * ALT_SCALE;
    const prevAlt = altVis;
    altVis += (targetAlt - altVis) * Math.min(1, dt * 1.5);
    vy = (altVis - prevAlt) / Math.max(dt, 1e-3);
    const onGround = (inp.alt_m || 0) < 1.0;
    const y = U.groundY + altVis;
    // attitude: rotate on take-off, climb pitch from vertical speed, gentle bank
    const wantPitch = onGround ? (tas > 26 ? 0.08 : 0) : Math.max(-0.12, Math.min(0.22, vy * 0.05 + 0.03));
    pitch += (wantPitch - pitch) * Math.min(1, dt * 2);
    const bank = onGround ? 0 : Math.sin(t * 0.11) * 0.16 + Math.sin(t * 0.037) * 0.08;
    U.uav.position.set(0, y + (onGround ? 0 : Math.sin(t * 0.9) * 0.08), 0);
    U.uav.rotation.set(pitch, Math.sin(t * 0.05) * 0.03, bank);
    // gear retracts once airborne above ~30 m
    const gearWant = (inp.alt_m || 0) < 30 ? 1 : 0;
    gearPos += (gearWant - gearPos) * Math.min(1, dt * 0.8);
    U.gears.forEach((g, i) => { g.rotation.x = (1 - gearPos) * (i === 0 ? -1.5 : 1.5); g.visible = gearPos > 0.03; });
    // propeller and exhaust
    const rpm = s ? s.health.meas[0] : 2000;
    U.prop.rotation.z += dt * (rpm / 2.43 / 60) * Math.PI * 2 * 0.12;
    U.disc.material.opacity = Math.min(0.06, rpm / 90000);
    const egt = s ? s.health.meas[2] : 600;
    U.exhaustGlowMat.opacity = Math.max(0, Math.min(1, (egt - 550) / 400));
    U.exhaust.scale.setScalar(1 + U.exhaustGlowMat.opacity * 1.5);
    // strobe
    const on = (t % 1.3) < 0.07;
    U.strobe.visible = on; U.beacon.intensity = on ? 3 : 0;
    // keep the camera with the aircraft (orbit stays user-controlled)
    const tgt = U.uav.position;
    const d = tgt.clone().sub(prevTarget);
    stage.camera.position.add(d); stage.controls.target.copy(tgt); prevTarget.copy(tgt);
    // shadow camera follows
    sun.position.copy(tgt).addScaledVector(SUN_DIR, 200); sun.target.position.copy(tgt);
    // callout
    if (s) {
      const H = s.health, D = s.diag, lv = H.level;
      const phase = onGround ? (tas > 3 ? "TAKE-OFF ROLL" : "RUN-UP") : vy > 0.5 ? "CLIMB" : vy < -0.5 ? "DESCENT" : "CRUISE";
      const msg = lv === "ALERT" ? (D.alive && D.cls !== "none" ? D.label : "Engine deviating from twin") : lv === "WATCH" ? "Drift building" : lv === "CALIBRATING" ? `Learning this engine ${Math.round(H.calib * 100)}%` : "Engine matches twin";
      callout.innerHTML = `<div class="r"><b>${phase}</b><span>${Math.round(inp.alt_m)} m · ${Math.round(tas * 1.944)} kt</span></div><div class="lv" style="color:${lvlCol[lv]}">${lv === "CALIBRATING" ? "LEARNING" : lv}</div><i>${msg}</i>`;
    }
  }
  return { update, alt: () => altVis };
}
