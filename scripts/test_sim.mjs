import { ArrowTurns } from '../web/js/turn.js';
// Headless checks (no browser): 77-joint playback matches the BVH, feet touch the ground,
// and the cloth stays stable while walking.  Run: npm test
import { boxes, approach, startClimb } from '../web/js/box.js';
import { WalkMotion, soleHeight, bootPoint, sole } from '../web/js/walk.js';
import { LiveMotion } from '../web/js/live.js';
import fs from 'node:fs';
import path from 'node:path';
import readline from 'node:readline';
import { spawn } from 'node:child_process';
import engineCommandModule from '../electron/engine-command.cjs';
const { engineCommand } = engineCommandModule;
import * as THREE from 'three';
import { parseBVH, findLoop } from '../web/js/bvh.js';
import { buildAdventurer } from '../web/js/adventurer.js';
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

// Positive angles lean to the character's right. Measure in shoulder
// space so this works for both +Z and +X travel.
function neckAngles(fig) {
  const side = fig.world('LeftArm').sub(fig.world('RightArm')).setY(0).normalize();
  const neck = fig.world('Head').sub(fig.world('Neck1'));
  return [Math.atan2(-neck.dot(side),neck.y), Math.asin(fig.bones.Head.matrixWorld.elements[9])]
    .map(THREE.MathUtils.radToDeg);
}
function checkSway(label, samples) {
  for (const [index, part] of ['neck','head'].entries()) {
    const angles = samples.map(pair => pair[index]);
    const mean = angles.reduce((a,b) => a+b,0)/angles.length;
    const range = Math.max(...angles)-Math.min(...angles);
    check(Math.abs(mean)<1.5 && range>2, `${label} ${part}: mean ${mean.toFixed(2)}°, sway ${range.toFixed(2)}°`);
  }
}

// ---- cloth on the straight walk (same loop as the app)
const bvh = load('mb_walk_straight.bvh');
const fig = buildStickFigure(bvh);
fig.setPose(bvh, 0, null);
fig.model = buildAdventurer(fig);
fig.mesh.add(fig.model);
fig.setPose(bvh, 35, null);
const before = fig.list.map(b => b.matrixWorld.clone());
for (const visible of [true, false, true]) {
  fig.showModel(visible);
  if (visible) fig.model.fitHead();
  fig.mesh.updateMatrixWorld(true);
  check(fig.model.visible === visible && Object.values(fig.parts).every(p => p.visible !== visible)
    && fig.list.every((b,i) => b.matrixWorld.equals(before[i])), `toggle model ${visible} without changing pose`);
}
const head = fig.bones.Head;
const visualHead = fig.model.skeleton.bones[fig.list.indexOf(head)];
const savedHead = head.quaternion.clone();
for (const pitch of [15, -12]) {
  const q = head.parent.getWorldQuaternion(new THREE.Quaternion()).invert();
  head.quaternion.copy(q.multiply(new THREE.Quaternion().setFromAxisAngle(
    new THREE.Vector3(0,0,1), THREE.MathUtils.degToRad(90 - pitch))));
  head.updateMatrixWorld(true);
  fig.model.fitHead();
  const m = visualHead.matrixWorld.elements;
  const actual = THREE.MathUtils.radToDeg(Math.atan2(m[5],m[1]));
  check(Math.abs(actual - Math.min(pitch,0)) < 2, `visual head pitch ${pitch} -> ${actual.toFixed(1)} degrees`);
}
head.quaternion.copy(savedHead);
head.updateMatrixWorld(true);
fig.model.fitHead();
const bounds = new THREE.Box3().setFromObject(fig.model, true);
const height = bounds.max.y - bounds.min.y;
check(height > 1.5 && height < 2.0, `skinned model height ${height.toFixed(2)} m`);
// Measure the visible skull in its own coordinates, independent of head tilt.
// White vertices carry the painted face. Hair contributes to the crown.
const attributes = fig.model.geometry.attributes;
check(attributes.uv.count === attributes.position.count && attributes.uv.array.every(n => n >= 0 && n <= 1),
  'texture coordinates for all model vertices');
const groups = fig.model.geometry.groups;
check(groups.every((g,i) => fig.model.material[g.materialIndex] &&
  g.start + g.count === (groups[i+1]?.start ?? fig.model.geometry.index.count)), 'continuous costume and face material groups');
