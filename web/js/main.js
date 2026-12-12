import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import GUI from 'three/addons/libs/lil-gui.module.min.js';
import { parseBVH, findLoop } from './bvh.js';
import { buildStickFigure, SOMA } from './stickman.js';
import { buildAdventurer, capeTrim } from './adventurer.js';
import { makeSkirt, makeCape } from './cloth.js';
import { WalkMotion } from './walk.js';
import { LiveMotion, liveAvailable } from './live.js';
import { makeBox, approach, startClimb } from './box.js';
import { Punch } from './punch.js';
import { makePunchPoses, strikeInMotion, previewPunchPose } from './punchpose.js';

// live: generated on request by the engine process and steered by the user (Electron only)
// mode 'loop': find a seamless loop inside the take; 'once': play the whole take, then restart
const LIVE = 'リアルタイム生成（操作できる）';
const MOTIONS = {
  [LIVE]: { live: true, skeleton: 'data/mb_walk_straight.bvh' },
  'MotionBricks: 直進歩行': { file: 'data/mb_walk_straight.bvh', mode: 'loop' },
  'MotionBricks: 曲がる道': { file: 'data/mb_walk_path.bvh', mode: 'once' },
  'MotionBricks: 歩く→走る→歩く': { file: 'data/mb_jog_straight.bvh', mode: 'once' },
};

// ---------------------------------------------------------------- scene
const renderer = new THREE.WebGLRenderer({ antialias: true });
renderer.setPixelRatio(Math.min(devicePixelRatio, 2));
renderer.setSize(innerWidth, innerHeight);
renderer.shadowMap.enabled = true;
renderer.shadowMap.type = THREE.PCFSoftShadowMap;
renderer.toneMapping = THREE.ACESFilmicToneMapping;
document.body.appendChild(renderer.domElement);

const scene = new THREE.Scene();
scene.background = new THREE.Color(0xbfc8d2);
scene.fog = new THREE.Fog(0xbfc8d2, 12, 40);
const camera = new THREE.PerspectiveCamera(35, innerWidth / innerHeight, 0.05, 200);
camera.position.set(2.2, 1.4, 3.2);
const controls = new OrbitControls(camera, renderer.domElement);
controls.target.set(0, 0.95, 0);
controls.enableDamping = true;

scene.add(new THREE.HemisphereLight(0xffffff, 0x8a7a6a, 1.2));
const sun = new THREE.DirectionalLight(0xffffff, 2.2);
sun.castShadow = true;
sun.shadow.mapSize.set(2048, 2048);
Object.assign(sun.shadow.camera, { left: -3, right: 3, top: 3, bottom: -3, near: 0.5, far: 20 });
sun.shadow.bias = -0.0005;
scene.add(sun, sun.target);

const ground = new THREE.Mesh(new THREE.PlaneGeometry(400, 400), new THREE.MeshStandardMaterial({ color: 0xa9a49a, roughness: 1 }));
ground.rotation.x = -Math.PI / 2;
ground.receiveShadow = true;
scene.add(ground);
const grid = new THREE.GridHelper(40, 40, 0x666666, 0x888888);
grid.position.y = 0.001;
scene.add(grid);
const box = makeBox();
box.visible = false;
scene.add(box);

// ---------------------------------------------------------------- state
const params = new URLSearchParams(location.search);
const state = {
  // ?motion=<substring of a motion name> selects the start-up motion
  motion: Object.keys(MOTIONS).find((k) => k.includes(params.get('motion') ?? '\u0000'))
    ?? Object.keys(MOTIONS)[liveAvailable() ? 0 : 1],
  run: false,
  walkSpeed: 1.3,
  jogSpeed: 2.6,
  speed: 1.0,
  paused: false,
  follow: true,
  skirt: false,
  cape: true,
  wind: 0.0,
  display: 'model',
  showColliders: false,
  wireframe: false,
};
const loader = new THREE.FileLoader();
let fig = null; // built from the first loaded BVH (SOMA skeleton, 77 joints)
let punch = null; // Space while playing a BVH: right jab layered over it (live mode: MotionBricks, see throwPunch)
let bvh, loop, frame, rootOffset, skirt, cape, skirtMesh, capeMesh;
let live = null;      // LiveMotion while the live mode is selected
let restarting = false;
const trim = capeTrim();
const clothMats = {
  skirt: new THREE.MeshStandardMaterial({ color: 0x8a6a45, roughness: 0.9, side: THREE.DoubleSide }),
  cape: new THREE.MeshStandardMaterial({ color: 0x5e6b33, roughness: 0.85, side: THREE.DoubleSide }),
};

