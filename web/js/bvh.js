// Minimal BVH parser. Per frame it keeps each joint's local transform (for direct playback)
// and bakes world-space joint positions (for analysis such as loop detection).
// A position channel on any joint replaces that joint's offset.
import * as THREE from 'three';

export function parseBVH(text, scale = 0.01) {
  const tokens = text.split(/\s+/).filter(Boolean);
  let p = 0;
  const next = () => tokens[p++];
  const joints = [];

  function readJoint(parent, name) {
    const j = { name, parent, offset: new THREE.Vector3(), channels: [], children: [], index: joints.length };
    joints.push(j);
    if (next() !== '{') throw new Error('BVH: expected {');
    for (;;) {
      const t = next();
      if (t === 'OFFSET') {
        j.offset.set(+next(), +next(), +next());
      } else if (t === 'CHANNELS') {
        const n = +next();
        for (let i = 0; i < n; i++) j.channels.push(next());
      } else if (t === 'JOINT') {
        j.children.push(readJoint(j, next()));
      } else if (t === 'End') {
        next(); // Site
        next(); // {
        while (next() !== '}') { /* skip end-site offset */ }
      } else if (t === '}') {
        return j;
      } else {
        throw new Error('BVH: unexpected token ' + t);
      }
    }
  }

  if (next() !== 'HIERARCHY') throw new Error('BVH: no HIERARCHY');
  next(); // ROOT
  readJoint(null, next());
  if (next() !== 'MOTION') throw new Error('BVH: no MOTION');
  next(); const frameCount = +next();
  next(); next(); const frameTime = +next();

  const J = joints.length;
  const world = new Float32Array(frameCount * J * 3);
  const localPos = new Float32Array(frameCount * J * 3);  // meters
  const localQuat = new Float32Array(frameCount * J * 4); // x y z w
  const q = new THREE.Quaternion();
  const mats = joints.map(() => new THREE.Matrix4());
  const local = new THREE.Matrix4();
  const rot = new THREE.Matrix4();
  const tmp = new THREE.Matrix4();
  const v = new THREE.Vector3();
  const axis = { X: new THREE.Vector3(1, 0, 0), Y: new THREE.Vector3(0, 1, 0), Z: new THREE.Vector3(0, 0, 1) };

  for (let f = 0; f < frameCount; f++) {
    for (const j of joints) {
      const pos = j.offset.clone();
      rot.identity();
      for (const ch of j.channels) {
        const val = +next();
        if (ch.endsWith('position')) {
          pos[ch[0].toLowerCase()] = val; // position channel replaces the offset
        } else {
          rot.multiply(tmp.makeRotationAxis(axis[ch[0]], THREE.MathUtils.degToRad(val)));
        }
      }
      local.makeTranslation(pos.x, pos.y, pos.z).multiply(rot);
      q.setFromRotationMatrix(rot);
      const k = f * J + j.index;
      localQuat.set([q.x, q.y, q.z, q.w], k * 4);
      localPos.set([pos.x * scale, pos.y * scale, pos.z * scale], k * 3);
      if (j.parent) mats[j.index].multiplyMatrices(mats[j.parent.index], local);
      else mats[j.index].copy(local);
      v.setFromMatrixPosition(mats[j.index]).multiplyScalar(scale);
      world.set([v.x, v.y, v.z], (f * J + j.index) * 3);
    }
  }

  const index = Object.fromEntries(joints.map((j) => [j.name, j.index]));
  return { joints, index, frameCount, frameTime, world, localPos, localQuat, scale };
}

// Position of a joint at fractional frame `t` (linear interpolation).
export function jointAt(bvh, name, t, out) {
  const J = bvh.joints.length;
  const ji = bvh.index[name];
  const f0 = Math.max(0, Math.min(bvh.frameCount - 1, Math.floor(t)));
  const f1 = Math.min(bvh.frameCount - 1, f0 + 1);
  const a = t - f0;
  const w = bvh.world;
  const i0 = (f0 * J + ji) * 3;
  const i1 = (f1 * J + ji) * 3;
  return out.set(
    w[i0] + (w[i1] - w[i0]) * a,
    w[i0 + 1] + (w[i1 + 1] - w[i0 + 1]) * a,
    w[i0 + 2] + (w[i1 + 2] - w[i0 + 2]) * a,
  );
}

// Find a pair of frames (a, b) with nearly identical pose so the walk can loop forever
// (root translation accumulates across loops).
export function findLoop(bvh, minLen = 50) {
  const names = bvh.joints.map((j) => j.name).filter((n) => n !== 'joint_Root');
  const J = bvh.joints.length;
  const hip = bvh.index.Hips;
  const N = bvh.frameCount;
  const feat = (f) => {
    const w = bvh.world;
    const hx = w[(f * J + hip) * 3], hz = w[(f * J + hip) * 3 + 2];
    const nx = w[((f + 1) * J + hip) * 3], nz = w[((f + 1) * J + hip) * 3 + 2];
    const out = [];
    for (const n of names) {
      const i = (f * J + bvh.index[n]) * 3;
      out.push(w[i] - hx, w[i + 1], w[i + 2] - hz);
    }
    out.push((nx - hx) * 10, (nz - hz) * 10);
    return out;
  };
  const feats = [];
  const speed = [];
  for (let f = 0; f < N - 1; f++) {
    feats.push(feat(f));
    const fe = feats[f];
    speed.push(Math.hypot(fe[fe.length - 2], fe[fe.length - 1]));
  }
  // ignore standing-still parts (start / end of the take)
  const sorted = [...speed].sort((x, y) => x - y);
  const cruise = sorted[Math.floor(sorted.length * 0.7)];
  const moving = (f) => speed[f] > cruise * 0.75;
  let best = { a: 0, b: N - 2, err: Infinity };
  for (let a = 5; a < N - 1 - minLen; a++) {
    if (!moving(a)) continue;
    for (let b = a + minLen; b < N - 2; b++) {
      if (!moving(b)) continue;
      // every frame of the loop must be walking
      let ok = true;
      for (let f = a; f <= b; f += 3) if (speed[f] < cruise * 0.5) { ok = false; break; }
      if (!ok) continue;
      let e = 0;
      const fa = feats[a], fb = feats[b];
      for (let k = 0; k < fa.length; k++) e += (fa[k] - fb[k]) ** 2;
      // prefer longer loops slightly
      e = e / (1 + 0.002 * (b - a));
      if (e < best.err) best = { a, b, err: e };
    }
  }
  return best;
}
