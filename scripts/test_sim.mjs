// Headless checks (no browser): 77-joint playback matches the BVH, feet touch the ground,
// and the cloth stays stable while walking.  Run: npm test
import fs from 'node:fs';
import path from 'node:path';
import * as THREE from 'three';
import { parseBVH, findLoop } from '../web/js/bvh.js';
import { buildStickFigure, SOMA } from '../web/js/stickman.js';
import { makeSkirt, makeCape } from '../web/js/cloth.js';

const WEB = path.join(path.dirname(new URL(import.meta.url).pathname), '..', 'web');
const load = (f) => parseBVH(fs.readFileSync(path.join(WEB, 'data', f), 'utf8'));
let failed = false;
const check = (ok, msg) => { console.log(`  ${ok ? 'ok  ' : 'FAIL'} ${msg}`); if (!ok) failed = true; };

for (const file of ['mb_walk_straight.bvh', 'mb_walk_path.bvh', 'mb_jog_straight.bvh']) {
  const bvh = load(file);
  const fig = buildStickFigure(bvh);
  console.log(`\n== ${file}: ${bvh.frameCount} frames, ${fig.list.length} joints, ${Object.keys(fig.parts).length} parts`);
  // exact playback: every joint's world position equals the BVH's baked world position
  const J = bvh.joints.length;
  let maxErr = 0, minFoot = Infinity;
  const v = new THREE.Vector3();
  for (let f = 0; f < bvh.frameCount; f += 5) {
    fig.setPose(bvh, f, null);
    for (let j = 0; j < J; j++) {
      fig.list[j].getWorldPosition(v);
      const k = (f * J + j) * 3;
      maxErr = Math.max(maxErr, Math.abs(v.x - bvh.world[k]), Math.abs(v.y - bvh.world[k + 1]), Math.abs(v.z - bvh.world[k + 2]));
    }
    minFoot = Math.min(minFoot, fig.world('LeftToeEnd').y, fig.world('RightToeEnd').y, fig.world('LeftToeBase').y, fig.world('RightToeBase').y);
  }
  check(maxErr < 1e-4, `all ${J} joints follow the BVH (max error ${(maxErr * 1000).toFixed(4)} mm)`);
  check(minFoot > -0.03 && minFoot < 0.05, `feet reach the ground (lowest toe ${minFoot.toFixed(3)} m)`);
  // fingers actually move (not frozen)
  fig.setPose(bvh, 0, null); const a = fig.world('LeftHandIndex3').sub(fig.world('LeftHand'));
  fig.setPose(bvh, bvh.frameCount - 1, null); const b = fig.world('LeftHandIndex3').sub(fig.world('LeftHand'));
  console.log(`  info finger (index tip rel. wrist) changes by ${(a.distanceTo(b) * 1000).toFixed(1)} mm over the take`);
  const { fwd } = fig.bodyFrame();
  console.log(`  info body forward at end ${fwd.toArray().map((x) => x.toFixed(2)).join(', ')}`);
}

// ---- cloth on the straight walk (same loop as the app)
const bvh = load('mb_walk_straight.bvh');
const fig = buildStickFigure(bvh);
const loop = findLoop(bvh);
let frame = loop.a;
fig.setPose(bvh, frame, null);
const h0 = fig.world(SOMA.hips);
const off = new THREE.Vector3(-h0.x, 0, -h0.z);
fig.setPose(bvh, frame, off);
const skirt = makeSkirt(fig), cape = makeCape(fig);
const CAPS = [[SOMA.thighL, SOMA.thighR, 0.085, 0.085], [SOMA.waist, SOMA.chest, 0.115, 0.12, true], [SOMA.chest, SOMA.neck, 0.12, 0.07, true],
  [SOMA.thighL, SOMA.kneeL, 0.085, 0.052], [SOMA.thighR, SOMA.kneeR, 0.085, 0.052], [SOMA.kneeL, SOMA.ankleL, 0.052, 0.04], [SOMA.kneeR, SOMA.ankleR, 0.052, 0.04]];
const caps = CAPS.map(([a, b, r0, r1, torso]) => ({ a, b, r0, r1, torso, a0: fig.world(a), b0: fig.world(b), a1: fig.world(a), b1: fig.world(b) }));
const upd = () => caps.forEach((c) => { c.a0.copy(c.a1); c.b0.copy(c.b1); fig.world(c.a, c.a1); fig.world(c.b, c.b1); });
const skirtCaps = caps.filter((c) => !c.torso);
const stats = (cl) => {
  let nan = 0, maxStretch = 0;
  for (let i = 0; i < cl.x.length; i++) if (!Number.isFinite(cl.x[i])) nan++;
  for (let c = 0; c < cl.ci.length; c++) {
    if (cl.ccomp[c] !== 0) continue;
    const i = cl.ci[c] * 3, j = cl.cj[c] * 3;
    maxStretch = Math.max(maxStretch, Math.hypot(cl.x[i] - cl.x[j], cl.x[i + 1] - cl.x[j + 1], cl.x[i + 2] - cl.x[j + 2]) / cl.crest[c]);
  }
  return { nan, maxStretch };
};
for (let i = 0; i < 90; i++) { skirt.step(1 / 60, skirtCaps, null); cape.step(1 / 60, caps, null); }
console.log(`\n== cloth: skirt ${skirt.n} particles, cape ${cape.n}`);
const t0 = performance.now();
const N = 600;
for (let i = 0; i < N; i++) {
  frame += 1 / 60 / bvh.frameTime;
  if (frame >= loop.b) {
    fig.setPose(bvh, loop.a, null); const a = fig.world(SOMA.hips);
    fig.setPose(bvh, loop.b, null); const b = fig.world(SOMA.hips);
    off.x += b.x - a.x; off.z += b.z - a.z; frame = loop.a + (frame - loop.b);
  }
  fig.setPose(bvh, frame, off);
  upd();
  skirt.step(1 / 60, skirtCaps, null);
  cape.step(1 / 60, caps, null);
}
const ms = (performance.now() - t0) / N;
const s = stats(skirt), c = stats(cape);
check(s.nan === 0 && c.nan === 0, 'no NaN in cloth after 10 s');
check(s.maxStretch < 1.5 && c.maxStretch < 1.5, `cloth stretch bounded (skirt ${s.maxStretch.toFixed(3)}, cape ${c.maxStretch.toFixed(3)})`);
console.log(`  info ${ms.toFixed(2)} ms/frame (pose + both cloths), hips now ${fig.world(SOMA.hips).toArray().map((x) => x.toFixed(2)).join(', ')}`);
process.exit(failed ? 1 : 0);
