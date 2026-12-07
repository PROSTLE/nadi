// Shared three.js stage: renderer, camera, controls, bloom, labels, resize.
import * as THREE from "three";
import { OrbitControls } from "three/addons/controls/OrbitControls.js";
import { EffectComposer } from "three/addons/postprocessing/EffectComposer.js";
import { RenderPass } from "three/addons/postprocessing/RenderPass.js";
import { UnrealBloomPass } from "three/addons/postprocessing/UnrealBloomPass.js";
import { OutputPass } from "three/addons/postprocessing/OutputPass.js";
import { CSS2DRenderer } from "three/addons/renderers/CSS2DRenderer.js";
import { RoomEnvironment } from "three/addons/environments/RoomEnvironment.js";

export { THREE };

const stages = [];
let activeView = null;

export function setActiveView(v) { activeView = v; }

export function createStage(host, opts = {}) {
  const renderer = new THREE.WebGLRenderer({ antialias: true, alpha: false, powerPreference: "high-performance" });
  renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
  renderer.outputColorSpace = THREE.SRGBColorSpace;
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  renderer.toneMappingExposure = opts.exposure ?? 1.0;
  renderer.shadowMap.enabled = !!opts.shadows;
  renderer.shadowMap.type = THREE.PCFSoftShadowMap;
  host.appendChild(renderer.domElement);

  const labels = new CSS2DRenderer();
  labels.domElement.className = "labels-layer";
  host.appendChild(labels.domElement);

  const scene = new THREE.Scene();
  scene.background = new THREE.Color(opts.background ?? 0x0b0e12);
  if (opts.fog) scene.fog = new THREE.Fog(opts.background ?? 0x0b0e12, opts.fog[0], opts.fog[1]);
  if (opts.environment !== false) {
    const pm = new THREE.PMREMGenerator(renderer);
    scene.environment = pm.fromScene(new RoomEnvironment(renderer), 0.04).texture;
  }

  const camera = new THREE.PerspectiveCamera(opts.fov ?? 40, 1, 0.05, opts.far ?? 2000);
  camera.position.set(...(opts.camera ?? [4, 3, 6]));
  const controls = new OrbitControls(camera, labels.domElement);
  controls.enableDamping = true;
  controls.dampingFactor = 0.08;
  controls.target.set(...(opts.target ?? [0, 0, 0]));
  if (opts.autoRotate) { controls.autoRotate = true; controls.autoRotateSpeed = opts.autoRotate; }

  const composer = new EffectComposer(renderer);
  composer.addPass(new RenderPass(scene, camera));
  const bloom = new UnrealBloomPass(new THREE.Vector2(256, 256), opts.bloom ?? 0.55, 0.6, opts.bloomThreshold ?? 0.82);
  composer.addPass(bloom);
  composer.addPass(new OutputPass());

  const st = { host, renderer, labels, scene, camera, controls, composer, bloom, view: opts.view,
               update: null, clock: new THREE.Clock(), visible: true, envIntensity: opts.envIntensity };

  const resize = () => {
    const w = host.clientWidth, h = host.clientHeight;
    if (!w || !h) return;
    renderer.setSize(w, h, false);
    renderer.domElement.style.width = w + "px";
    renderer.domElement.style.height = h + "px";
    labels.setSize(w, h);
    composer.setSize(w, h);
    camera.aspect = w / h;
    camera.updateProjectionMatrix();
  };
  new ResizeObserver(resize).observe(host);
  resize();
  stages.push(st);
  return st;
}

function frame() {
  requestAnimationFrame(frame);
  for (const st of stages) {
    if (st.view && st.view !== activeView) continue;
    if (!st.host.clientWidth) continue;
    const dt = Math.min(st.clock.getDelta(), 0.1);
    if (st.envIntensity != null && !st.envDone) {
      st.scene.traverse(o => { const m = o.material; if (m && "envMapIntensity" in m) m.envMapIntensity = st.envIntensity; });
      st.envDone = true;
    }
    if (st.update) st.update(dt, st.clock.elapsedTime);
    st.controls.update();
    st.composer.render();
    st.labels.render(st.scene, st.camera);
  }
}
requestAnimationFrame(frame);

// ---------------------------------------------------------------- helpers --
export function mat(color, o = {}) {
  return new THREE.MeshStandardMaterial({ color, metalness: o.metal ?? 0.6, roughness: o.rough ?? 0.4,
    emissive: o.emissive ?? 0x000000, emissiveIntensity: o.ei ?? 1, transparent: o.opacity != null,
    opacity: o.opacity ?? 1, side: o.side ?? THREE.FrontSide, flatShading: !!o.flat });
}

export function tube(points, radius, material, segs = 48) {
  const curve = new THREE.CatmullRomCurve3(points.map(p => new THREE.Vector3(...p)));
  const m = new THREE.Mesh(new THREE.TubeGeometry(curve, segs, radius, 12, false), material);
  m.userData.curve = curve;
  return m;
}

// Temperature -> colour ramp (cool steel -> amber -> red-hot)
export function heatColor(x, out = new THREE.Color()) {
  x = Math.max(0, Math.min(1, x));
  const stops = [[0, [0.28, 0.33, 0.40]], [0.45, [0.62, 0.55, 0.40]], [0.7, [0.95, 0.55, 0.15]], [1, [1.0, 0.18, 0.08]]];
  for (let i = 1; i < stops.length; i++) {
    if (x <= stops[i][0]) {
      const [a, ca] = stops[i - 1], [b, cb] = stops[i];
      const k = (x - a) / (b - a);
      return out.setRGB(ca[0] + (cb[0] - ca[0]) * k, ca[1] + (cb[1] - ca[1]) * k, ca[2] + (cb[2] - ca[2]) * k);
    }
  }
  return out.setRGB(1, 0.18, 0.08);
}

export function gridFloor(size = 20, div = 40, color = 0x1a2029) {
  const g = new THREE.GridHelper(size, div, color, color);
  g.material.transparent = true;
  g.material.opacity = 0.5;
  return g;
}
