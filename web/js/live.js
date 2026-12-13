// Live motion: frames generated on request by the MotionBricks engine process (engine_mlx/, MLX; or engine/, Rust),
// reached through the Electron preload bridge (window.engine). Frames arrive at 30 Hz in batches and
// are played with interpolation; a few frames are kept ahead so playback never waits for generation.

import { WalkMotion, walkRate } from './walk.js';

const LOW_WATER = 6;   // request more when fewer frames than this are queued
const BATCH = 4;       // frames per request (4 = 133 ms of motion)

export const liveAvailable = () => typeof window.engine?.start === 'function';

export class LiveMotion {
  constructor(fig) {
    this.fig = fig;
    this.walk = new WalkMotion();
    this.fps = 30;
    this.queue = [];       // Float32Array per frame, in fig.list order: root xyz, then xyzw per joint
    this.phase = 0;        // position between queue[0] and queue[1], in frames
    this.pending = false;  // a step request is in flight
    this.expect = 0;       // engine frame number of the next batch (stale batches are dropped)
    this.genMs = [];       // recent generation times
    this.control = { dir: [0, 1], gait: 'stop', speed: 0 };
    this.sent = null;
    this.starved = 0;
    this.stopTime = 0;
    this.breathTime = 0;
    this.breathWeight = 0;
    this.rates = [];       // playback rate per action target (index = frame tag - 1); others play at 1
  }

  /** Start (or reuse) the engine and map its joints onto the figure. */
  async start() {
    if (!liveAvailable()) throw new Error('リアルタイム生成は Electron アプリでのみ使えます（./start.sh）');
    const r = await window.engine.start();
    if (!r.ok) throw new Error(r.error);
    const ready = JSON.parse(r.ready);
    this.fps = ready.fps;
    this.loadMs = ready.load_ms;
    this.vaults = ready.vaults === true;
    const index = new Map(this.fig.list.map((b, i) => [b.name, i]));
    this.map = ready.joints.map((n) => {
      if (!index.has(n)) throw new Error(`engine joint ${n} is not in the figure`);
      return index.get(n);
    });
    if (this.map.length !== this.fig.list.length) throw new Error('engine and figure skeletons differ');
    if (!LiveMotion.listening) {
      window.engine.onLine((line) => LiveMotion.current?.onLine(line));
      LiveMotion.listening = true;
    }
    LiveMotion.current = this;
    this.reset();
  }

  reset() {
    this.walk.reset();
    this.control = { dir: [0, 1], gait: 'stop', speed: 0 };
    this.stopTime = 2; // the engine starts in a planted stance
    this.breathTime = this.breathWeight = 0;
    this.actionStarted = false;
    this.actionName = null;
    this.queue.length = 0;
    this.phase = 0;
    this.pending = false;
    this.expect = 0;
    this.sent = null;
    window.engine.send({ cmd: 'reset' });
    this.sendControl(true);
    this.request();
  }

  onLine(line) {
    const m = JSON.parse(line);
    if (m.type === 'error') { console.error('[engine]', m.message); this.actionName = null; this.pending = false; return; }
    if (m.type !== 'frames') return;
    this.pending = false;
    if (m.frame !== this.expect) return; // from before a reset
    this.expect += m.n;
    for (const g of m.gens) { this.genMs.push(g); if (this.genMs.length > 30) this.genMs.shift(); }
    const J = this.map.length, stride = 3 + 4 * J, d = m.data;
    for (let f = 0; f < m.n; f++) {
      const o = f * stride, out = new Float32Array(stride);
      out[0] = d[o]; out[1] = d[o + 1]; out[2] = d[o + 2];
      for (let k = 0; k < J; k++) {
        const s = o + 3 + 4 * k, t = 3 + 4 * this.map[k];
        out[t] = d[s]; out[t + 1] = d[s + 1]; out[t + 2] = d[s + 2]; out[t + 3] = d[s + 3];
      }
      out.tag = m.tags?.[f] ?? 0; // what this frame was generated toward (0: steering)
      out.walkRate = out.tag ? 0 : this.requestedWalkRate;
      this.queue.push(out);
    }
  }

  request() {
    if (this.pending || this.queue.length >= LOW_WATER) return;
    this.pending = true;
    const c = this.control;
    this.requestedWalkRate = c.gait === 'walk' ? walkRate(c.speed) : 0;
    window.engine.send({ cmd: 'step', n: BATCH });
  }

  /** dir: ground direction [x, z] in the viewer's world; gait: walk | jog | stop. */
  steer(dir, gait, speed) {
    const c = this.control;
    if (dir) { const l = Math.hypot(dir[0], dir[1]); if (l > 1e-6) c.dir = [dir[0] / l, dir[1] / l]; }
    c.gait = gait;
    c.speed = speed;
    this.sendControl(false);
  }