// ---------------------------------------------------------------- colliders
// The stick figure has no flesh: the cloth collides with these "body volume" capsules.
const CAPS = [
  // [joint A, joint B, r0, r1, torso?]
  [SOMA.thighL, SOMA.thighR, 0.085, 0.085],          // hips
  [SOMA.hips, SOMA.waist, 0.151, 0.136, true],     // keep cape outside flared tunic
  [SOMA.waist, SOMA.chest, 0.115, 0.12, true],       // belly / back
  [SOMA.chest, SOMA.neck, 0.12, 0.07, true],         // chest / upper back
  [SOMA.thighL, SOMA.kneeL, 0.085, 0.052],
  [SOMA.thighR, SOMA.kneeR, 0.085, 0.052],
  [SOMA.kneeL, SOMA.ankleL, 0.052, 0.04],
  [SOMA.kneeR, SOMA.ankleR, 0.052, 0.04],
  [SOMA.shoulderL, SOMA.elbowL, 0.048, 0.04],
  [SOMA.shoulderR, SOMA.elbowR, 0.048, 0.04],
  [SOMA.elbowL, SOMA.wristL, 0.038, 0.03],
  [SOMA.elbowR, SOMA.wristR, 0.038, 0.03],
];
const capsules = CAPS.map(([a, b, r0, r1, torso]) => ({ a, b, r0, r1, torso: !!torso, a0: new THREE.Vector3(), b0: new THREE.Vector3(), a1: new THREE.Vector3(), b1: new THREE.Vector3() }));
const skirtCaps = () => capsules.filter((c) => !c.torso);
function updateCapsules(first = false) {
  for (const c of capsules) {
    if (!first) { c.a0.copy(c.a1); c.b0.copy(c.b1); }
    fig.world(c.a, c.a1);
    fig.world(c.b, c.b1);
    if (first) { c.a0.copy(c.a1); c.b0.copy(c.b1); }
  }
}
const colliderGroup = new THREE.Group();
scene.add(colliderGroup);
const colliderMat = new THREE.MeshStandardMaterial({ color: 0xffffff, transparent: true, opacity: 0.18, depthWrite: false, roughness: 1 });
const _up = new THREE.Vector3(0, 1, 0), _d = new THREE.Vector3();
const colliderMeshes = capsules.map((c) => {
  const g = new THREE.Group();
  const body = new THREE.Mesh(new THREE.CylinderGeometry(c.r1, c.r0, 1, 16, 1, true), colliderMat);
  const s0 = new THREE.Mesh(new THREE.SphereGeometry(c.r0, 16, 10), colliderMat);
  const s1 = new THREE.Mesh(new THREE.SphereGeometry(c.r1, 16, 10), colliderMat);
  g.add(body, s0, s1);
  colliderGroup.add(g);
  return { body, s0, s1 };
});
function drawColliders() {
  colliderGroup.visible = state.showColliders;
  if (!state.showColliders) return;
  capsules.forEach((c, i) => {
    const m = colliderMeshes[i];
    m.s0.position.copy(c.a1);
    m.s1.position.copy(c.b1);
    _d.subVectors(c.b1, c.a1);
    m.body.position.copy(c.a1).addScaledVector(_d, 0.5);
    m.body.scale.set(1, _d.length(), 1);
    m.body.quaternion.setFromUnitVectors(_up, _d.normalize());
  });
}

// ---------------------------------------------------------------- setup per motion
const hipsPos = (out = new THREE.Vector3()) => fig.world(SOMA.hips, out);

function updateDisplay() {
  if (!fig) return;
  const model = state.display === 'model';
  fig.showModel(model);
  clothMats.skirt.color.setHex(model ? 0x164654 : 0x8a6a45);
  clothMats.cape.color.setHex(model ? 0xffffff : 0x5e6b33);
  clothMats.cape.map = model ? trim : null;
  clothMats.cape.needsUpdate = true;
  const detail = model ? `三角形 ${fig.model.geometry.index.count / 3}` : `パーツ ${Object.keys(fig.parts).length}`;
  partsInfo.textContent = `関節 ${fig.list.length} / ${detail}`;
}

