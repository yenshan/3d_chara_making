// Stick figure built from the SOMA skeleton of a MotionBricks BVH (77 joints incl. fingers,
// two neck joints, jaw, eyes and toe ends). Every joint is its own rigid part: rods to its
// children + a joint ball (+ the head sphere, eyes and nose on Head). The figure plays the
// BVH's local joint rotations directly, so the motion is reproduced exactly (no retargeting).
import * as THREE from 'three';

const UP = new THREE.Vector3(0, 1, 0);

// SOMA joints the app uses for garments and colliders
export const SOMA = {
  hips: 'Hips', waist: 'Spine1', spine: 'Spine2', chest: 'Chest', neck: 'Neck1', head: 'Head',
  thighL: 'LeftLeg', thighR: 'RightLeg', kneeL: 'LeftShin', kneeR: 'RightShin', ankleL: 'LeftFoot', ankleR: 'RightFoot',
  shoulderL: 'LeftArm', shoulderR: 'RightArm', elbowL: 'LeftForeArm', elbowR: 'RightForeArm', wristL: 'LeftHand', wristR: 'RightHand',
};

function isFinger(n) { return /Hand(Thumb|Index|Middle|Ring|Pinky)/.test(n); }
function isEnd(n) { return /End$/.test(n); }

function rodRadius(n) {
  if (isFinger(n)) return 0.0055;
  if (/Eye|Jaw/.test(n)) return 0.006;
  if (/ToeBase/.test(n)) return 0.011;
  if (/Foot/.test(n)) return 0.015;
  if (/Hand$/.test(n)) return 0.011;
  if (/Shoulder/.test(n)) return 0.016;
  if (/ForeArm/.test(n)) return 0.016;
  if (/Arm$/.test(n)) return 0.018;
  if (/Shin/.test(n)) return 0.019;
  if (/Leg$/.test(n)) return 0.022;
  if (/Neck/.test(n)) return 0.016;
  return 0.022; // Hips, spine, chest, head
}

function partColor(n) {
  const light = /Arm|Hand|Shoulder/.test(n) ? 0.56 : 0.44;
  if (n.startsWith('Left')) return new THREE.Color().setHSL(0.58, 0.55, isFinger(n) ? 0.68 : light);
  if (n.startsWith('Right')) return new THREE.Color().setHSL(0.02, 0.6, isFinger(n) ? 0.7 : light);
  if (/Head|Neck|Jaw/.test(n)) return new THREE.Color(0xe8d7b0);
  return new THREE.Color(0x9a9a9a);
}

/** Build the figure from a parsed BVH (see bvh.js). */
export function buildStickFigure(bvh) {
  const root = new THREE.Group();
  root.name = 'SomaStickFigure';
  const bones = {};
  const list = [];
  const s = bvh.scale;
  for (const j of bvh.joints) {
    const b = new THREE.Bone();
    b.name = j.name;
    b.position.copy(j.offset).multiplyScalar(s);
    (j.parent ? bones[j.parent.name] : root).add(b);
    bones[j.name] = b;
    list.push(b);
  }

  const rodGeo = new THREE.CylinderGeometry(1, 1, 1, 12);
  const ballGeo = new THREE.SphereGeometry(1, 16, 10);
  const parts = {};
  for (const j of bvh.joints) {
    if (isEnd(j.name) && j.children.length === 0) continue; // end markers carry no part
    const mat = new THREE.MeshStandardMaterial({ color: partColor(j.name), roughness: 0.5, metalness: 0.1 });
    const part = new THREE.Group();
    part.name = 'part:' + j.name;
    const r = rodRadius(j.name);
    for (const c of j.children) {
      if (/Eye$/.test(c.name) || c.name === 'Jaw') continue; // facial joints: drawn as features below
      const off = c.offset.clone().multiplyScalar(s);
      const len = off.length();
      if (len < 1e-4) continue;
      const rod = new THREE.Mesh(rodGeo, mat);
      rod.scale.set(r, len, r);
      rod.quaternion.setFromUnitVectors(UP, off.clone().normalize());
      rod.position.copy(off).multiplyScalar(0.5);
      part.add(rod);
    }
    const ball = new THREE.Mesh(ballGeo, mat);
    ball.scale.setScalar(r * 1.4);
    part.add(ball);
    part.traverse((o) => { if (o.isMesh) o.castShadow = true; });
    bones[j.name].add(part);
    parts[j.name] = part;
  }

  // head: ellipsoid between Head and HeadEnd, eyes, nose, jaw
  const head = bvh.joints[bvh.index.Head];
  const headEnd = bvh.joints[bvh.index.HeadEnd];
  if (head && headEnd) {
    const up = headEnd.offset.clone().multiplyScalar(s);            // head "up" in Head's local frame
    const eyeL = bvh.joints[bvh.index.LeftEye]?.offset.clone().multiplyScalar(s);
    const eyeR = bvh.joints[bvh.index.RightEye]?.offset.clone().multiplyScalar(s);
    const fwd = eyeL && eyeR ? eyeL.clone().add(eyeR).multiplyScalar(0.5) : new THREE.Vector3(0, 1, 0);
    fwd.addScaledVector(up.clone().normalize(), -fwd.dot(up.clone().normalize())).normalize(); // forward ⟂ up
    const skinMat = new THREE.MeshStandardMaterial({ color: partColor('Head'), roughness: 0.45 });
    const skull = new THREE.Mesh(ballGeo, skinMat);
    // orient the ellipsoid: local Y -> head up, local Z -> forward
    const yAxis = up.clone().normalize();
    const zAxis = fwd.clone();
    const xAxis = new THREE.Vector3().crossVectors(yAxis, zAxis).normalize();
    skull.quaternion.setFromRotationMatrix(new THREE.Matrix4().makeBasis(xAxis, yAxis, zAxis));
    skull.scale.set(0.078, 0.1, 0.09);
    skull.position.copy(up).multiplyScalar(0.48).addScaledVector(fwd, 0.012);
    skull.castShadow = true;
    const eyeMat = new THREE.MeshStandardMaterial({ color: 0x223344, roughness: 0.2 });
    const feat = new THREE.Group();
    feat.add(skull);
    for (const e of [eyeL, eyeR]) {
      if (!e) continue;
      const eye = new THREE.Mesh(ballGeo, eyeMat);
      eye.scale.setScalar(0.011);
      // put the eye on the ellipsoid surface in front of the eye joint
      eye.position.copy(e).addScaledVector(fwd, 0.094 - e.dot(fwd));
      feat.add(eye);
    }
    const nose = new THREE.Mesh(new THREE.ConeGeometry(0.014, 0.035, 10), skinMat);
    nose.quaternion.setFromUnitVectors(UP, fwd);
    nose.position.copy(up).multiplyScalar(0.1).addScaledVector(fwd, 0.1);
    feat.add(nose);
    parts.Head?.add(feat);
  }
  if (bones.Jaw) {
    const jawMat = new THREE.MeshStandardMaterial({ color: partColor('Jaw'), roughness: 0.5 });
    const jaw = new THREE.Mesh(new THREE.BoxGeometry(0.03, 0.035, 0.055), jawMat);
    jaw.position.set(-0.02, 0.028, 0.0); // Jaw's frame matches Head's: +X up, +Y forward
    const g = new THREE.Group(); g.name = 'part:Jaw'; g.add(jaw);
    parts.Jaw?.removeFromParent();
    bones.Jaw.add(g);
    parts.Jaw = g;
  }

  root.updateMatrixWorld(true);
  return new StickFigure(root, bones, list, parts, bvh);
}

