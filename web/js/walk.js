import * as THREE from 'three';
import { rotateWorld, twoBone } from './poseIK.js';

// Ask for a longer stride, then play it at a relaxed cadence. Taper the
// change near the top of the walk slider to keep the target below a jog.
export function walkRate(speed) {
  return Math.max(0.81, speed / 1.95);
}

// SOMA's ankle is about 63 mm above the ground in the planted pose.
// Feet have mirrored local frames. Use the same sole for rendering and IK.
export const sole = [[-63,54,115,60],[-58,60,128,65],[-43,60,136,67]];
export function bootPoint(out, sign, x, y, z) {
  return out.set(sign*(0.944*z-0.33*y), sign*(-0.33*z-0.944*y), x);
}

const sides = ['Left','Right'];
const soleSamples = sides.map((_,i) => sole.flatMap(([y,w,d,z]) =>
  Array.from({length:16}, (_,j) => {
    const angle = j*Math.PI/8;
    return bootPoint(new THREE.Vector3(), i ? -1 : 1, w*Math.sin(angle),y,z+d*Math.cos(angle)).multiplyScalar(0.001);
  })));

export function soleHeight(foot, side) {
  const m = foot.matrixWorld.elements;
  let low = Infinity;
  for (const p of soleSamples[side]) low = Math.min(low,m[1]*p.x+m[5]*p.y+m[9]*p.z+m[13]);
  return low;
}

// Run once per sampled walk pose. Detect swing from the unmodified ankle
// velocity, so a planted foot stays planted even when the pelvis passes it.
export class WalkMotion {
  constructor() {
    this.previous = sides.map(() => new THREE.Vector3());
    this.reset();
  }

  reset() {
    this.neckBlend = 0;
    this.started = false;
    this.swing = [0,0];
  }

  // Neutral_walk_forward_002 leans right by ~6.7 degrees at the neck
  // and ~5.8 at the head. Remove only this constant offset in shoulder
  // space, leaving the original step-to-step sway, pitch and turns intact.
  alignNeck(fig, dt, walking) {
    this.neckBlend = THREE.MathUtils.clamp(this.neckBlend + (walking ? dt / 0.65 : -dt / 0.4), 0, 1);
    if (!this.neckBlend) return;
    const weight = THREE.MathUtils.smoothstep(this.neckBlend, 0, 1);
    const across = fig.world('LeftArm').sub(fig.world('RightArm'));
    const forward = new THREE.Vector3(-across.z, 0, across.x).normalize();
    const correction = new THREE.Quaternion();
    const angle = THREE.MathUtils.degToRad(weight);
    rotateWorld(fig.bones.Neck1, correction.setFromAxisAngle(forward, -6.7 * angle));
    rotateWorld(fig.bones.Head, correction.setFromAxisAngle(forward, 0.9 * angle));
  }

  apply(fig, dt, walking = true) {
    this.alignNeck(fig, dt, walking);
    if (!walking) {
      this.started = false;
      this.swing.fill(0);
      return;
    }
    if (dt <= 0) return;
    const { fwd, lat } = fig.bodyFrame();
    const bones = fig.bones;
    for (let i=0; i<2; i++) {
      const name = sides[i];
      const foot = bones[name+'Foot'], shin = bones[name+'Shin'], thigh = bones[name+'Leg'];
      const ankle = fig.world(foot.name);
      const speed = this.started ? ankle.clone().sub(this.previous[i]).dot(fwd)/dt : 0;
      this.previous[i].copy(ankle);
      const target = THREE.MathUtils.smoothstep(speed, 0.45, 2.6);
      this.swing[i] = THREE.MathUtils.lerp(this.swing[i],target,1-Math.exp(-dt/0.032));
      const swing = this.swing[i];
      if (swing < 0.005) continue;

      // Dorsiflex as the foot passes the supporting leg, then let the heel land.
      const height = soleHeight(foot,i);
      const offset = ankle.clone().sub(fig.list[0].position).dot(fwd);
      const arc = 1 - THREE.MathUtils.smoothstep(Math.abs(offset),0.025,0.33);
      const lift = Math.min(0.055,Math.max(0,0.036*arc-height))*swing;
      if (!lift) continue;
      const toe = fig.world(name+'ToeBase').sub(ankle);
      const axis = new THREE.Vector3(toe.z,0,-toe.x).normalize();
      const flex = Math.min(0.16,lift*4.5)*THREE.MathUtils.smoothstep(-toe.y,0.05,0.10);
      if (flex) rotateWorld(foot,new THREE.Quaternion().setFromAxisAngle(axis,-flex));

      const remaining = height+lift-soleHeight(foot,i);
      if (remaining <= 0.0001) continue;
      const rotation = foot.getWorldQuaternion(new THREE.Quaternion());
      // Preserve the generated knee plane instead of snapping to a fixed bend.
      const hip = fig.world(thigh.name);
      const leg = ankle.clone().sub(hip).normalize();
      const pole = fig.world(shin.name).sub(hip);
      pole.addScaledVector(leg,-pole.dot(leg));
      if (pole.lengthSq()<0.0001) pole.copy(fwd).addScaledVector(lat,i ? -0.08 : 0.08);
      ankle.y += remaining;
      twoBone(thigh,shin,foot,ankle,pole);
      foot.quaternion.copy(shin.getWorldQuaternion(new THREE.Quaternion()).invert().multiply(rotation));
      foot.updateMatrixWorld(true);
    }
    this.started = true;
  }
}