const recordedWalk = new WalkMotion();
async function loadMotion(name) {
  recordedWalk.reset();
  const m = MOTIONS[name];
  restarting = true;
  const text = await loader.loadAsync(m.file ?? m.skeleton);
  bvh = parseBVH(text);
  if (!fig || !fig.matches(bvh)) {
    if (fig) scene.remove(fig.mesh);
    fig = buildStickFigure(bvh);
    fig.setPose(bvh, 0, null);
    fig.model = buildAdventurer(fig);
    fig.mesh.add(fig.model);
    updateDisplay();
    punch = new Punch(fig);
    scene.add(fig.mesh);
  }
  box.visible = false;
  controlsPanel.show(!!m.live);
  if (m.live) {
    try {
      info.textContent = 'エンジン起動中…（初回はモデルの読み込みに数秒かかります）';
      live ??= new LiveMotion(fig);
      await live.start();
      box.visible = live.vaults;
      for (let i = 0; i < 200 && !live.ready(); i++) await new Promise((r) => setTimeout(r, 25));
      if (!live.ready()) throw new Error('エンジンからフレームが届きません');
    } catch (err) {
      console.error(err);
      live = null;
      state.motion = Object.keys(MOTIONS)[1];
      gui.controllersRecursive().forEach((c) => c.updateDisplay());
      await loadMotion(state.motion);
      info.textContent = `リアルタイム生成を使えません: ${err.message}`;
      return;
    }
    goal = null;
    heading = DEMO ? null : [0, 1];
    liveTime = 0;
    loop = null;
    rootOffset = new THREE.Vector3();
    info.textContent = '↑: 前進（30・75・90cmの箱を自動で乗り越え）  ↓: 振り返る  ←/→: 左右に30度ずつ旋回  Space: パンチ  WASD: 移動（カメラ基準）  Shift: 走る/歩く  クリック: そこへ歩く';
    if (!live.vaults) info.textContent = '箱のデータがありません。./start.sh --build-engine で更新してください。';
    restarting = false;
    buildGarments();
    return;
  }
  live = null;
  loop = m.mode === 'once' ? { a: 0, b: bvh.frameCount - 1, once: true } : findLoop(bvh);
  frame = loop.a;
  // start at the origin: offset the root so the hips start above (0, 0)
  fig.setPose(bvh, frame, null);
  const h = hipsPos();
  rootOffset = new THREE.Vector3(-h.x, 0, -h.z);
  const secs = ((loop.b - loop.a) * bvh.frameTime).toFixed(2);
  info.textContent = (loop.once ? `通し再生: ${secs} s（終わると最初から）` : `ループ: frames ${loop.a}–${loop.b} (${secs} s)`) + '  Space: パンチ';
  restarting = false;
  buildGarments();
}

// Garments are built around the first pose of the take, then settle for a moment.
function buildGarments() {
  for (const m of [skirtMesh, capeMesh]) if (m) { scene.remove(m); m.geometry.dispose(); }
  if (live) live.pose(); else fig.setPose(bvh, frame, rootOffset);
  skirt = makeSkirt(fig);
  cape = makeCape(fig);
  // The trim follows the simulated cloth, including folds and wind.
  const { rows, cols } = cape.opt;
  const uv = new Float32Array(rows * cols * 2);
  for (let r = 0; r < rows; r++) {
    for (let c = 0; c < cols; c++) {
      const i = (r * cols + c) * 2;
      uv[i] = c / (cols - 1);
      uv[i + 1] = r / (rows - 1);
    }
  }
  cape.geometry.setAttribute('uv', new THREE.BufferAttribute(uv, 2));
  skirtMesh = new THREE.Mesh(skirt.geometry, clothMats.skirt);
  capeMesh = new THREE.Mesh(cape.geometry, clothMats.cape);
  for (const m of [skirtMesh, capeMesh]) { m.castShadow = m.receiveShadow = true; m.frustumCulled = false; scene.add(m); }
  updateCapsules(true);
  for (let i = 0; i < 90; i++) { skirt.step(1 / 60, skirtCaps(), null); cape.step(1 / 60, capsules, null); updateCapsules(); }
  skirtMesh.visible = state.skirt;
  capeMesh.visible = state.cape;
  const h = hipsPos();
  camera.position.add(new THREE.Vector3(h.x - controls.target.x, 0, h.z - controls.target.z));
  controls.target.set(h.x, 0.95, h.z);
}

