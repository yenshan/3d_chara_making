// Repeat on simulation time, independent of OS keyboard delay and frame rate.
const interval = 0.6; // one two-foot turn in engine/src/turn.rs
const degrees = { ArrowLeft: 30, ArrowRight: -30, ArrowDown: 180 };

function rotate([x, z], key) {
  const angle = degrees[key] * Math.PI / 180;
  const c = Math.cos(angle), s = Math.sin(angle);
  return [x * c + z * s, z * c - x * s];
}

export class ArrowTurns {
  press(key, heading) {
    if (!degrees[key]) return heading;
    this.key = key === 'ArrowDown' ? null : key;
    this.remaining = interval;
    return rotate(heading, key);
  }

  release(key) {
    if (!key || this.key === key) this.key = null;
  }

  advance(heading, dt) {
    if (!heading || !this.key) return heading;
    this.remaining -= dt;
    if (this.remaining > 1e-8) return heading;
    this.remaining += interval;
    return rotate(heading, this.key);
  }
}
