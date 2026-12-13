// Which motion engine to start, shared by the Electron app and scripts/test_sim.mjs.
//   CHARA_ENGINE_BACKEND=mlx (default)  engine_mlx/chara_engine.py on the MotionBricks MLX Python port
//   CHARA_ENGINE_BACKEND=rust           engine/ (Rust, Metal), built by ./start.sh --rust
//   CHARA_ENGINE=/path/to/binary        any executable speaking the same JSON lines
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.join(__dirname, '..');
const MB = path.join(ROOT, 'third_party', 'motionbricks-mlx');

function engineCommand(backend = process.env.CHARA_ENGINE_BACKEND || 'mlx') {
  const precision = process.env.CHARA_ENGINE_PRECISION || 'bfloat16';
  if (process.env.CHARA_ENGINE) {
    const cmd = process.env.CHARA_ENGINE;
    return { backend: 'custom', cmd, args: [precision], missing: fs.existsSync(cmd) ? null : `エンジンがありません: ${cmd}` };
  }
  if (backend === 'rust') {
    const cmd = path.join(MB, 'model-rs', 'target', 'release', 'chara-engine');
    return { backend, cmd, args: [precision], missing: fs.existsSync(cmd) ? null : `Rust 版エンジンが未ビルドです（./start.sh --rust）: ${cmd}` };
  }
  if (backend !== 'mlx') throw new Error(`unknown CHARA_ENGINE_BACKEND ${backend}`);
  const cmd = path.join(MB, '.venv', 'bin', 'python');
  const script = path.join(ROOT, 'engine_mlx', 'chara_engine.py');
  return { backend, cmd, args: [script, precision], missing: fs.existsSync(cmd) ? null : `MLX 版エンジンの Python 環境がありません（./start.sh で準備）: ${cmd}` };
}

module.exports = { engineCommand };
