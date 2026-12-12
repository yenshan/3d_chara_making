// The poses of a right straight punch, built on the figure in world space and read out as frames
// (root position, then a local quaternion per joint in fig.list order). MotionBricks gets them as
// target poses in turn and generates the motion through them (see live.js / the engine's action).
//
// 1. wind-up: fighting stance (orthodox: left foot forward), hips a little down and back, shoulders
//    turned away so the right one is back, right fist pulled back by the cheek, left fist up in front.
// 2. strike: front foot steps in, hips dropped and turned into the punch, shoulders turned further
//    so the right one leads, right arm straight out at shoulder height, left fist guarding the chin.
// Feet and hips are placed from the same spot (where the figure stood), so the two poses line up.
import * as THREE from 'three';

const deg = THREE.MathUtils.degToRad;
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
  aimWithPole(top, mid, knee.clone().sub(H), currentPole, pole);
  aim(mid, tip, goal.clone().sub(knee));
}

/**
 * Pose specs. Distances in metres along the facing (fwd) / to the left (side) from where the
 * figure stood; angles in degrees, positive turns the right side forward.
 */
const WINDUP = {
  hips: { fwd: -0.04, drop: 0.08, turn: -22 },
  chest: { turn: -8, lean: 3 },                 // per spine joint (three of them)
  footL: { fwd: 0.26, side: 0.13 }, footR: { fwd: -0.30, side: -0.14, heel: 0.0 },
  rightArm: 'chamber', leftArm: 'lead',
};
const STRIKE = {
  hips: { fwd: 0.16, drop: 0.12, turn: 18 },
  chest: { turn: 10, lean: 5 },
  footL: { fwd: 0.46, side: 0.13 }, footR: { fwd: -0.20, side: -0.13, heel: 0.05 },
  rightArm: 'extend', leftArm: 'guard',
};

/**
 * Build the wind-up and strike poses from the figure's current pose, facing `fwdIn` (a ground
 * direction [x, z]); the figure is left as it was. Returns [windup, strike].
 */
export function makePunchPoses(fig, fwdIn) {
  return [WINDUP, STRIKE].map((spec) => buildPose(fig, fwdIn, spec, false));
}

/**
 * The strike as a pose in motion: four frames 1/30 s apart along the way from the wind-up to the
 * strike (`at`: how far along, 0..1, per frame). MotionBricks arrives at the first frame with the
 * velocity these imply, so a first frame short of full extension makes the fist still fast there.
 */
export function strikeInMotion(windup, strike, at) {
  const a = new THREE.Quaternion(), b = new THREE.Quaternion();
  return at.map((s) => {
    const f = new Float32Array(strike.length);
    for (let i = 0; i < 3; i++) f[i] = windup[i] + (strike[i] - windup[i]) * s;
    for (let o = 3; o < f.length; o += 4) {
      a.fromArray(windup, o); b.fromArray(strike, o);
      a.slerp(b, s).toArray(f, o);
    }
    return f;
  });
}

/** Pose the figure in one of the poses and leave it there (for checking): 'windup' | 'strike'. */
export function previewPunchPose(fig, fwdIn, which) {
  buildPose(fig, fwdIn, which === 'windup' ? WINDUP : STRIKE, true);
}

