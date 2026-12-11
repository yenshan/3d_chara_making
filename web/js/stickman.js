// Procedural stick figure: one rigid part per bone (rods + joint spheres + sphere head).
// Same bone names / hierarchy as the retargeter expects. Y-up, meters, faces +Z, left = +X.
import * as THREE from 'three';

// joint positions in the rest pose (height ~1.67 m)
const L = (x, y, z) => [x, y, z];
const JOINTS = {
  Root: L(0, 0, 0),
  pelvis: L(0, 0.90, 0),
  spine_01: L(0, 0.98, 0),
  spine_02: L(0, 1.09, 0),
  spine_03: L(0, 1.21, 0),
  neck_01: L(0, 1.42, 0),
  head: L(0, 1.50, 0),
  clavicle_l: L(0.03, 1.38, 0.01), upperarm_l: L(0.17, 1.38, 0), lowerarm_l: L(0.24, 1.11, -0.01), hand_l: L(0.30, 0.86, 0.01),
  thigh_l: L(0.09, 0.88, 0), calf_l: L(0.095, 0.47, 0.01), foot_l: L(0.10, 0.075, -0.02), ball_l: L(0.10, 0.02, 0.12),
};
for (const k of Object.keys(JOINTS)) {
  if (k.endsWith('_l')) {
    const [x, y, z] = JOINTS[k];
    JOINTS[k.replace(/_l$/, '_r')] = [-x, y, z];
  }
}
const PARENT = {
  Root: null, pelvis: 'Root', spine_01: 'pelvis', spine_02: 'spine_01', spine_03: 'spine_02', neck_01: 'spine_03', head: 'neck_01',
  clavicle_l: 'spine_03', upperarm_l: 'clavicle_l', lowerarm_l: 'upperarm_l', hand_l: 'lowerarm_l',
  thigh_l: 'pelvis', calf_l: 'thigh_l', foot_l: 'calf_l', ball_l: 'foot_l',
};
for (const k of Object.keys(PARENT)) if (k.endsWith('_l')) PARENT[k.replace(/_l$/, '_r')] = PARENT[k].replace(/_l$/, '_r');

// end points of bones without a child joint
const TAILS = { head: L(0, 1.66, 0), hand_l: L(0.32, 0.72, 0.02), hand_r: L(-0.32, 0.72, 0.02), ball_l: L(0.10, 0.02, 0.19), ball_r: L(-0.10, 0.02, 0.19) };

// rods drawn by each part: [from joint, to joint/tail, radius]
const RODS = {
  pelvis: [['thigh_l', 'thigh_r', 0.022], ['pelvis', 'spine_01', 0.022]],
  spine_01: [['spine_01', 'spine_02', 0.022]],
  spine_02: [['spine_02', 'spine_03', 0.022]],
  spine_03: [['spine_03', 'neck_01', 0.022], ['clavicle_l', 'clavicle_r', 0.016]],
  neck_01: [['neck_01', 'head', 0.016]],
  clavicle_l: [['clavicle_l', 'upperarm_l', 0.016]],
  upperarm_l: [['upperarm_l', 'lowerarm_l', 0.018]],
  lowerarm_l: [['lowerarm_l', 'hand_l', 0.016]],
  hand_l: [['hand_l', 'tail', 0.012]],
  thigh_l: [['thigh_l', 'calf_l', 0.022]],
  calf_l: [['calf_l', 'foot_l', 0.019]],
  foot_l: [['foot_l', 'ball_l', 0.016]],
  ball_l: [['ball_l', 'tail', 0.014]],
};
for (const k of Object.keys(RODS)) {
  if (k.endsWith('_l')) RODS[k.replace(/_l$/, '_r')] = RODS[k].map(([a, b, r]) => [a.replace(/_l$/, '_r'), b.replace(/_l$/, '_r'), r]);
}

function partColor(name) {
  if (name.endsWith('_l')) return new THREE.Color().setHSL(0.58, 0.55, name.includes('arm') || name.includes('hand') || name.includes('clav') ? 0.55 : 0.42);
  if (name.endsWith('_r')) return new THREE.Color().setHSL(0.02, 0.6, name.includes('arm') || name.includes('hand') || name.includes('clav') ? 0.58 : 0.45);
  if (name === 'head' || name === 'neck_01') return new THREE.Color(0xe8d7b0);
  return new THREE.Color(0x9a9a9a);
}

export function buildStickFigure() {
  const head = {}, tail = {}, bones = {};
  for (const [n, p] of Object.entries(JOINTS)) head[n] = new THREE.Vector3(...p);
  for (const n of Object.keys(JOINTS)) {
    const t = TAILS[n];
    if (t) tail[n] = new THREE.Vector3(...t);
  }
  const root = new THREE.Group();
  root.name = 'StickFigure';
  for (const n of Object.keys(PARENT)) {
    const bone = new THREE.Bone();
    bone.name = n;
    bones[n] = bone;
  }
  for (const [n, p] of Object.entries(PARENT)) {
    const bone = bones[n];
    if (p) {
      bone.position.subVectors(head[n], head[p]);
      bones[p].add(bone);
    } else {
      bone.position.copy(head[n]);
      root.add(bone);
    }
  }

  const rodGeo = new THREE.CylinderGeometry(1, 1, 1, 14);
  const ballGeo = new THREE.SphereGeometry(1, 18, 12);
  const parts = {};
  const UP = new THREE.Vector3(0, 1, 0);
  for (const [n, rods] of Object.entries(RODS)) {
    const mat = new THREE.MeshStandardMaterial({ color: partColor(n), roughness: 0.5, metalness: 0.1 });
    const part = new THREE.Group();
    part.name = 'part:' + n;
    const origin = head[n];
    for (const [a, b, r] of rods) {
      const pa = head[a];
      const pb = b === 'tail' ? tail[n] : head[b];
      const dir = new THREE.Vector3().subVectors(pb, pa);
      const rod = new THREE.Mesh(rodGeo, mat);
      rod.scale.set(r, dir.length(), r);
      rod.quaternion.setFromUnitVectors(UP, dir.clone().normalize());
      rod.position.copy(pa).add(pb).multiplyScalar(0.5).sub(origin); // bone-local (rest rotation is identity)
      part.add(rod);
    }
    // joint ball at the bone's own head
    const ball = new THREE.Mesh(ballGeo, mat);
    ball.scale.setScalar(rods[0][2] * 1.45);
    part.add(ball);
    part.traverse((o) => { if (o.isMesh) o.castShadow = true; });
    bones[n].add(part);
    parts[n] = part;
  }
  // head sphere
  const headMat = new THREE.MeshStandardMaterial({ color: partColor('head'), roughness: 0.45 });
  const skull = new THREE.Mesh(ballGeo, headMat);
  skull.scale.set(0.085, 0.105, 0.095);
  skull.position.set(0, 0.075, 0.01);
  skull.castShadow = true;
  // a small "nose" so the facing direction is visible
  const nose = new THREE.Mesh(new THREE.ConeGeometry(0.018, 0.04, 10), headMat);
  nose.rotation.x = Math.PI / 2;
  nose.position.set(0, 0.065, 0.11);
  const headPart = new THREE.Group();
  headPart.name = 'part:head';
  headPart.add(skull, nose);
  bones.head.add(headPart);
  parts.head = headPart;

  root.updateMatrixWorld(true);
  // `mesh` is the scene object the app adds and updates (kept for API compatibility)
  return { mesh: root, bones, head, tail, parts };
}
