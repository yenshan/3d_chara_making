import * as THREE from 'three';
const _p = new THREE.Vector3(), _c = new THREE.Vector3(), _d = new THREE.Vector3();
const _qw = new THREE.Quaternion(), _qp = new THREE.Quaternion(), _q = new THREE.Quaternion();
const _m = new THREE.Matrix4(), _m2 = new THREE.Matrix4();

/** Apply a world-space rotation to a bone (its parent stays). */
function rotateWorld(bone, delta) {
  bone.getWorldQuaternion(_qw);
  bone.parent.getWorldQuaternion(_qp);
  bone.quaternion.copy(_qp.invert().multiply(_q.copy(delta).multiply(_qw)));
  bone.updateMatrixWorld(true);
}

const dirTo = (a, b, out = new THREE.Vector3()) => b.getWorldPosition(out).sub(a.getWorldPosition(_p)).normalize();

/** Turn `bone` so the direction to `child` becomes `target` (shortest rotation). */
function aim(bone, child, target) {
  dirTo(bone, child, _d);
  rotateWorld(bone, new THREE.Quaternion().setFromUnitVectors(_d, target.clone().normalize()));
}

/** Frame of two directions: x = a, y = b made perpendicular to a, z = x × y. */
function frameOf(a, b, out) {
  const x = a.clone().normalize();
  const y = b.clone().addScaledVector(x, -b.dot(x)).normalize();
  return out.makeBasis(x, y, new THREE.Vector3().crossVectors(x, y));
}

/**
 * Turn `bone` so the direction to `child` becomes `target` and its bend side `pole` turns to
 * `targetPole` (keeps a knee or elbow hinge pointing the right way, unlike a plain aim).
 */
function aimWithPole(bone, child, target, pole, targetPole) {
  dirTo(bone, child, _d);
  frameOf(_d, pole, _m);
  frameOf(target, targetPole, _m2);
  rotateWorld(bone, new THREE.Quaternion().setFromRotationMatrix(_m2.multiply(_m.invert())));
}

/** Two-bone IK: put `tip` (child of `mid`, child of `top`) at `goal`, the joint bending toward `pole`. */
function twoBone(top, mid, tip, goal, pole, currentPole) {
  const H = top.getWorldPosition(new THREE.Vector3());
  const a = H.distanceTo(mid.getWorldPosition(_c));
  const b = _c.distanceTo(tip.getWorldPosition(_p));
  const toGoal = goal.clone().sub(H);
  const d = Math.min(toGoal.length(), (a + b) * 0.999);
  const u = toGoal.normalize();
  const cosA = Math.min(1, Math.max(-1, (a * a + d * d - b * b) / (2 * a * d)));
  const v = pole.clone().addScaledVector(u, -pole.dot(u)).normalize();
  const knee = H.clone().addScaledVector(u, a * cosA).addScaledVector(v, a * Math.sqrt(1 - cosA * cosA));
  if (currentPole) aimWithPole(top, mid, knee.clone().sub(H), currentPole, pole);
  else aim(top, mid, knee.clone().sub(H));
  aim(mid, tip, goal.clone().sub(knee));
}

export { rotateWorld, aim, aimWithPole, twoBone, dirTo };
