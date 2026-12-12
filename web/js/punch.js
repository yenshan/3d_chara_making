// Right jab layered on top of the playing motion (generated or BVH). MotionBricks has no punch
// clip and drives only 30 joints, so the punch is procedural: after the body is posed each frame,
// the chest twists and the right upper arm / forearm are aimed through guard -> extended -> guard,
// blended in and out over the playing pose. The fingers curl into a fist while it lasts.
import * as THREE from 'three';
import { SOMA } from './stickman.js';

const DURATION = 0.5; // s
const smooth = (a, b, t) => { const x = Math.min(1, Math.max(0, (t - a) / (b - a))); return x * x * (3 - 2 * x); };
// weight of the overlay (0 = playing pose, 1 = punch pose) and progress guard (0) -> extended (1)
const weight = (t) => smooth(0, 0.08, t) * (1 - smooth(0.36, DURATION, t));
const reach = (t) => smooth(0.06, 0.16, t) * (1 - smooth(0.24, 0.38, t));

const FINGERS = ['Index', 'Middle', 'Ring', 'Pinky'];

const _p = new THREE.Vector3(), _c = new THREE.Vector3(), _d = new THREE.Vector3(), _a = new THREE.Vector3();
const _q = new THREE.Quaternion(), _qw = new THREE.Quaternion(), _qp = new THREE.Quaternion(), _id = new THREE.Quaternion();

/** Rotate `bone` (in world space, by weight w of the full rotation `delta`), keeping its parent. */
function rotateWorld(bone, delta, w) {
  _q.copy(_id).slerp(delta, w);
  bone.getWorldQuaternion(_qw);
  bone.parent.getWorldQuaternion(_qp);
  bone.quaternion.copy(_qp.invert().multiply(_q.multiply(_qw)));
  bone.updateMatrixWorld(true);
}

/** Turn `bone` so that the direction to `child` points along `target` (weight w). */
function aim(bone, child, target, w) {
  bone.getWorldPosition(_p);
  child.getWorldPosition(_c);
  _d.subVectors(_c, _p).normalize();
  rotateWorld(bone, new THREE.Quaternion().setFromUnitVectors(_d, target), w);
}

export class Punch {
  constructor(fig) {
    this.fig = fig;
    this.t = null; // time into the punch, null when idle
    const b = fig.bones;
    this.chest = b[SOMA.chest];
    this.arm = b[SOMA.shoulderR];
    this.fore = b[SOMA.elbowR];
    this.hand = b[SOMA.wristR];
    // finger joints 1..3 (the segments that bend), as [joint, joint, joint] per finger
    this.fingers = FINGERS.map((f) => [1, 2, 3].map((i) => b[`RightHand${f}${i}`]).filter(Boolean));
    this.thumb = [2, 3].map((i) => b[`RightHandThumb${i}`]).filter(Boolean);
    this.index1 = b.RightHandIndex1;
    this.pinky1 = b.RightHandPinky1;
  }

  /** Start a jab; a new press near the end of one chains the next. */
  trigger() {
    if (this.t === null || this.t > 0.3) this.t = 0;
  }

  get active() { return this.t !== null; }

  /**
   * Advance by dt seconds and pose the arm over the current body pose. `posed` = false when the
   * body was not re-posed this step (it still holds the punch from the last one): only the clock runs.
   */
  apply(dt, posed = true) {
    if (this.t === null) return;
    this.t += dt;
    if (this.t >= DURATION) { this.t = null; return; }
    if (!posed) return;
    const w = weight(this.t), s = reach(this.t);
    if (w < 1e-3) return;
    const { up, lat: left, fwd } = this.fig.bodyFrame();
    const right = left.clone().negate();

    // the right shoulder comes forward with the punch
    rotateWorld(this.chest, new THREE.Quaternion().setFromAxisAngle(up, THREE.MathUtils.degToRad(16) * s), w);

    // guard: elbow down and tucked, fist in front of the chin; extended: straight ahead at shoulder height
    const guardUpper = new THREE.Vector3().addScaledVector(up, -0.8).addScaledVector(fwd, 0.4).addScaledVector(right, 0.12).normalize();
    const guardFore = new THREE.Vector3().addScaledVector(up, 0.75).addScaledVector(fwd, 0.55).addScaledVector(left, 0.3).normalize();
    const extended = new THREE.Vector3().addScaledVector(fwd, 1).addScaledVector(left, 0.1).addScaledVector(up, 0.02).normalize();
    aim(this.arm, this.fore, guardUpper.lerp(extended, s).normalize(), w);
    aim(this.fore, this.hand, guardFore.lerp(extended, s).normalize(), w);

    // fist: bend each finger joint about the hand's knuckle line (index -> pinky)
    if (this.index1 && this.pinky1) {
      this.index1.getWorldPosition(_a);
      this.pinky1.getWorldPosition(_c);
      _a.sub(_c).normalize();
      const bend = new THREE.Quaternion().setFromAxisAngle(_a, THREE.MathUtils.degToRad(75));
      for (const finger of this.fingers) for (const j of finger) rotateWorld(j, bend, w);
      const thumbBend = new THREE.Quaternion().setFromAxisAngle(_a, THREE.MathUtils.degToRad(35));
      for (const j of this.thumb) rotateWorld(j, thumbBend, w);
    }
  }
}
