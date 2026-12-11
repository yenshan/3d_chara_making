// Small position-based cloth solver (XPBD distance constraints, sub-stepping,
// tapered-capsule body collision, friction, pinned particles that follow bones).
import * as THREE from 'three';

export class Cloth {
  /**
   * @param {Float32Array} pos  initial positions (world)
   * @param {number[]} tris     triangle indices for rendering
   * @param {object} opt        { cols, rows, wrap, stretch, shear, bend, damping, thickness, friction }
   */
  constructor(pos, tris, opt) {
    this.n = pos.length / 3;
    this.x = new Float32Array(pos);
    this.prev = new Float32Array(pos);
    this.w = new Float32Array(this.n).fill(1);
    this.opt = Object.assign({ stretch: 0, shear: 2e-6, bend: 2e-4, drag: 0.8, thickness: 0.012, friction: 0.3 }, opt);
    this.cons = [];            // [i, j, rest, compliance]
    this.pins = [];            // { i, bone, local }
    this._buildGrid(opt.cols, opt.rows, opt.wrap);
    const C = this.cons.length;
    this.ci = new Uint32Array(C); this.cj = new Uint32Array(C);
    this.crest = new Float32Array(C); this.ccomp = new Float32Array(C);
    this.cons.forEach(([i, j, r, k], c) => { this.ci[c] = i; this.cj[c] = j; this.crest[c] = r; this.ccomp[c] = k; });

    this.geometry = new THREE.BufferGeometry();
    this.geometry.setAttribute('position', new THREE.BufferAttribute(this.x, 3));
    this.geometry.setIndex(tris);
    this.geometry.computeVertexNormals();
  }

  _id(c, r) { return r * this.opt.cols + c; }

  _buildGrid(cols, rows, wrap) {
    const add = (a, b, k) => {
      const ax = a * 3, bx = b * 3;
      const d = Math.hypot(this.x[ax] - this.x[bx], this.x[ax + 1] - this.x[bx + 1], this.x[ax + 2] - this.x[bx + 2]);
      this.cons.push([a, b, d, k]);
    };
    const cw = (c) => (wrap ? (c + cols) % cols : c);
    const ok = (c) => wrap || (c >= 0 && c < cols);
    const { stretch, shear, bend } = this.opt;
    for (let r = 0; r < rows; r++) {
      for (let c = 0; c < cols; c++) {
        const i = this._id(c, r);
        if (ok(c + 1)) add(i, this._id(cw(c + 1), r), stretch);
        if (r + 1 < rows) add(i, this._id(c, r + 1), stretch);
        if (r + 1 < rows && ok(c + 1)) add(i, this._id(cw(c + 1), r + 1), shear);
        if (r + 1 < rows && ok(c - 1)) add(i, this._id(cw(c - 1), r + 1), shear);
        if (ok(c + 2)) add(i, this._id(cw(c + 2), r), bend);
        if (r + 2 < rows) add(i, this._id(c, r + 2), bend);
      }
    }
  }

  // pin particle i to a bone: it will follow the bone rigidly
  pin(i, bone) {
    bone.updateWorldMatrix(true, false);
    const inv = bone.matrixWorld.clone().invert();
    const local = new THREE.Vector3(this.x[i * 3], this.x[i * 3 + 1], this.x[i * 3 + 2]).applyMatrix4(inv);
    this.w[i] = 0;
    this.pins.push({ i, bone, local, from: new THREE.Vector3(), to: new THREE.Vector3() });
  }

  translate(d) {
    for (let i = 0; i < this.n; i++) {
      this.x[i * 3] += d.x; this.x[i * 3 + 1] += d.y; this.x[i * 3 + 2] += d.z;
      this.prev[i * 3] += d.x; this.prev[i * 3 + 1] += d.y; this.prev[i * 3 + 2] += d.z;
    }
  }

