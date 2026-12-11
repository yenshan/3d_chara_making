import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import GUI from 'three/addons/libs/lil-gui.module.min.js';
import { parseBVH, findLoop } from './bvh.js';
import { Retargeter } from './character.js';
import { buildStickFigure } from './stickman.js';
import { makeSkirt, makeCape } from './cloth.js';

// mode 'loop': find a seamless loop inside the take; 'once': play the whole take, then restart
const MOTIONS = {
  'MotionBricks: 直進歩行': { file: 'data/mb_walk_straight.bvh', mode: 'loop' },
  'MotionBricks: 曲がる道': { file: 'data/mb_walk_path.bvh', mode: 'once' },
  'MotionBricks: 歩く→走る→歩く': { file: 'data/mb_jog_straight.bvh', mode: 'once' },
  'モーキャプ: ふつう (normal)': { file: 'data/dataset-1_walk_normal_001.bvh', mode: 'loop' },
  'モーキャプ: 女性的 (feminine)': { file: 'data/dataset-1_walk_feminine_001.bvh', mode: 'loop' },
  'モーキャプ: 元気 (active)': { file: 'data/dataset-1_walk_active_001.bvh', mode: 'loop' },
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

// ---------------------------------------------------------------- state
const state = {
  // ?motion=<substring of a motion name> selects the start-up motion
  motion: Object.keys(MOTIONS).find((k) => k.includes(new URLSearchParams(location.search).get('motion') ?? '\u0000')) ?? Object.keys(MOTIONS)[0],
  speed: 1.0,
  paused: false,
  follow: true,
  skirt: true,
  cape: true,
  wind: 0.0,
  showColliders: true,
  wireframe: false,
};
const loader = new THREE.FileLoader();
const char = buildStickFigure();
scene.add(char.mesh);

let bvh, loop, retarget, frame, rootOffset, skirt, cape, skirtMesh, capeMesh;
let restarting = false;
const clothMats = {
  skirt: new THREE.MeshStandardMaterial({ color: 0x8a6a45, roughness: 0.9, side: THREE.DoubleSide }),
  cape: new THREE.MeshStandardMaterial({ color: 0x5e6b33, roughness: 0.85, side: THREE.DoubleSide }),
};

// ---------------------------------------------------------------- colliders
const B = char.bones;
const CAPS = [
  // [bone A, bone B (or 'tail'), r0, r1]
  ['thigh_l', 'thigh_r', 0.085, 0.085],           // hips
  ['spine_01', 'spine_03', 0.115, 0.12],          // belly / back
  ['spine_03', 'neck_01', 0.12, 0.07],            // chest / upper back
  ['thigh_l', 'calf_l', 0.085, 0.052],
  ['thigh_r', 'calf_r', 0.085, 0.052],
  ['calf_l', 'foot_l', 0.052, 0.04],
  ['calf_r', 'foot_r', 0.052, 0.04],
  ['upperarm_l', 'lowerarm_l', 0.048, 0.04],
  ['upperarm_r', 'lowerarm_r', 0.048, 0.04],
  ['lowerarm_l', 'hand_l', 0.038, 0.03],
  ['lowerarm_r', 'hand_r', 0.038, 0.03],
];
const capsules = CAPS.map(([a, b, r0, r1]) => ({ a, b, r0, r1, torso: a.startsWith('spine'), a0: new THREE.Vector3(), b0: new THREE.Vector3(), a1: new THREE.Vector3(), b1: new THREE.Vector3() }));
const skirtCaps = () => capsules.filter((c) => !c.torso);
function updateCapsules(first = false) {
  for (const c of capsules) {
    if (!first) { c.a0.copy(c.a1); c.b0.copy(c.b1); }
    B[c.a].getWorldPosition(c.a1);
    B[c.b].getWorldPosition(c.b1);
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
function resetPose() {
  // rest pose so the garments are built around an un-posed body
  for (const b of Object.values(B)) b.quaternion.identity();
  B.pelvis.position.copy(char.head.pelvis).sub(char.head.Root);
  char.mesh.updateMatrixWorld(true);
}

async function loadMotion(name) {
  const m = MOTIONS[name];
  const text = await loader.loadAsync(m.file);
  bvh = parseBVH(text);
  loop = m.mode === 'once' ? { a: 0, b: bvh.frameCount - 1, once: true } : findLoop(bvh);
  retarget = new Retargeter(char, bvh);
  frame = loop.a;
  rootOffset = new THREE.Vector3();
  // start the walk at the origin
  const startHip = new THREE.Vector3();
  retarget.apply(frame, rootOffset);
  startHip.copy(B.pelvis.position);
  rootOffset.set(-startHip.x, 0, -startHip.z);
  const secs = ((loop.b - loop.a) * bvh.frameTime).toFixed(2);
  info.textContent = loop.once ? `通し再生: ${secs} s（終わると最初から）` : `ループ: frames ${loop.a}–${loop.b} (${secs} s)`;
  restarting = false;
  buildGarments();
}

function buildGarments() {
  for (const m of [skirtMesh, capeMesh]) if (m) { scene.remove(m); m.geometry.dispose(); }
  resetPose();
  skirt = makeSkirt(char);
  cape = makeCape(char);
  skirtMesh = new THREE.Mesh(skirt.geometry, clothMats.skirt);
  capeMesh = new THREE.Mesh(cape.geometry, clothMats.cape);
  for (const m of [skirtMesh, capeMesh]) { m.castShadow = m.receiveShadow = true; m.frustumCulled = false; scene.add(m); }
  // settle in rest pose
  updateCapsules(true);
  for (let i = 0; i < 90; i++) { skirt.step(1 / 60, skirtCaps(), null); cape.step(1 / 60, capsules, null); updateCapsules(); }
  // blend from rest pose into the first walking frame over a few steps
  const restQ = Object.fromEntries(Object.entries(B).map(([n, b]) => [n, b.quaternion.clone()]));
  const restP = B.pelvis.position.clone();
  retarget.apply(frame, rootOffset);
  const goalQ = Object.fromEntries(Object.entries(B).map(([n, b]) => [n, b.quaternion.clone()]));
  const goalP = B.pelvis.position.clone();
  const restWorld = restP.clone();
  // garments were built at the origin around the rest pelvis: move them to the start position
  const shift = new THREE.Vector3(goalP.x - restWorld.x, 0, goalP.z - restWorld.z);
  skirt.translate(shift); cape.translate(shift);
  restP.add(shift);
  for (let i = 1; i <= 40; i++) {
    const t = i / 40;
    for (const [n, b] of Object.entries(B)) b.quaternion.slerpQuaternions(restQ[n], goalQ[n], t);
    B.pelvis.position.lerpVectors(restP, goalP, t);
    char.mesh.updateMatrixWorld(true);
    // pins are relative to bones; their first step after translate needs current positions
    updateCapsules(i === 1);
    skirt.step(1 / 60, skirtCaps(), null);
    cape.step(1 / 60, capsules, null);
  }
  skirtMesh.visible = state.skirt;
  capeMesh.visible = state.cape;
  camera.position.add(new THREE.Vector3(goalP.x - controls.target.x, 0, goalP.z - controls.target.z));
  controls.target.set(goalP.x, 0.95, goalP.z);
}

// ---------------------------------------------------------------- UI
const info = document.getElementById('info');
const gui = new GUI({ title: '設定' });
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

await loadMotion(state.motion);

// ---------------------------------------------------------------- loop
const clock = new THREE.Clock();
const DT = 1 / 60;
let acc = 0;
const wind = new THREE.Vector3();
const prevPelvis = new THREE.Vector3();
const fwd = new THREE.Vector3();
let fpsT = 0, fpsN = 0;

function tick() {
  if (state.paused || restarting) return;
  B.pelvis.getWorldPosition(prevPelvis);
  frame += (DT / bvh.frameTime) * state.speed;
  if (loop.once && frame >= loop.b) {
    // take finished: start over (garments are rebuilt around the first pose)
    restarting = true;
    loadMotion(state.motion);
    return;
  }
  if (frame >= loop.b) {
    // seamless loop: carry the travelled distance into the root offset
    const a = new THREE.Vector3(), b = new THREE.Vector3();
    retarget.apply(loop.a, new THREE.Vector3()); a.copy(B.pelvis.position);
    retarget.apply(loop.b, new THREE.Vector3()); b.copy(B.pelvis.position);
    rootOffset.x += b.x - a.x; rootOffset.z += b.z - a.z;
    frame = loop.a + (frame - loop.b);
  }
  retarget.apply(frame, rootOffset);
  char.mesh.updateMatrixWorld(true);
  updateCapsules();
  // wind blows against the walking direction (relative to the body heading)
  B.pelvis.getWorldPosition(fwd).sub(prevPelvis).setY(0);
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
  B.pelvis.getWorldPosition(camPrev);
  let steps = 0;
  while (acc >= DT && steps < 3) { tick(); acc -= DT; steps++; }
  if (steps === 3) acc = 0;
  const p = new THREE.Vector3();
  B.pelvis.getWorldPosition(p);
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
  renderer.render(scene, camera);
  if (fpsN >= 60) {
    document.getElementById('perf').textContent = `cloth: ${(fpsT / fpsN).toFixed(1)} ms/frame`;
    fpsT = 0; fpsN = 0;
  }
});

addEventListener('resize', () => {
  camera.aspect = innerWidth / innerHeight;
  camera.updateProjectionMatrix();
  renderer.setSize(innerWidth, innerHeight);
});
function setView(name) {
  const p = B.pelvis.getWorldPosition(new THREE.Vector3());
  const off = { front: [0, 0.35, 3.2], side: [3.2, 0.35, 0], back: [0, 0.35, -3.2], top: [0.01, 3.5, 0.01], legs: [1.2, -0.3, 1.6] }[name];
  controls.target.set(p.x, 0.95, p.z);
  camera.position.set(p.x + off[0], 0.95 + off[1], p.z + off[2]);
  controls.update();
}
window.__debug = { char, setView, state, get skirt() { return skirt; }, get cape() { return cape; }, get loop() { return loop; } };