const _q0 = new THREE.Quaternion();
const _q1 = new THREE.Quaternion();

export class StickFigure {
  constructor(root, bones, list, parts, bvh) {
    this.mesh = root;
    this.bones = bones;
    this.list = list;
    this.parts = parts;
    this.jointNames = bvh.joints.map((j) => j.name);
  }

  showModel(visible) {
    this.model.visible = visible;
    for (const part of Object.values(this.parts)) part.visible = !visible;
  }

  /** Same joint names in the same order -> the figure can play this BVH. */
  matches(bvh) {
    return bvh.joints.length === this.list.length && bvh.joints.every((j, i) => j.name === this.jointNames[i]);
  }

  /** Pose the figure at fractional frame t; offset (Vector3) is added to the root position. */
  setPose(bvh, t, offset) {
    const J = this.list.length;
    const f0 = Math.max(0, Math.min(bvh.frameCount - 1, Math.floor(t)));
    const f1 = Math.min(bvh.frameCount - 1, f0 + 1);
    const a = t - f0;
    const P = bvh.localPos, Q = bvh.localQuat;
    for (let i = 0; i < J; i++) {
      const b = this.list[i];
      const k0 = f0 * J + i, k1 = f1 * J + i;
      _q0.fromArray(Q, k0 * 4);
      _q1.fromArray(Q, k1 * 4);
      b.quaternion.slerpQuaternions(_q0, _q1, a);
      b.position.set(
        P[k0 * 3] + (P[k1 * 3] - P[k0 * 3]) * a,
        P[k0 * 3 + 1] + (P[k1 * 3 + 1] - P[k0 * 3 + 1]) * a,
        P[k0 * 3 + 2] + (P[k1 * 3 + 2] - P[k0 * 3 + 2]) * a,
      );
    }
    if (offset) this.list[0].position.add(offset);
    this.mesh.updateMatrixWorld(true);
  }

  /**
   * Pose the figure between two streamed frames (live generation): each frame is
   * [root x, y, z, then one quaternion xyzw per joint in this.list order]; a in [0, 1].
   * Only the root moves; the other joints keep their skeleton offsets.
   */
  setFrames(f0, f1, a) {
    const J = this.list.length;
    for (let i = 0; i < J; i++) {
      _q0.fromArray(f0, 3 + i * 4);
      _q1.fromArray(f1, 3 + i * 4);
      this.list[i].quaternion.slerpQuaternions(_q0, _q1, a);
    }
    this.list[0].position.set(
      f0[0] + (f1[0] - f0[0]) * a, f0[1] + (f1[1] - f0[1]) * a, f0[2] + (f1[2] - f0[2]) * a);
    this.mesh.updateMatrixWorld(true);
  }

  world(name, out = new THREE.Vector3()) {
    return this.bones[name].getWorldPosition(out);
  }

  /** Body frame at the current pose: up, lateral (towards the character's left), forward. */
  bodyFrame() {
    const lat = this.world(SOMA.thighL).sub(this.world(SOMA.thighR)).setY(0).normalize();
    const up = new THREE.Vector3(0, 1, 0);
    const fwd = new THREE.Vector3().crossVectors(lat, up).normalize();
    return { up, lat, fwd };
  }
}