  sendControl(force) {
    const c = this.control, s = this.sent;
    const turned = s && (c.dir[0] * s.dir[0] + c.dir[1] * s.dir[1]) < Math.cos((3 * Math.PI) / 180);
    if (!force && s && !turned && s.gait === c.gait && Math.abs(s.speed - c.speed) < 0.05) return;
    if (s) this.stopTime = 0; // includes turns in place
    const speed = c.gait === 'walk' ? c.speed / walkRate(c.speed) : c.speed;
    window.engine.send({ cmd: 'control', dir: c.dir, gait: c.gait, speed });
    this.sent = { dir: [...c.dir], gait: c.gait, speed: c.speed };
  }

  /**
   * Move through poses and hold the last (MotionBricks generates the motion into each; afterwards
   * the steering takes over again). frames: root xyz + a quaternion per joint, in fig.list order;
   * a target can also be four such frames 1/30 s apart (a pose in motion);
   * early[i]: frames before reaching target i to move on to the next;
   * rates[i]: playback rate of the motion into target i (1 = as generated, 2 = twice as fast).
   */
  action(targets, early = [], hold = 1, rates = [], name = 'punch') {
    this.stopTime = 0;
    this.actionName = name;
    this.actionStarted = false;
    this.rates = rates;
    const J = this.map.length;
    const toEngine = (frame) => {
      const pose = new Array(3 + 4 * J);
      for (let i = 0; i < 3; i++) pose[i] = +frame[i].toFixed(4);
      for (let k = 0; k < J; k++) {
        const f = 3 + 4 * this.map[k];
        for (let c = 0; c < 4; c++) pose[3 + 4 * k + c] = +frame[f + c].toFixed(4);
      }
      return pose;
    };
    // a target is one frame (held still) or four frames 1/30 s apart (a pose in motion)
    const poses = targets.map((t) => (Array.isArray(t) ? t.map(toEngine) : toEngine(t)));
    window.engine.send({ cmd: 'action', poses, early, hold });
  }

  vault(origin, dir, height, half) {
    this.stopTime = 0;
    this.actionName = 'climb';
    this.actionStarted = false;
    this.rates = [];
    window.engine.send({cmd: 'vault', origin, dir, height, half, speed: this.control.speed});
  }

  ready() { return this.queue.length >= 2; }

  /** Advance playback by dt seconds and pose the figure. */
  advance(dt) {
    this.request();
    if (!this.ready()) { this.starved++; return false; }
    // frames generated toward an action target may play faster (a strike: see action())
    const tag = this.queue[0].tag;
    // Wait for the tagged frames to actually play, including the lookahead queue.
    if (tag) this.actionStarted = true;
    else if (this.actionStarted) this.actionName = null;
    const rate = tag > 0 && tag <= this.rates.length ? this.rates[tag - 1] : (this.queue[0].walkRate || 1);
    // Finish the stopping step (including queued frames), then ease playback
    // to rest. Holding the queue also keeps the engine near the displayed pose.
    const stopping = this.control.gait === 'stop' && !this.actionName && !tag;
    this.stopTime = stopping ? this.stopTime + dt : 0;
    const settle = Math.min(1, Math.max(0, (this.stopTime - 1.15) / 0.45));
    const rest = settle * settle * (3 - 2 * settle);
    this.breathWeight = Math.max(rest, this.breathWeight - dt * 5);
    this.breathTime = this.breathWeight > 0 ? this.breathTime + dt : 0;
    this.phase += dt * this.fps * rate * (1 - rest);
    while (this.phase >= 1 && this.queue.length > 2) { this.queue.shift(); this.phase -= 1; }
    if (this.phase > 1) { this.phase = 1; this.starved++; } // waiting for the engine: hold the last frame
    this.pose(dt);
    this.request();
    return true;
  }

  pose(dt = 0) {
    if (!this.ready()) return;
    this.fig.setFrames(this.queue[0], this.queue[1], this.phase);
    this.walk.apply(this.fig, dt, !!this.queue[0].walkRate);
    if (!this.breathWeight) return;
    // Local Z bends the SOMA spine. Counter-rotate the neck to steady the gaze.
    const cycle = this.breathTime * 2 * Math.PI / 4.4;
    const breath = this.breathWeight * (Math.sin(cycle) + 0.08 * Math.sin(2 * cycle));
    const { Spine2, Chest, Neck1 } = this.fig.bones;
    Spine2.rotateZ(-0.004 * breath);
    Chest.rotateZ(-0.005 * breath);
    Neck1.rotateZ(0.008 * breath);
    Spine2.updateMatrixWorld(true);
  }

  stats() {
    const g = [...this.genMs].sort((a, b) => a - b);
    const med = g.length ? g[g.length >> 1] : 0;
    return `生成 ${med.toFixed(1)} ms/回 | 先読み ${this.queue.length} フレーム`;
  }
}
