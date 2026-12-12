import * as THREE from 'three';

// A straight run through all three, with room to resume walking between boxes.
export const boxes = [0.30, 0.75, 0.90].map((height, i) => ({
  center: new THREE.Vector3(0, 0, 4 + i * 7), half: height < 0.5 ? 0.26 : 0.48, height,
}));

export function makeBox() {
  const group = new THREE.Group();
  for (const {center, half, height} of boxes) {
    const mesh = new THREE.Mesh(new THREE.BoxGeometry(2 * half, height, 2 * half),
      new THREE.MeshStandardMaterial({color: 0xb56a38, roughness: 0.82}));
    mesh.position.copy(center).setY(height / 2);
    mesh.castShadow = mesh.receiveShadow = true;
    mesh.add(new THREE.LineSegments(new THREE.EdgesGeometry(mesh.geometry),
      new THREE.LineBasicMaterial({color: 0x653c26})));
    group.add(mesh);
  }
  return group;
}

// Sweep the approach along the requested velocity. The entry in the source
// clips is already about two metres before the pivot, so allow a run-up.
export function approach(pos, {dir, gait, speed}, goal = null) {
  if (gait === 'stop' || speed <= 0) return null;
  const travel = new THREE.Vector3(dir[0], 0, dir[1]);
  let nearest = null;
  for (const box of boxes) {
    const {center, half} = box;
    const delta = center.clone().sub(pos).setY(0);
    const axis = Math.abs(delta.x) > Math.abs(delta.z) ? 'x' : 'z';
    const forward = new THREE.Vector3();
    forward[axis] = Math.sign(delta[axis]);
    const toward = travel.dot(forward);
    if (toward < 0.55) continue;
    const distance = (delta.dot(forward) - half) / toward;
    if (distance < 0 || distance > 2.0 + 0.52 * speed || (nearest && distance >= nearest.distance)) continue;
    if (goal && goal.clone().sub(center).dot(forward) < -half) continue;
    const side = new THREE.Vector3(forward.z, 0, -forward.x);
    const offset = travel.dot(side) * distance - delta.dot(side);
    if (Math.abs(offset) > half + 0.06) continue;
    const origin = center.clone().addScaledVector(side, THREE.MathUtils.clamp(offset, -0.1, 0.1));
    nearest = {box, forward, origin, distance};
  }
  return nearest;
}

export function startClimb(live, path) {
  const {origin, forward, box} = path;
  live.vault([origin.x, origin.z], [forward.x, forward.z], box.height, box.half);
}