// ---------------------------------------------------------------- UI
const info = document.getElementById('info');
const partsInfo = document.getElementById('parts');
const gui = new GUI({ title: '設定' });
const displayMode = gui.add(state, 'display', { 'PS2風キャラ': 'model', '骨格': 'skeleton' }).name('表示モード (M)').onChange(updateDisplay);
gui.add(state, 'motion', Object.keys(MOTIONS)).name('歩き方').onChange(loadMotion);
gui.add(state, 'speed', 0.1, 2, 0.05).name('再生速度');
gui.add(state, 'paused').name('一時停止');
gui.add(state, 'follow').name('カメラ追従');
gui.add(state, 'skirt').name('スカート').onChange(() => buildGarments());
gui.add(state, 'cape').name('マント').onChange(() => buildGarments());
gui.add(state, 'wind', 0, 15, 0.5).name('向かい風');
gui.add(state, 'showColliders').name('肉付き(当たり判定)を表示');
gui.add(state, 'wireframe').name('布をワイヤー表示').onChange((v) => { clothMats.skirt.wireframe = clothMats.cape.wireframe = v; });
gui.add({ reset: () => loadMotion(state.motion) }, 'reset').name('リセット');
const liveFolder = gui.addFolder('操作（リアルタイム生成）');
liveFolder.add(state, 'run').name('走る（Shiftで反転）');
liveFolder.add(state, 'walkSpeed', 0.6, 1.9, 0.05).name('歩く速さ m/s');
liveFolder.add(state, 'jogSpeed', 1.8, 3.4, 0.05).name('走る速さ m/s');
const controlsPanel = { show: (v) => liveFolder.show(v) };

// ---------------------------------------------------------------- steering (live mode)
// Arrow keys steer relative to the character: up walks forward, down turns around, left/right turn 30°.
// WASD moves relative to the camera; a click on the ground sets a goal to walk to.
const keys = new Set();
let heading = null; // arrow-key facing [x, z]; null while WASD / click steering is in charge
const TURN_DEGREES = { ArrowLeft: 30, ArrowDown: 180, ArrowRight: -30 };
addEventListener('keydown', (e) => {
  if (e.target.closest?.('.lil-gui, dialog')) return;
  if (e.code === 'KeyM' && !e.metaKey && !e.ctrlKey && !e.altKey) {
    if (!e.repeat) displayMode.setValue(state.display === 'model' ? 'skeleton' : 'model');
    return;
  }
  keys.add(e.code);
  if (e.code === 'Space') { e.preventDefault(); if (!e.repeat) throwPunch(); return; }
  if (!live || !e.code.startsWith('Arrow')) return;
  e.preventDefault();
  if (!heading) { const f = fig.bodyFrame().fwd; heading = [f.x, f.z]; }
  goal = null;
  if (e.repeat || !TURN_DEGREES[e.code]) return;
  const angle = THREE.MathUtils.degToRad(TURN_DEGREES[e.code]);
  const [x, z] = heading;
  const c = Math.cos(angle), s = Math.sin(angle);
  heading = [x * c + z * s, z * c - x * s];
});
addEventListener('keyup', (e) => keys.delete(e.code));
addEventListener('blur', () => keys.clear());
let goal = null;

