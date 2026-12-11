// Headless check of BVH parsing, loop detection, retargeting and cloth (no browser).
import fs from 'node:fs';
import path from 'node:path';
import * as THREE from 'three';
import { parseBVH, findLoop, jointAt } from '../web/js/bvh.js';
import { Retargeter, detectSource } from '../web/js/character.js';
import { buildStickFigure } from '../web/js/stickman.js';
import { makeSkirt, makeCape } from '../web/js/cloth.js';

const WEB = path.join(path.dirname(new URL(import.meta.url).pathname), '..', 'web');
const char = buildStickFigure();
const B = char.bones;
const wp = (n) => B[n].getWorldPosition(new THREE.Vector3());
const f3 = (v) => `(${v.x.toFixed(3)}, ${v.y.toFixed(3)}, ${v.z.toFixed(3)})`;

for (const file of ['mb_walk_straight.bvh', 'mb_jog_straight.bvh', 'dataset-1_walk_normal_001.bvh', 'dataset-1_walk_feminine_001.bvh', 'dataset-1_walk_active_001.bvh']) {
  const bvh = parseBVH(fs.readFileSync(path.join(WEB, 'data', file), 'utf8'));
  const loop = findLoop(bvh);
  const rt = new Retargeter(char, bvh);
  console.log(`\n== ${file} [${detectSource(bvh)}]: ${bvh.frameCount} frames, loop ${loop.a}-${loop.b} err=${loop.err.toFixed(4)} scale=${rt.scale.toFixed(3)} yOff=${rt.yOffset.toFixed(3)}`);
  const hipA = jointAt(bvh, 'Hips', loop.a, new THREE.Vector3()), hipB = jointAt(bvh, 'Hips', loop.b, new THREE.Vector3());
  console.log('  src hips a', f3(hipA), 'b', f3(hipB));
  // direction error between source limb and retargeted limb
  const pairs = [['thigh_l', 'calf_l', 'UpperLeg_L', 'LowerLeg_L'], ['calf_l', 'foot_l', 'LowerLeg_L', 'Foot_L'],
    ['upperarm_r', 'lowerarm_r', 'UpperArm_R', 'LowerArm_R'], ['lowerarm_r', 'hand_r', 'LowerArm_R', 'Hand_R'], ['foot_r', 'ball_r', 'Foot_R', 'Toes_R']];
  let maxErr = 0, minFoot = Infinity, maxFootPlanted = -Infinity;
  for (let f = loop.a; f < loop.b; f += 1) {
    rt.apply(f, new THREE.Vector3());
    char.mesh.updateMatrixWorld(true);
    for (const [t0, t1, s0, s1] of pairs) {
      const td = wp(t1).sub(wp(t0)).normalize();
      const sd = jointAt(bvh, rt.map[s1], f, new THREE.Vector3()).sub(jointAt(bvh, rt.map[s0], f, new THREE.Vector3())).normalize();
      maxErr = Math.max(maxErr, THREE.MathUtils.radToDeg(td.angleTo(sd)));
    }
    const fy = Math.min(wp('foot_l').y, wp('foot_r').y);
    minFoot = Math.min(minFoot, fy);
    maxFootPlanted = Math.max(maxFootPlanted, fy);
  }
  console.log(`  max limb direction error: ${maxErr.toFixed(2)} deg`);
  console.log(`  lower ankle height over loop: min ${minFoot.toFixed(3)} max ${maxFootPlanted.toFixed(3)} (rest ankle ${char.head.foot_l.y.toFixed(3)})`);
  rt.apply(loop.a, new THREE.Vector3()); char.mesh.updateMatrixWorld(true);
  console.log('  pelvis', f3(wp('pelvis')), 'head', f3(wp('head')), 'hand_l', f3(wp('hand_l')), 'toe_l', f3(wp('ball_l')));
  // facing: character forward (+Z in rest) after pelvis rotation vs walking direction
  const fwd = new THREE.Vector3(0, 0, 1).applyQuaternion(B.pelvis.getWorldQuaternion(new THREE.Quaternion()));
  const walk = hipB.clone().sub(hipA).setY(0).normalize();
  console.log(`  body forward ${f3(fwd)} vs walk dir ${f3(walk)}  angle ${THREE.MathUtils.radToDeg(fwd.setY(0).normalize().angleTo(walk)).toFixed(1)} deg`);
}

