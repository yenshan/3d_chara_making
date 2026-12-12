import * as THREE from 'three';
import { aim, rotateWorld, twoBone } from './poseIK.js';

const center = new THREE.Vector3(0, 0, 3);
const half = 0.48, height = 0.9;
export function makeBox() {
  const mesh = new THREE.Mesh(new THREE.BoxGeometry(2 * half, height, 2 * half),
    new THREE.MeshStandardMaterial({ color: 0xb56a38, roughness: 0.82 }));
  mesh.position.copy(center).setY(height / 2);
  mesh.castShadow = mesh.receiveShadow = true;
  mesh.add(new THREE.LineSegments(new THREE.EdgesGeometry(mesh.geometry),
    new THREE.LineBasicMaterial({ color: 0x653c26 })));
  return mesh;
}

// Intersect the requested path with the near face. Keep both feet inside the top.
export function approach(pos, { dir, gait, speed }) {
  if (gait === 'stop' || speed <= 0) return null;
  const delta = center.clone().sub(pos).setY(0);
  const travel = new THREE.Vector3(dir[0], 0, dir[1]);
  const axis = Math.abs(delta.x) > Math.abs(delta.z) ? 'x' : 'z';
  const forward = new THREE.Vector3();
  forward[axis] = Math.sign(delta[axis]);
  const toward = travel.dot(forward);
  if (toward < 0.45) return null;
  const distance = (delta.dot(forward) - half) / toward;
  if (distance < -0.15 || distance > 0.65 + 0.29 * speed) return null;
  const side = new THREE.Vector3(forward.z, 0, -forward.x);
  const offset = travel.dot(side) * distance - delta.dot(side);
  if (Math.abs(offset) > half + 0.1) return null;
  return { forward, side, origin: center.clone().addScaledVector(side, THREE.MathUtils.clamp(offset, -0.22, 0.22)) };
}

function snapshot(fig) {
  const frame = new Float32Array(3 + 4 * fig.list.length);
  fig.list[0].position.toArray(frame);
  fig.list.forEach((bone, i) => bone.quaternion.toArray(frame, 3 + 4 * i));
  return frame;
}

export function startClimb(live, path) {
  live.action(climbTargets(live.fig, path), [1, 2, 2, 0], 0, [1, 1.15, 1.25, 1.15], 'climb');
}

function climbTargets(fig, { forward, side, origin }) {
  const saved = snapshot(fig), B = fig.bones, hips = fig.list[0];
  const up = new THREE.Vector3(0, 1, 0);
  const at = (z, y, x = 0) => origin.clone().addScaledVector(forward, z).addScaledVector(side, x).setY(y);
  function pose(z, y, lean, left, right, swing) {
    fig.setFrames(saved, saved, 0);
    rotateWorld(hips, new THREE.Quaternion().setFromUnitVectors(fig.bodyFrame().fwd, forward));
    hips.position.copy(at(z, y));
    hips.updateMatrixWorld(true);
    for (const n of ['Spine1', 'Spine2', 'Chest']) {
      rotateWorld(B[n], new THREE.Quaternion().setFromAxisAngle(side, lean / 3));
    }
    rotateWorld(B.Neck1, new THREE.Quaternion().setFromAxisAngle(side, -lean * 0.65));
    for (const [name, sign, foot] of [['Left', 1, left], ['Right', -1, right]]) {
      const ankle = at(foot[0], foot[1] + 0.105, sign * 0.14);
      const pole = forward.clone().addScaledVector(side, sign * 0.23);
      twoBone(B[name+'Leg'], B[name+'Shin'], B[name+'Foot'], ankle, pole, forward);
      aim(B[name+'Foot'], B[name+'ToeBase'], forward.clone().setY(-0.4));
      aim(B[name+'ToeBase'], B[name+'ToeEnd'], forward);
      const arm = side.clone().multiplyScalar(sign * 0.55).setY(-1);
      aim(B[name+'Arm'], B[name+'ForeArm'], arm.addScaledVector(forward, sign * swing));
      aim(B[name+'ForeArm'], B[name+'Hand'], arm.addScaledVector(forward, 0.85));
    }
    return snapshot(fig);
  }
  // Distances along the crossing, measured from the centre of the box.
  const step = [-0.24, height], edge = [0.23, height];
  try {
    return [
      pose(-0.72, 1.02, 0.52, step, [-0.83, 0], -0.65),
      pose(-0.06, height + 0.76, 0.42, step, [0.08, height + 0.12], 0.55),
      pose(0.46, height + 0.74, 0.20, edge, [0.85, height + 0.06], 0.65),
      pose(1.03, 0.89, 0.36, [0.79, 0], [1.22, 0], 0.35),
    ];
  } finally {
    fig.setFrames(saved, saved, 0);
  }
}

// The model sees poses, not the solid box. Lift a foot as its heel or toes
// approach the rim, preserving the generated foot orientation and root path.
export function clearBox(fig) {
  const B = fig.bones;
  const { fwd, lat } = fig.bodyFrame();
  for (const name of ['Left', 'Right']) {
    const ankle = fig.world(name + 'Foot');
    let lift = 0;
    for (const [point, radius] of [[ankle, 0.09], [fig.world(name+'ToeBase'), 0.04], [fig.world(name+'ToeEnd'), 0.025]]) {
      const gap = Math.max(Math.abs(point.x - center.x), Math.abs(point.z - center.z)) - half;
      const weight = 1 - THREE.MathUtils.smoothstep(gap, 0.015, 0.20);
      lift = Math.max(lift, (height + radius - point.y) * weight);
    }
    if (lift < 0.001) continue;
    const foot = B[name+'Foot'], shin = B[name+'Shin'], thigh = B[name+'Leg'];
    const rotation = foot.getWorldQuaternion(new THREE.Quaternion());
    const goal = ankle.clone().setY(ankle.y + lift);
    const pole = fwd.clone().addScaledVector(lat, name === 'Left' ? 0.22 : -0.22);
    twoBone(thigh, shin, foot, goal, pole);
    foot.quaternion.copy(shin.getWorldQuaternion(new THREE.Quaternion()).invert().multiply(rotation));
    foot.updateMatrixWorld(true);
  }
}