// Space: in live mode MotionBricks generates the punch: the app builds two poses facing the steering
// direction, the wind-up (fist pulled back) and the end of the strike (hips dropped, arm out), and
// the engine generates the motion through them, moving on to the strike just before the wind-up ends.
// To make the strike snappy: its target is a pose in motion (reaching full extension and already
// snapping back), so the fist arrives moving instead of easing into a still pose; and the motion
// MotionBricks generates into it is played faster (PUNCH_RATES), since the model keeps to the
// speeds of the motion it learned. Wind-up and hold play as generated.
const PUNCH_EARLY = [6, 4];
const STRIKE_AT = [1, 0.94, 0.86, 0.78]; // fraction of the way from wind-up to strike, per target frame
const PUNCH_RATES = [1, 1.8];
function throwPunch() {
  if (!live) { punch?.trigger(); return; }
  if (live.actionName === 'climb') return;
  const [windup, strike] = makePunchPoses(fig, heading ?? live.control.dir);
  live.action([windup, strikeInMotion(windup, strike, STRIKE_AT)], PUNCH_EARLY, 1, PUNCH_RATES);
}
const goalMarker = new THREE.Mesh(new THREE.RingGeometry(0.16, 0.22, 32), new THREE.MeshBasicMaterial({ color: 0xe0592a, side: THREE.DoubleSide }));
goalMarker.rotation.x = -Math.PI / 2;
goalMarker.visible = false;
scene.add(goalMarker);
const raycaster = new THREE.Raycaster();
const groundPlane = new THREE.Plane(new THREE.Vector3(0, 1, 0), 0);
let downAt = null;
renderer.domElement.addEventListener('pointerdown', (e) => { downAt = e.button === 0 ? [e.clientX, e.clientY] : null; });
renderer.domElement.addEventListener('pointerup', (e) => {
  if (!live || !downAt || Math.hypot(e.clientX - downAt[0], e.clientY - downAt[1]) > 5) return;
  raycaster.setFromCamera(new THREE.Vector2((e.clientX / innerWidth) * 2 - 1, -(e.clientY / innerHeight) * 2 + 1), camera);
  const hit = raycaster.ray.intersectPlane(groundPlane, new THREE.Vector3());
  if (hit) { goal = hit; heading = null; }
});
// ?demo=1: a scripted route (for screenshots / checks without input)
const DEMO = params.get('demo') === 'vault' ? [[0, Infinity, 0, 'walk']]
  : params.has('demo') ? [[0, 3, 0, 'walk'], [3, 6, 90, 'walk'], [6, 10, 90, 'jog'], [10, 13, 210, 'walk'], [13, Infinity, 210, 'stop']] : null;
let liveTime = 0;
const camFwd = new THREE.Vector3();
function steer() {
  let x = 0, z = 0;
  camera.getWorldDirection(camFwd).setY(0).normalize();
  const k = (...c) => c.some((n) => keys.has(n));
  if (k('KeyW')) { x += camFwd.x; z += camFwd.z; }
  if (k('KeyS')) { x -= camFwd.x; z -= camFwd.z; }
  if (k('KeyD')) { x -= camFwd.z; z += camFwd.x; }
  if (k('KeyA')) { x += camFwd.z; z -= camFwd.x; }
  const run = state.run !== k('ShiftLeft', 'ShiftRight');
  let dir = null, gait = 'stop';
  if (Math.hypot(x, z) > 1e-3) { dir = [x, z]; gait = run ? 'jog' : 'walk'; goal = null; heading = null; }
  else if (heading) { dir = heading; gait = k('ArrowUp') ? (run ? 'jog' : 'walk') : 'stop'; } // stop + dir turns in place
  else if (goal) {
    const p = hipsPos();
    const dx = goal.x - p.x, dz = goal.z - p.z, dist = Math.hypot(dx, dz);
    if (dist < 0.6) goal = null;
    else { dir = [dx, dz]; gait = run && dist > 2.5 ? 'jog' : 'walk'; }
  } else if (DEMO) {
    const [, , deg, g] = DEMO.find(([a, b]) => liveTime >= a && liveTime < b);
    dir = [Math.sin((deg * Math.PI) / 180), Math.cos((deg * Math.PI) / 180)];
    gait = g;
  }
  goalMarker.visible = !!goal;
  if (goal) goalMarker.position.set(goal.x, 0.005, goal.z);
  live.steer(dir, gait, gait === 'jog' ? state.jogSpeed : gait === 'walk' ? state.walkSpeed : 0);
}

await loadMotion(state.motion);

// ---------------------------------------------------------------- loop
const clock = new THREE.Clock();
const DT = 1 / 60;
let acc = 0;
const wind = new THREE.Vector3();
const prevPelvis = new THREE.Vector3();
const fwd = new THREE.Vector3();
let fpsT = 0, fpsN = 0;
let frames = 0, framesT = performance.now();
const fpsEl = document.getElementById('fps');