const local = new THREE.Vector3();
const toHead = visualHead.matrixWorld.clone().invert();
let crown = -Infinity, chin = Infinity;
for (let i = 0; i < attributes.position.count; i++) {
  if (attributes.skinIndex.getX(i) !== fig.list.indexOf(head)) continue;
  fig.model.getVertexPosition(i, local).applyMatrix4(toHead);
  crown = Math.max(crown, local.x);
  if (attributes.color.getY(i) === 1) chin = Math.min(chin, local.x);
}
const heads = height / (crown - chin);
check(heads > 6.2 && heads < 7, `body proportion: ${heads.toFixed(2)} heads tall`);
const neck = fig.world('Neck1');
const neckRatio = visualHead.getWorldPosition(local).distanceTo(neck) / fig.world('Head').distanceTo(neck);
check(neckRatio > 0.6 && neckRatio < 0.85, `visual neck length ${Math.round(neckRatio*100)}% of motion skeleton`);
const walk = new WalkMotion(), recordedAngles = [];
for (let i=60; i<300; i++) {
  fig.setPose(bvh,i,null);
  walk.apply(fig,bvh.frameTime);
  if (i>=90) recordedAngles.push(neckAngles(fig));
}
checkSway('recorded',recordedAngles);
// Hold the input pose fixed to isolate the transition from the motion.
let prior = neckAngles(fig)[0], maxChange = 0;
for (let i=0; i<60; i++) {
  fig.setPose(bvh,299,null);
  walk.apply(fig,1/60,false);
  const lean = neckAngles(fig)[0];
  maxChange = Math.max(maxChange,Math.abs(lean-prior));
  prior = lean;
}
fig.setPose(bvh,299,null);
check(maxChange < 0.5 && Math.abs(neckAngles(fig)[0]-prior)<0.001, 'neck offset fades out smoothly at stop');
const loop = findLoop(bvh);
let frame = loop.a;
fig.setPose(bvh, frame, null);
const h0 = fig.world(SOMA.hips);
const off = new THREE.Vector3(-h0.x, 0, -h0.z);
fig.setPose(bvh, frame, off);
const skirt = makeSkirt(fig), cape = makeCape(fig);
const CAPS = [[SOMA.thighL, SOMA.thighR, 0.085, 0.085], [SOMA.hips, SOMA.waist, 0.151, 0.136, true], [SOMA.waist, SOMA.chest, 0.115, 0.12, true], [SOMA.chest, SOMA.neck, 0.12, 0.07, true],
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

// ---------------------------------------------------------------- live engine (MLX by default; CHARA_ENGINE_BACKEND=rust)
const engineCmd = engineCommand();
if (engineCmd.missing) {
  console.log(`\nlive engine (${engineCmd.backend}): skipped (${engineCmd.missing})`);
} else {
  console.log(`\nlive engine (${engineCmd.backend})`);
  const proc = spawn(engineCmd.cmd, engineCmd.args, { stdio: ['pipe', 'pipe', 'ignore'] });
  const it = readline.createInterface({ input: proc.stdout })[Symbol.asyncIterator]();
  const next = async () => JSON.parse((await it.next()).value);
  const send = (o) => proc.stdin.write(JSON.stringify(o) + '\n');
  const ready = await next();
  const index = new Map(fig.list.map((b, i) => [b.name, i]));
  check(ready.joints.length === fig.list.length && ready.joints.every((n) => index.has(n)),
    `engine skeleton = figure skeleton (${ready.joints.length} joints), ready in ${Math.round(ready.load_ms)} ms`);
  const J = ready.joints.length, stride = 3 + 4 * J;
  const toFig = (d, o) => {
    const out = new Float32Array(stride);
    out.set(d.slice(o, o + 3));
    for (let k = 0; k < J; k++) out.set(d.slice(o + 3 + 4 * k, o + 7 + 4 * k), 3 + 4 * index.get(ready.joints[k]));
    return out;
  };
  // walk +Z, turn to walk +X, jog +X, stop (viewer coordinates)
  const plan = [['walk', [0, 1], 1.3], ['walk', [1, 0], 1.3], ['jog', [1, 0], 2.6], ['stop', [1, 0], 0]];
  const gens = [];
  let finite = true, lowToe = 9, highToe = -9;
  const moved = [];
  for (const [gait, dir, speed] of plan) {
    send({ cmd: 'control', gait, dir, speed });
    let first = null, last = null;
    for (let i = 0; i < 90 / 6; i++) {
      send({ cmd: 'step', n: 6 });
      const m = await next();
      gens.push(...m.gens);
      for (let f = 0; f < m.n; f++) {
        const fr = toFig(m.data, f * stride);
        if (fr.some((v) => !Number.isFinite(v))) finite = false;
        fig.setFrames(fr, fr, 0);
        const toe = Math.min(fig.world('LeftToeBase').y, fig.world('RightToeBase').y);
        lowToe = Math.min(lowToe, toe); highToe = Math.max(highToe, toe);
        const hp = fig.world(SOMA.hips);
        first ??= hp; last = hp;
      }
    }
    moved.push({ gait, dir, d: last.clone().sub(first).setY(0) });
  }
  const live = new LiveMotion(fig);
  live.map = ready.joints.map(n => index.get(n));
  globalThis.window = { engine: { send } };
  async function tickLive() {
    if (live.pending) {
      const m = await next();
      if (m.type === 'error') throw new Error(m.message);
      live.onLine(JSON.stringify(m));
    }
    live.advance(1 / 60);
  }

  // Measure the rendered sole rings, including heels, on interpolated frames.
  const samples = [1,-1].map(sign => sole.flatMap(([y,w,d,z]) =>
    Array.from({length:16}, (_,i) => {
      const a = i*Math.PI/8;
      return bootPoint(new THREE.Vector3(),sign,w*Math.sin(a),y,z+d*Math.cos(a)).multiplyScalar(0.001);
    })));
  const point = new THREE.Vector3();
  check(ready.vaults, 'official SOMA vault primitives and clips loaded');
  for (const [gait,speed] of [['jog',2.6],['walk',1.3]]) {
    if (live.pending) await next();
    live.reset();
    live.steer([0,1],gait,speed);
    const crossings = [];
    for (let i=0; i<1300; i++) {
      const path = i && !live.actionName && approach(fig.world('Hips'), live.control);
      if (path) {
        startClimb(live,path);
        crossings.push({box:path.box, support:0, contact:0, gap:Infinity, wrist:Infinity, knee:Infinity, tags:new Set()});
      }
      await tickLive();
      const hips = fig.world('Hips');
      if (!crossings.length) continue;
      const rec = crossings.at(-1);
      const {center,height,half} = rec.box;
      const inside = p => Math.max(Math.abs(p.x-center.x),Math.abs(p.z-center.z)) <= half;
      rec.tags.add(live.queue[0].tag);
      const hand = fig.world('LeftHand');
      if (inside(hand)) rec.wrist = Math.min(rec.wrist,hand.y-height);
      let support = Infinity;
      for (const [j,side] of ['Left','Right'].entries()) {
        const knee = fig.world(side+'Shin');
        if (inside(knee)) rec.knee = Math.min(rec.knee,knee.y-height);
        const foot = fig.bones[side+'Foot'];
        for (const local of samples[j]) {
          point.copy(local).applyMatrix4(foot.matrixWorld);
          support = Math.min(support, Math.abs(point.y - (inside(point) ? height : 0)));
          if (inside(point)) rec.gap = Math.min(rec.gap,point.y-height);
        }
      }
      if (height < 0.5 && Math.abs(hips.z-center.z) < 0.67) {
        rec.support = Math.max(rec.support, support);
        const left = fig.world('LeftFoot');
        if (inside(left) && Math.abs(left.y - height - 0.066) < 0.01) rec.contact++;
      }
      if (hips.z>boxes.at(-1).center.z+2 && !live.actionName) break;
    }
    check(crossings.length===3 && fig.world('Hips').z>20 && !live.actionName, gait+' resumes beyond three boxes');
    for (const [i,{box,gap,knee,wrist,tags,support,contact}] of crossings.entries()) {
      check(box===boxes[i] && [1,2,3].every(t=>tags.has(t)), gait+' entry, crossing and exit '+box.height+' m');
      if (box.height < 0.5) check(contact>=12 && support<0.02, 'grounded step '+contact+' frames, max gap '+support);
      check(gap>=0 && knee>0.05, 'soles and knees clear the top');
      check(box.height<0.5 ? wrist>0.15 : wrist>=0.018 && wrist<0.065,
        'wrist clearance '+(wrist===Infinity ? 'outside box' : Math.round(wrist*1000)+' mm'));
    }
  }
  live.steer(null, 'stop', 0);
  for (let i = 0; i < 120; i++) await tickLive();
  const tracked = ['Hips', 'LeftFoot', 'RightFoot', 'Head', 'LeftHand'];
  const anchor = tracked.map(name => fig.world(name));
  const drift = tracked.map(() => 0);
  let headStep = 0, prevHead = anchor[3];
  for (let i = 0; i < 360; i++) {
    await tickLive();
    tracked.forEach((name, k) => {
      const point = fig.world(name);
      drift[k] = Math.max(drift[k], point.distanceTo(anchor[k])*1000);
      if (name === 'Head') {
        headStep = Math.max(headStep, point.distanceTo(prevHead)*1000);
        prevHead = point;
      }
    });
  }
  console.log('  idle drift mm', tracked.map((n,i) => n+' '+drift[i].toFixed(2)).join(', '));
  check(drift.slice(0,3).every(d => d < 0.1), 'hips and feet stay planted during idle');
  check(drift[3] > 0.5 && drift[3] < 10 && headStep < 0.3, `gentle breathing (peak head step ${headStep.toFixed(3)} mm)`);
  const turns = new ArrowTurns();
  const initial = fig.bodyFrame().fwd;
  const origin = fig.world('Hips');
  let heading = [0, 1];
  for (const [key, count, expected] of [['ArrowLeft', 1, 30], ['ArrowRight', 3, -60], ['ArrowLeft', 2, 0]]) {
    heading = turns.press(key, heading);
    const peaks = [0, 0];
    let floating = 0;
    const before = ['LeftFoot','RightFoot'].map((n,i) => soleHeight(fig.bones[n],i));
    for (let i = 0; i < 36 * count + 100; i++) {
      if (i === 36 * (count-1) + 5) turns.release(key);
      heading = turns.advance(heading, 1/60);
      live.steer(heading, 'stop', 0);
      await tickLive();
      const lifts = ['LeftFoot','RightFoot'].map((n,j) => soleHeight(fig.bones[n],j)-before[j]);
      lifts.forEach((v,j) => peaks[j] = Math.max(peaks[j],v));
      floating = Math.max(floating,Math.min(...lifts));
    }
    const facing = fig.bodyFrame().fwd;
    const angle = Math.atan2(initial.z*facing.x-initial.x*facing.z, initial.dot(facing))*180/Math.PI;
    console.log('  turn', key, count, 'facing', angle.toFixed(2), 'degrees');
    check(Math.abs(angle - expected) < 3, key+' tap/hold angle and release');
    check(peaks.every(h => h > 0.035) && floating < 0.015, key+' lifts both feet in succession');
    check(origin.distanceTo(fig.world('Hips')) < 0.025, 'turn stays in place');
  }
  live.steer([1,0], 'stop', 0);
  for (let i = 0; i < 120; i++) await tickLive();
  check(fig.bodyFrame().fwd.x > 0.75, 'idle releases for a standing turn');
  const start = fig.world('Hips');
  live.steer([1,0], 'walk', 1.3);
  for (let i = 0; i < 90; i++) await tickLive();
  check(fig.world('Hips').x - start.x > 0.6, 'walk resumes from idle');
  // Measure the rendered soles as each swinging ankle passes the hips.
  const midSwing = [[],[]], previous = [0,0];
  const liveAngles = [];
  const walkStart = fig.world('Hips').x;
  for (let i=0; i<360; i++) {
    await tickLive();
    liveAngles.push(neckAngles(fig));
    for (const [side,name] of ['LeftFoot','RightFoot'].entries()) {
      const offset = fig.world(name).x - fig.world('Hips').x;
      if (previous[side]<0 && offset>=0) midSwing[side].push(soleHeight(fig.bones[name],side));
      previous[side] = offset;
    }
  }
  checkSway('live',liveAngles);
  const pace = (fig.world('Hips').x-walkStart)/6;
  const cadence = midSwing.flat().length*10;
  console.log('  mid-swing sole heights (mm)',midSwing.map(list => list.map(h=>Math.round(h*1000)).join(', ')));
  check(midSwing.every(list => list.length >= 5 && Math.min(...list)>0.014), 'both boots clear the floor in mid-swing');
  check(cadence >= 100 && cadence <= 135 && pace>1.1 && pace<1.45,
    `relaxed walk: ${cadence} steps/min at ${pace.toFixed(2)} m/s`);
  live.steer([1,0], 'stop', 0);
  for (let i = 0; i < 9; i++) await tickLive();
  live.steer([Math.cos(Math.PI / 6), 0.5], 'stop', 0);
  for (let i = 0; i < 120; i++) await tickLive();
  const soles = ['LeftFoot','RightFoot'].map((n,i) => soleHeight(fig.bones[n],i));
  check(soles.every(h => Math.abs(h) < 0.03), 'both feet land when turning during a stop');
  delete globalThis.window;
  proc.kill();
  check(finite, 'all generated frames finite');
  const [w1, w2, jog, stop] = moved;
  check(w1.d.z > 2.0 && Math.abs(w1.d.x) < 0.5, `walk +Z goes +Z (${w1.d.x.toFixed(2)}, ${w1.d.z.toFixed(2)} m in 3 s)`);
  check(w2.d.x > 1.5 && Math.abs(w2.d.z) < 1.0, `turn, walk +X goes +X (${w2.d.x.toFixed(2)}, ${w2.d.z.toFixed(2)} m)`);
  check(jog.d.x / 3 > 2.0, `jog is faster (${(jog.d.x / 3).toFixed(2)} m/s, asked 2.6)`);
  check(stop.d.length() < 0.8, `stop comes to a halt (${stop.d.length().toFixed(2)} m in 3 s)`);
  check(lowToe > -0.05 && lowToe < 0.05, `feet on the ground (lowest toe ${lowToe.toFixed(3)} m)`);
  gens.sort((a, b) => a - b);
  console.log(`  info ${gens.length} generations, median ${gens[gens.length >> 1]} ms, max ${gens.at(-1)} ms`);
}
process.exit(failed ? 1 : 0);