// ---- cloth
const bvh = parseBVH(fs.readFileSync(path.join(WEB, 'data', 'dataset-1_walk_normal_001.bvh'), 'utf8'));
const loop = findLoop(bvh);
const rt = new Retargeter(char, bvh);
for (const b of Object.values(B)) b.quaternion.identity();
B.pelvis.position.copy(char.head.pelvis);
char.mesh.updateMatrixWorld(true);
const skirt = makeSkirt(char);
const cape = makeCape(char);
const CAPS = [['thigh_l', 'thigh_r', 0.085, 0.085], ['spine_01', 'spine_03', 0.115, 0.12], ['spine_03', 'neck_01', 0.12, 0.07],
  ['thigh_l', 'calf_l', 0.085, 0.052], ['thigh_r', 'calf_r', 0.085, 0.052], ['calf_l', 'foot_l', 0.052, 0.04], ['calf_r', 'foot_r', 0.052, 0.04]];
const caps = CAPS.map(([a, b, r0, r1]) => ({ a, b, r0, r1, a0: wp(a), b0: wp(b), a1: wp(a), b1: wp(b) }));
const upd = () => caps.forEach((c) => { c.a0.copy(c.a1); c.b0.copy(c.b1); B[c.a].getWorldPosition(c.a1); B[c.b].getWorldPosition(c.b1); });
console.log(`\n== cloth: skirt ${skirt.n} particles / ${skirt.ci.length} constraints, cape ${cape.n} / ${cape.ci.length}`);
for (let i = 0; i < 60; i++) { skirt.step(1 / 60, caps.filter((c) => !c.a.startsWith('spine')), null); cape.step(1 / 60, caps, null); }
const stats = (cl) => {
  let nan = 0, maxStretch = 0, minY = Infinity;
  for (let i = 0; i < cl.x.length; i++) if (!Number.isFinite(cl.x[i])) nan++;
  for (let c = 0; c < cl.ci.length; c++) {
    if (cl.ccomp[c] !== 0) continue;
    const i = cl.ci[c] * 3, j = cl.cj[c] * 3;
    const d = Math.hypot(cl.x[i] - cl.x[j], cl.x[i + 1] - cl.x[j + 1], cl.x[i + 2] - cl.x[j + 2]);
    maxStretch = Math.max(maxStretch, d / cl.crest[c]);
  }
  for (let i = 1; i < cl.x.length; i += 3) minY = Math.min(minY, cl.x[i]);
  return `nan=${nan} maxStretch=${maxStretch.toFixed(3)} minY=${minY.toFixed(3)}`;
};
console.log('  after settle  skirt:', stats(skirt), '| cape:', stats(cape));
let frame = loop.a, t = 0;
const off = new THREE.Vector3();
rt.apply(loop.a, off); off.set(char.head.pelvis.x - B.pelvis.position.x, 0, char.head.pelvis.z - B.pelvis.position.z);
const t0 = performance.now();
const N = 600;
for (let i = 0; i < N; i++) {
  frame += 1 / 60 / bvh.frameTime;
  if (frame >= loop.b) {
    rt.apply(loop.a, new THREE.Vector3()); const a = B.pelvis.position.clone();
    rt.apply(loop.b, new THREE.Vector3()); const b = B.pelvis.position.clone();
    off.x += b.x - a.x; off.z += b.z - a.z; frame = loop.a + (frame - loop.b);
  }
  rt.apply(frame, off);
  char.mesh.updateMatrixWorld(true);
  upd();
  skirt.step(1 / 60, caps.filter((c) => !c.a.startsWith('spine')), null);
  cape.step(1 / 60, caps, null);
}
const ms = (performance.now() - t0) / N;
console.log(`  after ${N} frames (10 s) skirt:`, stats(skirt), '| cape:', stats(cape));
console.log(`  pelvis now ${f3(wp('pelvis'))}; ${ms.toFixed(2)} ms/frame (retarget + both cloths)`);