function tick() {
  if (state.paused || restarting) return;
  hipsPos(prevPelvis);
  if (live) {
    steer();
    const crossing = live.vaults && !live.actionName && approach(prevPelvis, live.control, goal);
    if (crossing) {
      startClimb(live, crossing);
      if (goal && goal.clone().sub(crossing.origin).dot(crossing.forward) < 1.1) goal = null;
    }
    const posed = live.advance(DT * state.speed);
    liveTime += DT * state.speed;
    punch.apply(DT * state.speed, posed);
    stepCloth();
    return;
  }
  // Recorded walks have a fixed stride length and a brisk 150 steps/min.
  const walking = MOTIONS[state.motion].file.startsWith('data/mb_walk_');
  frame += (DT / bvh.frameTime) * state.speed * (walking ? 0.84 : 1);
  if (loop.once && frame >= loop.b) {
    // take finished: start over (garments are rebuilt around the first pose)
    restarting = true;
    loadMotion(state.motion);
    return;
  }
  if (frame >= loop.b) {
    // seamless loop: carry the travelled distance into the root offset
    const a = new THREE.Vector3(), b = new THREE.Vector3();
    fig.setPose(bvh, loop.a, null); hipsPos(a);
    fig.setPose(bvh, loop.b, null); hipsPos(b);
    rootOffset.x += b.x - a.x; rootOffset.z += b.z - a.z;
    frame = loop.a + (frame - loop.b);
  }
  fig.setPose(bvh, frame, rootOffset);
  if (walking) recordedWalk.apply(fig, DT * state.speed);
  punch.apply(DT * state.speed);
  stepCloth();
}

function stepCloth() {
  updateCapsules();
  // wind blows against the walking direction (relative to the body heading)
  hipsPos(fwd).sub(prevPelvis).setY(0);
  if (fwd.lengthSq() > 1e-10) fwd.normalize();
  wind.copy(fwd).multiplyScalar(-state.wind);
  wind.y = 0;
  const t0 = performance.now();
  if (state.skirt) skirt.step(DT, skirtCaps(), wind);
  if (state.cape) cape.step(DT, capsules, wind);
  fpsT += performance.now() - t0; fpsN++;
}

const camPrev = new THREE.Vector3();
renderer.setAnimationLoop(() => {
  acc += Math.min(clock.getDelta(), 0.1);
  hipsPos(camPrev);
  let steps = 0;
  while (acc >= DT && steps < 3) { tick(); acc -= DT; steps++; }
  if (steps === 3) acc = 0;
  const p = new THREE.Vector3();
  hipsPos(p);
  if (state.follow) {
    const d = p.clone().sub(camPrev).setY(0);
    camera.position.add(d);
    controls.target.add(d);
  }
  sun.position.set(p.x + 3, 6, p.z + 4);
  sun.target.position.set(p.x, 0, p.z);
  grid.position.x = Math.round(p.x);
  grid.position.z = Math.round(p.z);
  drawColliders();
  controls.update();
  if (fig.model.visible) fig.model.fitHead();
  renderer.render(scene, camera);
  frames++;
  const now = performance.now();
  if (now - framesT >= 500) {
    fpsEl.textContent = `${((frames * 1000) / (now - framesT)).toFixed(1)} fps`;
    frames = 0; framesT = now;
  }
  if (fpsN >= 60) {
    document.getElementById('perf').textContent = `cloth: ${(fpsT / fpsN).toFixed(1)} ms/frame` + (live ? ` | ${live.stats()}` : '');
    fpsT = 0; fpsN = 0;
  }
});

addEventListener('resize', () => {
  camera.aspect = innerWidth / innerHeight;
  camera.updateProjectionMatrix();
  renderer.setSize(innerWidth, innerHeight);
});
// camera presets relative to the character's facing (used by the screenshot hook)
function setView(name) {
  const p = hipsPos();
  const { lat, fwd: f } = fig.bodyFrame();
  const [l, u, d] = { front: [0, 0.35, 3.2], side: [3.2, 0.35, 0], back: [0, 0.35, -3.2], top: [0.01, 3.5, 0.01],
    legs: [1.2, -0.3, 1.6], face: [0.2, 0.03, 0.7], hand: [0.45, 0.1, 0.35] }[name];
  const target = name === 'face' ? fig.world(SOMA.head) : name === 'hand' ? fig.world(SOMA.wristL) : new THREE.Vector3(p.x, 0.95, p.z);
  controls.target.copy(target);
  camera.position.copy(target).addScaledVector(lat, l).addScaledVector(f, d);
  camera.position.y += u;
  controls.update();
}
window.__debug = { get fig() { return fig; }, get live() { return live; }, setView, state, get skirt() { return skirt; }, get cape() { return cape; }, get loop() { return loop; }, get punch() { return punch; },
  // pose the figure in the punch end pose and pause (for checking it)
  punchTuning: { early: PUNCH_EARLY, at: STRIKE_AT, rates: PUNCH_RATES }, // arrays: change their contents to try values
  previewPunch(which = 'strike') { state.paused = true; previewPunchPose(fig, live?.control.dir ?? [0, 1], which); } };
