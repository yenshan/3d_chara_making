// Builds the MakeHuman skinned mesh and drives it from BVH joint positions.
import * as THREE from 'three';
import { jointAt } from './bvh.js';

export function buildCharacter(data) {
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(data.positions, 3));
  geo.setAttribute('skinIndex', new THREE.Uint16BufferAttribute(data.skinIndex, 4));
  geo.setAttribute('skinWeight', new THREE.Float32BufferAttribute(data.skinWeight, 4));
  geo.setIndex(data.indices);
  const mats = {
    skin: new THREE.MeshStandardMaterial({ color: 0xd9a988, roughness: 0.55, metalness: 0 }),
    hair: new THREE.MeshStandardMaterial({ color: 0x6b4526, roughness: 0.8 }),
    eye: new THREE.MeshStandardMaterial({ color: 0x3a5f8a, roughness: 0.2 }),
  };
  const matList = [];
  for (const [name, [start, count]] of Object.entries(data.groups)) {
    geo.addGroup(start, count, matList.length);
    matList.push(mats[name]);
  }
  geo.computeVertexNormals();

  const bones = [];
  const byName = {};
  const head = {};
  const tailOf = {};
  for (const b of data.bones) {
    const bone = new THREE.Bone();
    bone.name = b.name;
    head[b.name] = new THREE.Vector3(...b.head);
    tailOf[b.name] = new THREE.Vector3(...b.tail);
    if (b.parent) {
      bone.position.copy(head[b.name]).sub(head[b.parent]);
      byName[b.parent].add(bone);
    } else {
      bone.position.copy(head[b.name]);
    }
    bones.push(bone);
    byName[b.name] = bone;
  }
  const mesh = new THREE.SkinnedMesh(geo, matList);
  mesh.castShadow = true;
  mesh.frustumCulled = false;
  const root = byName.Root;
  mesh.add(root);
  mesh.updateMatrixWorld(true);
  mesh.bind(new THREE.Skeleton(bones));
  return { mesh, bones: byName, head, tail: tailOf, radii: data.radii };
}
// ---------------------------------------------------------------- retargeting
const _m = new THREE.Matrix4();
const _x = new THREE.Vector3();
const _y = new THREE.Vector3();
const _z = new THREE.Vector3();

function basisQuat(up, right, out) {
  _y.copy(up).normalize();
  _x.copy(right).addScaledVector(_y, -right.dot(_y)).normalize();
  _z.crossVectors(_x, _y);
  _m.makeBasis(_x, _y, _z);
  return out.setFromRotationMatrix(_m);
}

const LIMBS = [
  // target bone, its child (for rest direction), source from, source to, target parent
  ['clavicle_l', 'upperarm_l', 'Shoulder_L', 'UpperArm_L'],
  ['upperarm_l', 'lowerarm_l', 'UpperArm_L', 'LowerArm_L'],
  ['lowerarm_l', 'hand_l', 'LowerArm_L', 'Hand_L'],
  ['clavicle_r', 'upperarm_r', 'Shoulder_R', 'UpperArm_R'],
  ['upperarm_r', 'lowerarm_r', 'UpperArm_R', 'LowerArm_R'],
  ['lowerarm_r', 'hand_r', 'LowerArm_R', 'Hand_R'],
  ['thigh_l', 'calf_l', 'UpperLeg_L', 'LowerLeg_L'],
  ['calf_l', 'foot_l', 'LowerLeg_L', 'Foot_L'],
  ['foot_l', 'ball_l', 'Foot_L', 'Toes_L'],
  ['thigh_r', 'calf_r', 'UpperLeg_R', 'LowerLeg_R'],
  ['calf_r', 'foot_r', 'LowerLeg_R', 'Foot_R'],
  ['foot_r', 'ball_r', 'Foot_R', 'Toes_R'],
  ['neck_01', 'head', 'Neck', 'Head'],
];
const SRC_JOINTS = ['Hips', 'Spine', 'Chest', 'Neck', 'Head', 'Shoulder_L', 'UpperArm_L', 'LowerArm_L', 'Hand_L',
  'Shoulder_R', 'UpperArm_R', 'LowerArm_R', 'Hand_R', 'UpperLeg_L', 'LowerLeg_L', 'Foot_L', 'Toes_L',
  'UpperLeg_R', 'LowerLeg_R', 'Foot_R', 'Toes_R'];

// Source skeletons: canonical joint name -> name in the BVH
const SOURCE_MAPS = {
  // NVIDIA SOMA (MotionBricks)
  soma: {
    Hips: 'Hips', Spine: 'Spine1', Chest: 'Chest', Neck: 'Neck1', Head: 'Head',
    Shoulder_L: 'LeftShoulder', UpperArm_L: 'LeftArm', LowerArm_L: 'LeftForeArm', Hand_L: 'LeftHand',
    Shoulder_R: 'RightShoulder', UpperArm_R: 'RightArm', LowerArm_R: 'RightForeArm', Hand_R: 'RightHand',
    UpperLeg_L: 'LeftLeg', LowerLeg_L: 'LeftShin', Foot_L: 'LeftFoot', Toes_L: 'LeftToeBase',
    UpperLeg_R: 'RightLeg', LowerLeg_R: 'RightShin', Foot_R: 'RightFoot', Toes_R: 'RightToeBase',
  },
};
export function detectSource(bvh) {
  if ('Spine1' in bvh.index && 'LeftShin' in bvh.index) return 'soma';
  throw new Error('Unsupported BVH skeleton: only the SOMA skeleton (MotionBricks) is supported');
}