  /**
   * Advance one frame.
   * @param {number} dt frame time
   * @param {Array} capsules [{a0,b0,a1,b1,r0,r1}] endpoints at frame start (a0,b0) and end (a1,b1)
   * @param {THREE.Vector3} wind
   */
  step(dt, capsules, wind, substeps = 16) {
    const { x, prev, w } = this;
    const h = dt / substeps;
    const g = -9.81 * h * h;
    // air drag in 1/s (velocity lost per second); must be per substep, not a fixed factor
    const damp = Math.max(0, 1 - this.opt.drag * h);
    const wx = (wind?.x ?? 0) * h * h, wy = (wind?.y ?? 0) * h * h, wz = (wind?.z ?? 0) * h * h;
    for (const p of this.pins) {
      p.from.set(x[p.i * 3], x[p.i * 3 + 1], x[p.i * 3 + 2]);
      p.to.copy(p.local).applyMatrix4(p.bone.matrixWorld);
    }
    const A = new THREE.Vector3(), B = new THREE.Vector3();
    const C = this.ci.length;
    for (let s = 1; s <= substeps; s++) {
      const t = s / substeps;
      // integrate
      for (let i = 0; i < this.n; i++) {
        if (w[i] === 0) continue;
        const k = i * 3;
        for (let a = 0; a < 3; a++) {
          const v = (x[k + a] - prev[k + a]) * damp;
          prev[k + a] = x[k + a];
          x[k + a] += v;
        }
        x[k] += wx; x[k + 1] += g + wy; x[k + 2] += wz;
      }
      // pinned
      for (const p of this.pins) {
        const k = p.i * 3;
        prev[k] = x[k]; prev[k + 1] = x[k + 1]; prev[k + 2] = x[k + 2];
        x[k] = p.from.x + (p.to.x - p.from.x) * t;
        x[k + 1] = p.from.y + (p.to.y - p.from.y) * t;
        x[k + 2] = p.from.z + (p.to.z - p.from.z) * t;
      }
      // distance constraints (XPBD, one iteration per substep)
      const ih2 = 1 / (h * h);
      for (let c = 0; c < C; c++) {
        const i = this.ci[c], j = this.cj[c];
        const wi = w[i], wj = w[j];
        const ws = wi + wj;
        if (ws === 0) continue;
        const ki = i * 3, kj = j * 3;
        const dx = x[ki] - x[kj], dy = x[ki + 1] - x[kj + 1], dz = x[ki + 2] - x[kj + 2];
        const d = Math.sqrt(dx * dx + dy * dy + dz * dz);
        if (d < 1e-9) continue;
        const Cv = d - this.crest[c];
        const lam = -Cv / (ws + this.ccomp[c] * ih2);
        const sx = (dx / d) * lam, sy = (dy / d) * lam, sz = (dz / d) * lam;
        x[ki] += sx * wi; x[ki + 1] += sy * wi; x[ki + 2] += sz * wi;
        x[kj] -= sx * wj; x[kj + 1] -= sy * wj; x[kj + 2] -= sz * wj;
      }
      // collisions
      const th = this.opt.thickness, fr = this.opt.friction;
      for (const cap of capsules) {
        A.lerpVectors(cap.a0, cap.a1, t);
        B.lerpVectors(cap.b0, cap.b1, t);
        const abx = B.x - A.x, aby = B.y - A.y, abz = B.z - A.z;
        const L2 = abx * abx + aby * aby + abz * abz || 1e-9;
        for (let i = 0; i < this.n; i++) {
          if (w[i] === 0) continue;
          const k = i * 3;
          const px = x[k] - A.x, py = x[k + 1] - A.y, pz = x[k + 2] - A.z;
          let u = (px * abx + py * aby + pz * abz) / L2;
          u = u < 0 ? 0 : u > 1 ? 1 : u;
          const r = cap.r0 + (cap.r1 - cap.r0) * u + th;
          const qx = px - abx * u, qy = py - aby * u, qz = pz - abz * u;
          const d2 = qx * qx + qy * qy + qz * qz;
          if (d2 >= r * r || d2 < 1e-12) continue;
          const d = Math.sqrt(d2);
          const push = (r - d) / d;
          x[k] += qx * push; x[k + 1] += qy * push; x[k + 2] += qz * push;
          // friction: remove part of tangential motion
          prev[k] += (x[k] - prev[k]) * fr;
          prev[k + 1] += (x[k + 1] - prev[k + 1]) * fr;
          prev[k + 2] += (x[k + 2] - prev[k + 2]) * fr;
        }
      }
      // ground
      for (let i = 0; i < this.n; i++) {
        const k = i * 3 + 1;
        if (x[k] < 0.003) { x[k] = 0.003; prev[k] = x[k]; }
      }
    }
    this.geometry.attributes.position.needsUpdate = true;
    this.geometry.computeVertexNormals();
  }
}

// ---------------------------------------------------------------- garment builders
function gridTris(cols, rows, wrap) {
  const tris = [];
  const cmax = wrap ? cols : cols - 1;
  for (let r = 0; r < rows - 1; r++) {
    for (let c = 0; c < cmax; c++) {
      const a = r * cols + c, b = r * cols + ((c + 1) % cols);
      const d = (r + 1) * cols + c, e = (r + 1) * cols + ((c + 1) % cols);
      tris.push(a, d, b, b, d, e);
    }
  }
  return tris;
}