function buildPose(fig, fwdIn, spec, keep) {
  const B = fig.bones;
  const saved = fig.list.map((b) => [b.position.clone(), b.quaternion.clone()]);

  const up = new THREE.Vector3(0, 1, 0);
  const fwd = new THREE.Vector3(fwdIn[0], 0, fwdIn[1]).normalize();
  const left = new THREE.Vector3(fwd.z, 0, -fwd.x); // left of a ground direction (x, z) is (z, -x)
  const right = left.clone().negate();
  const hips = fig.list[0];
  const spot = hips.position.clone().setY(0);
  const at = (o) => spot.clone().addScaledVector(fwd, o.fwd).addScaledVector(left, o.side ?? 0);

  // ---- hips: square the pelvis to the target, turn it, lower it
  const { fwd: bodyFwd } = fig.bodyFrame();
  rotateWorld(hips, new THREE.Quaternion().setFromUnitVectors(bodyFwd, fwd));
  rotateWorld(hips, new THREE.Quaternion().setFromAxisAngle(up, deg(spec.hips.turn)));
  const footY = Math.min(B.LeftFoot.getWorldPosition(_p).y, B.RightFoot.getWorldPosition(_c).y);
  const legLen = B.LeftLeg.getWorldPosition(_p).distanceTo(B.LeftShin.getWorldPosition(_c))
    + _c.distanceTo(B.LeftFoot.getWorldPosition(_d));
  const hipOverJoint = hips.getWorldPosition(_p).y - B.LeftLeg.getWorldPosition(_c).y;
  const h = at(spec.hips);
  // hip joints `drop` below a standing height (legs nearly straight: 0.98 of their length)
  hips.position.set(h.x, footY + legLen * 0.98 - spec.hips.drop + hipOverJoint, h.z);
  hips.updateMatrixWorld(true);

  // ---- legs: knees over the toes; the back foot turned out
  const ankleL = at(spec.footL).setY(footY);
  const ankleR = at(spec.footR).setY(footY + spec.footR.heel);
  const pelvisFwd = fig.bodyFrame().fwd; // knees point this way in the start pose
  twoBone(B.LeftLeg, B.LeftShin, B.LeftFoot, ankleL, fwd.clone().addScaledVector(right, 0.15).normalize(), pelvisFwd);
  twoBone(B.RightLeg, B.RightShin, B.RightFoot, ankleR, fwd.clone().addScaledVector(right, 0.35).normalize(), pelvisFwd);
  aim(B.LeftFoot, B.LeftToeBase, fwd.clone().addScaledVector(right, 0.15).addScaledVector(up, -0.35));
  const heelUp = spec.footR.heel > 0.02;
  aim(B.RightFoot, B.RightToeBase, fwd.clone().addScaledVector(right, 0.6).addScaledVector(up, heelUp ? -0.9 : -0.35));
  aim(B.RightToeBase, B.RightToeEnd, fwd.clone().addScaledVector(right, 0.6).setY(0));

  // ---- torso: lean in, turn the shoulders
  const lean = new THREE.Quaternion().setFromAxisAngle(left, deg(spec.chest.lean));
  const turn = new THREE.Quaternion().setFromAxisAngle(up, deg(spec.chest.turn));
  for (const n of ['Spine1', 'Spine2', 'Chest']) { rotateWorld(B[n], lean); rotateWorld(B[n], turn); }

  // ---- right arm
  if (spec.rightArm === 'extend') {
    // collarbone forward with the punch; arm straight out at shoulder height, toward the centre line
    aim(B.RightShoulder, B.RightArm, dirTo(B.RightShoulder, B.RightArm).addScaledVector(fwd, 0.5));
    const punch = fwd.clone().addScaledVector(left, 0.12).addScaledVector(up, -0.03).normalize();
    aim(B.RightArm, B.RightForeArm, punch);
    aim(B.RightForeArm, B.RightHand, punch);
    aim(B.RightHand, B.RightHandMiddle1, punch);
  } else {
    // chambered: collarbone back, elbow down and back by the ribs, fist by the right cheek
    aim(B.RightShoulder, B.RightArm, dirTo(B.RightShoulder, B.RightArm).addScaledVector(fwd, -0.25));
    aimWithPole(B.RightArm, B.RightForeArm,
      up.clone().multiplyScalar(-0.8).addScaledVector(fwd, -0.3).addScaledVector(right, 0.25), fwd, left);
    aim(B.RightForeArm, B.RightHand, up.clone().multiplyScalar(0.85).addScaledVector(fwd, 0.35).addScaledVector(left, 0.2));
    aim(B.RightHand, B.RightHandMiddle1, up.clone().multiplyScalar(0.6).addScaledVector(fwd, 0.6));
  }

  // ---- left arm
  if (spec.leftArm === 'lead') {
    // lead hand up in front of the face, elbow down
    aimWithPole(B.LeftArm, B.LeftForeArm,
      up.clone().multiplyScalar(-0.55).addScaledVector(fwd, 0.6).addScaledVector(left, 0.1), fwd, right);
    aim(B.LeftForeArm, B.LeftHand, up.clone().multiplyScalar(0.55).addScaledVector(fwd, 0.7).addScaledVector(right, 0.2));
  } else {
    // guard: elbow down in front of the ribs, fist by the chin
    aimWithPole(B.LeftArm, B.LeftForeArm,
      up.clone().multiplyScalar(-0.75).addScaledVector(fwd, 0.45).addScaledVector(left, 0.1), fwd, right);
    aim(B.LeftForeArm, B.LeftHand, up.clone().multiplyScalar(0.8).addScaledVector(fwd, 0.4).addScaledVector(right, 0.45));
  }

  // ---- head: face the target, chin slightly down
  rotateWorld(B.Neck1, new THREE.Quaternion().setFromUnitVectors(headForward(fig), fwd.clone().addScaledVector(up, -0.12).normalize()));

  // read out, then put the figure back
  const J = fig.list.length;
  const out = new Float32Array(3 + 4 * J);
  out[0] = hips.position.x; out[1] = hips.position.y; out[2] = hips.position.z;
  fig.list.forEach((b, i) => { const q = b.quaternion; out.set([q.x, q.y, q.z, q.w], 3 + 4 * i); });
  if (!keep) {
    fig.list.forEach((b, i) => { b.position.copy(saved[i][0]); b.quaternion.copy(saved[i][1]); });
    fig.mesh.updateMatrixWorld(true);
  }
  return out;
}

/** Facing of the head: from the head joint toward the midpoint of the eyes, on the ground. */
function headForward(fig) {
  const h = fig.world('Head');
  const e = fig.world('LeftEye').add(fig.world('RightEye')).multiplyScalar(0.5);
  return e.sub(h).setY(0).normalize();
}