export class Retargeter {
  constructor(character, bvh) {
    this.c = character;
    this.bvh = bvh;
    this.source = detectSource(bvh);
    this.map = SOURCE_MAPS[this.source];
    const H = character.head;
    const src = (n, f = 0) => jointAt(bvh, this.map[n], f, new THREE.Vector3());
    // leg length ratio -> scale for root motion
    const tLeg = H.thigh_l.distanceTo(H.calf_l) + H.calf_l.distanceTo(H.foot_l);
    const sLeg = src('UpperLeg_L').distanceTo(src('LowerLeg_L')) + src('LowerLeg_L').distanceTo(src('Foot_L'));
    this.scale = tLeg / sLeg;
    // Rest frames of the target torso: the character stands upright in its rest pose, so use world up
    // (MakeHuman's lumbar joints are tilted ~33 deg, which must not be used as "up").
    const UP = new THREE.Vector3(0, 1, 0);
    this.restPelvis = basisQuat(UP, new THREE.Vector3().subVectors(H.thigh_l, H.thigh_r), new THREE.Quaternion()).invert();
    this.restChest = basisQuat(UP, new THREE.Vector3().subVectors(H.upperarm_l, H.upperarm_r), new THREE.Quaternion()).invert();
    // hip-joint centre relative to the pelvis bone head (rest)
    this.hipLocal = new THREE.Vector3().addVectors(H.thigh_l, H.thigh_r).multiplyScalar(0.5).sub(H.pelvis);
    this.yOffset = 0;
    this.restDir = {};
    for (const [b, child] of LIMBS) this.restDir[b] = new THREE.Vector3().subVectors(H[child], H[b]).normalize();
    this.P = Object.fromEntries(SRC_JOINTS.map((n) => [n, new THREE.Vector3()]));
    this.Q = {};
    for (const n of Object.keys(character.bones)) this.Q[n] = new THREE.Quaternion();
    this.offset = new THREE.Vector3();
    this._v = new THREE.Vector3();
    this._v2 = new THREE.Vector3();
    this._q = new THREE.Quaternion();
    this._hc = new THREE.Vector3();
    // calibrate height: the lowest ankle over the take should sit at the rest ankle height
    let minAnkle = Infinity;
    const zero = new THREE.Vector3();
    const tmp = new THREE.Vector3();
    for (let f = 0; f < bvh.frameCount; f += 2) {
      this.apply(f, zero);
      character.mesh.updateMatrixWorld(true);
      minAnkle = Math.min(minAnkle, character.bones.foot_l.getWorldPosition(tmp).y, character.bones.foot_r.getWorldPosition(tmp).y);
    }
    this.yOffset = H.foot_l.y - minAnkle;
  }

  // frame: fractional frame index; offset: accumulated root translation (xz) for looping
  apply(frame, offset) {
    const { P, Q, c } = this;
    for (const n of SRC_JOINTS) jointAt(this.bvh, this.map[n], frame, P[n]);
    const v = this._v, v2 = this._v2;

    basisQuat(v.subVectors(P.Spine, P.Hips), v2.subVectors(P.UpperLeg_L, P.UpperLeg_R), Q.pelvis).multiply(this.restPelvis);
    basisQuat(v.subVectors(P.Neck, P.Chest), v2.subVectors(P.UpperArm_L, P.UpperArm_R), Q.spine_03).multiply(this.restChest);
    Q.spine_01.slerpQuaternions(Q.pelvis, Q.spine_03, 0.33);
    Q.spine_02.slerpQuaternions(Q.pelvis, Q.spine_03, 0.66);

    const parentQ = { clavicle_l: 'spine_03', clavicle_r: 'spine_03', neck_01: 'spine_03', thigh_l: 'pelvis', thigh_r: 'pelvis' };
    for (const [b, , s0, s1] of LIMBS) {
      const pq = Q[parentQ[b] ?? c.bones[b].parent.name];
      v.copy(this.restDir[b]).applyQuaternion(pq);
      v2.subVectors(P[s1], P[s0]).normalize();
      Q[b].setFromUnitVectors(v, v2).multiply(pq);
      if (b.startsWith('clavicle')) Q[b].slerp(pq, 0.5); // keep shoulders calm
    }
    Q.head.copy(Q.neck_01);
    Q.hand_l.copy(Q.lowerarm_l);
    Q.hand_r.copy(Q.lowerarm_r);
    Q.ball_l.copy(Q.foot_l);
    Q.ball_r.copy(Q.foot_r);

    // write local rotations (rest rotations are identity, so local = parent^-1 * world)
    for (const [name, bone] of Object.entries(c.bones)) {
      if (name === 'Root' || !(name in Q) || !bone.parent?.isBone) continue;
      const pname = bone.parent.name;
      if (!this._driven(name)) continue;
      const pw = pname === 'Root' ? this._q.identity() : this._q.copy(Q[pname]).invert();
      bone.quaternion.multiplyQuaternions(pw, Q[name]);
    }
    // root motion: put the target hip-joint centre on the (scaled) source hip-joint centre
    const hc = this._hc.addVectors(P.UpperLeg_L, P.UpperLeg_R).multiplyScalar(0.5 * this.scale);
    hc.x += offset.x; hc.y += this.yOffset; hc.z += offset.z;
    v.copy(this.hipLocal).applyQuaternion(Q.pelvis);
    c.bones.pelvis.position.subVectors(hc, v);
  }

  _driven(n) {
    return ['pelvis', 'spine_01', 'spine_02', 'spine_03', 'neck_01', 'head', 'clavicle_l', 'upperarm_l', 'lowerarm_l',
      'hand_l', 'clavicle_r', 'upperarm_r', 'lowerarm_r', 'hand_r', 'thigh_l', 'calf_l', 'foot_l', 'ball_l',
      'thigh_r', 'calf_r', 'foot_r', 'ball_r'].includes(n);
  }
}