// Radial contour of the body (skin vertices) at a given height, around (cx, cz).
export function bodyContour(positions, y, cx, cz, bins, band = 0.012, maxR = 0.24) {
  const r = new Float32Array(bins);
  for (let i = 0; i < positions.length; i += 3) {
    if (Math.abs(positions[i + 1] - y) > band) continue;
    const dx = positions[i] - cx, dz = positions[i + 2] - cz;
    if (dx * dx + dz * dz > maxR * maxR) continue; // ignore hands / arms
    const b = Math.floor(((Math.atan2(dx, dz) / (2 * Math.PI)) + 1) * bins) % bins;
    r[b] = Math.max(r[b], Math.hypot(dx, dz));
  }
  // fill empty bins (arms etc. excluded) by neighbours
  for (let k = 0; k < 3; k++) for (let b = 0; b < bins; b++) if (!r[b]) r[b] = Math.max(r[(b + 1) % bins], r[(b + bins - 1) % bins]);
  return r;
}

export function makeSkirt(char, opt = {}) {
  const cols = opt.cols ?? 72, rows = opt.rows ?? 22;
  const H = char.head;
  const waistY = H.spine_01.y + 0.02;
  const cx = H.pelvis.x, cz = H.pelvis.z;
  // Body cross-sections as ellipses [half width (x), half depth (z)]. With a body mesh,
  // pass opt.bodyPositions to measure the real contour instead.
  const ellipse = ([rx, rz]) => Float32Array.from({ length: cols }, (_, c) => {
    const a = (c / cols) * Math.PI * 2;
    return (rx * rz) / Math.hypot(rz * Math.sin(a), rx * Math.cos(a));
  });
  let wc, hc;
  if (opt.bodyPositions) {
    wc = bodyContour(opt.bodyPositions, waistY, cx, cz, cols);
    hc = new Float32Array(cols);
    for (let y = H.thigh_l.y - 0.1; y < waistY; y += 0.02) {
      const c = bodyContour(opt.bodyPositions, y, cx, cz, cols);
      for (let b = 0; b < cols; b++) hc[b] = Math.max(hc[b], c[b]);
    }
  } else {
    wc = ellipse(opt.waist ?? [0.13, 0.10]);
    hc = ellipse(opt.hips ?? [0.175, 0.115]);
  }
  const length = opt.length ?? 0.5, flare = opt.flare ?? 0.16;
  const pos = new Float32Array(cols * rows * 3);
  for (let r = 0; r < rows; r++) {
    const t = r / (rows - 1);
    for (let c = 0; c < cols; c++) {
      const ang = (c / cols) * Math.PI * 2;
      const top = wc[c] + 0.006;
      const hip = hc[c] + 0.02;
      const rad = Math.max(top + (hip - top) * Math.min(1, t * 3), top) + flare * t * t;
      const k = (r * cols + c) * 3;
      pos[k] = cx + Math.sin(ang) * rad;
      pos[k + 1] = waistY - length * t;
      pos[k + 2] = cz + Math.cos(ang) * rad;
    }
  }
  const cloth = new Cloth(pos, gridTris(cols, rows, true), { cols, rows, wrap: true, bend: 4e-5, shear: 1e-6, friction: 0.15 });
  for (let c = 0; c < cols; c++) cloth.pin(c, char.bones.pelvis);
  return cloth;
}

export function makeCape(char, opt = {}) {
  const cols = opt.cols ?? 26, rows = opt.rows ?? 34;
  const H = char.head;
  const neck = H.neck_01;
  const sw = Math.abs(H.upperarm_l.x - H.upperarm_r.x) / 2 + 0.03; // half shoulder width
  const length = opt.length ?? 0.95;
  const y0 = (H.neck_01.y + H.upperarm_l.y) / 2 + 0.02;
  const pos = new Float32Array(cols * rows * 3);
  for (let r = 0; r < rows; r++) {
    const t = r / (rows - 1);
    for (let c = 0; c < cols; c++) {
      const u = c / (cols - 1) * 2 - 1;           // -1..1
      const ang = u * Math.PI * 0.5;               // half ring around the back
      const rx = sw * (1 + 0.35 * t), rz = 0.13 + 0.12 * t;
      const k = (r * cols + c) * 3;
      pos[k] = neck.x + Math.sin(ang) * rx;
      pos[k + 1] = y0 - length * t;
      pos[k + 2] = neck.z - Math.cos(ang) * rz;
    }
  }
  const cloth = new Cloth(pos, gridTris(cols, rows, false), { cols, rows, wrap: false, bend: 1e-4, shear: 2e-6, friction: 0.1 });
  for (let c = 0; c < cols; c++) cloth.pin(c, char.bones.spine_03);
  return cloth;
}
