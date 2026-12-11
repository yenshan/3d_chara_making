#!/usr/bin/env python3
"""Generate locomotion with NVIDIA MotionBricks (MLX port) and save it as BVH for the viewer.

Run with the MotionBricks MLX environment (see README):
    uv run --project third_party/motionbricks-mlx --package motionbricks-mlx \
        python scripts/mb_generate.py [--scenario all|walk_straight|walk_path|jog_straight] [--dtype bfloat16]

Output: web/data/mb_<scenario>.bvh  (SOMA skeleton, Y up, centimeters, 30 fps)
The generation loop follows the MotionBricks Runtime API example (locomotion_loop.py):
target poses from a sample clip are placed ahead of the character along a steering direction,
scaled to the desired speed, and generations are chained through the motion recorder.
"""
from __future__ import annotations

import argparse
import math
import time
from pathlib import Path

import numpy as np

import motionbricks_mlx as mb
from motionbricks_mlx import runtime as rt
from motionbricks_mlx.runtime import transforms as T

PROJECT = Path(__file__).resolve().parents[1]
MB_ROOT = PROJECT / "third_party" / "motionbricks-mlx"
CHECKPOINTS = MB_ROOT / "checkpoints" / "MotionBricks" / "soma"
CLIPS = MB_ROOT / "checkpoints" / "motions" / "soma" / "locomotion" / "bs_1d_linear"
WALK = CLIPS / "Neutral_walk_forward_002__A057.bvh"
JOG = CLIPS / "neutral_jog_ff_180_R_001__A534.bvh"
OUT_DIR = PROJECT / "web" / "data"

FPS = rt.MODEL_SAMPLE_RATE  # 30 Hz
LEAD_SECONDS = 1.0
TRANSITION_EARLY_BY = 4
TURN_THRESHOLD = 12.0


# ---------------------------------------------------------------- scenarios
# Each returns (direction angle in degrees on the ground, gait name, speed m/s) for a time t.
def _blend(t, t0, t1):
    return min(max((t - t0) / (t1 - t0), 0.0), 1.0)


SCENARIOS = {
    # straight walk: loops seamlessly in the viewer
    "walk_straight": dict(duration=12.0, plan=lambda t: (0.0, "walk", 1.3)),
    # walk, turn left 90 deg, walk, turn right 180 deg, walk
    "walk_path": dict(duration=20.0, plan=lambda t: (
        90.0 * _blend(t, 3.0, 5.0) - 180.0 * _blend(t, 9.0, 12.0), "walk", 1.3)),
    # walk -> jog -> walk on a straight line
    "jog_straight": dict(duration=14.0, plan=lambda t: (
        0.0, "jog" if 4.0 <= t < 10.0 else "walk", 2.6 if 4.0 <= t < 10.0 else 1.3)),
}


def canonical_target(clip, model_to_runtime, sample_time, speed):
    """Four clip poses starting at sample_time, moved to the origin facing +X, scaled to speed."""
    def window(offset):
        off = T.transform_mul(offset, model_to_runtime) if offset is not None else model_to_runtime
        return np.stack([clip.sample(sample_time + i / FPS, root_offset=off) for i in range(rt.MODEL_POSES_PER_TOKEN)])

    roots = window(None)[:, 0, :3]
    d = roots[-1, :2] - roots[0, :2]
    heading = math.atan2(d[1], d[0])
    origin = T.transform([roots[0, 0], roots[0, 1], 0.0], T.quat_from_axis_angle([0.0, 0.0, 1.0], np.float32(heading)))
    poses = window(T.transform_inverse(origin))
    rt.adjust_target_pose_speed(poses, speed)
    return poses


def generate(scenario: str, dtype: str):
    cfg = SCENARIOS[scenario]
    skeleton = rt.load_skeleton_from_bvh(WALK, remove_root=True)
    to_runtime = rt.model_to_runtime("soma")  # Y-up model space -> Z-up world (as in the examples)
    clips = {"walk": rt.load_bvh(WALK, skeleton), "jog": rt.load_bvh(JOG, skeleton)}
    sample_time = {"walk": 1.8, "jog": 1.8}
    frames, timings = [], []
    with rt.MotionBricksSOMAEngine.from_checkpoints(str(CHECKPOINTS), dtype=dtype, model_to_runtime=to_runtime) as engine:
        player = rt.GeneratedMotionPlayer(engine, skeleton)
        settings = rt.TargetPoseInferenceParams(transition_early_by_frames=TRANSITION_EARLY_BY, num_poses_to_use=4)
        targets = {}

        def target_for(gait, speed):
            key = (gait, round(speed, 2))
            if key not in targets:
                targets[key] = canonical_target(clips[gait], to_runtime, sample_time[gait], speed)
            return targets[key]

        _, gait0, speed0 = cfg["plan"](0.0)
        current = target_for(gait0, speed0)[rt.MODEL_POSES_PER_TOKEN - 1].copy()
        player.seed_history_from_pose(current)
        contacts = np.zeros(4, np.float32)
        last = None  # (direction, gait)
        dt = 1.0 / FPS
        for step in range(round(cfg["duration"] * FPS)):
            t = step * dt
            ang, gait, speed = cfg["plan"](t)
            direction = np.array([math.cos(math.radians(ang)), math.sin(math.radians(ang)), 0.0], np.float32)
            position = current[0, :3] * np.array([1, 1, 0], np.float32)
            turned = last is not None and math.degrees(math.acos(min(max(float(direction @ last[0]), -1.0), 1.0))) > TURN_THRESHOLD
            if last is None or turned or gait != last[1] or player.time_to_transition <= dt:
                ground = position + direction * speed * LEAD_SECONDS
                t0 = time.perf_counter()
                player.generate(rt.place_target_poses(ground, direction, target_for(gait, speed)), settings)
                timings.append(time.perf_counter() - t0)
                last = (direction, gait)
            player.sample(dt, current, contacts)
            player.record_pose(dt, current)
            frames.append(current.copy())
    frames = np.stack(frames)  # [F, J, 7] local transforms, root in Z-up world
    # back to Y-up (BVH / model space): only the root has a parent frame to change
    inv = T.transform_inverse(to_runtime)
    frames[:, 0] = T.transform_mul(inv, frames[:, 0])
    warm = timings[1:] or timings
    print(f"{scenario}: {len(frames)} frames, {len(timings)} generations, "
          f"first {timings[0]*1e3:.0f} ms (compile), then median {np.median(warm)*1e3:.1f} ms")
    return skeleton, frames


# ---------------------------------------------------------------- BVH export
def quat_xyzw_to_matrix(q):
    x, y, z, w = q[..., 0], q[..., 1], q[..., 2], q[..., 3]
    return np.stack([
        1 - 2 * (y * y + z * z), 2 * (x * y - z * w), 2 * (x * z + y * w),
        2 * (x * y + z * w), 1 - 2 * (x * x + z * z), 2 * (y * z - x * w),
        2 * (x * z - y * w), 2 * (y * z + x * w), 1 - 2 * (x * x + y * y),
    ], axis=-1).reshape(*q.shape[:-1], 3, 3)


def matrix_to_euler_zyx_deg(R):
    """R = Rz(a) @ Ry(b) @ Rx(c)  ->  (a, b, c) in degrees, matching channels 'Zrotation Yrotation Xrotation'."""
    b = np.arcsin(np.clip(-R[..., 2, 0], -1.0, 1.0))
    a = np.arctan2(R[..., 1, 0], R[..., 0, 0])
    c = np.arctan2(R[..., 2, 1], R[..., 2, 2])
    return np.degrees(np.stack([a, b, c], axis=-1))


def write_bvh(path: Path, skeleton, frames):
    names = skeleton.joint_names
    parents = list(skeleton.parent_indices)
    ref = skeleton.reference_local_transforms
    children = {i: [] for i in range(len(names))}
    for i, p in enumerate(parents):
        if p >= 0:
            children[p].append(i)
    order = []
    lines = ["HIERARCHY"]

    def emit(i, depth):
        pad = "  " * depth
        off = ref[i, :3] * 100.0
        lines.append(f"{pad}{'ROOT' if parents[i] < 0 else 'JOINT'} {names[i]}")
        lines.append(f"{pad}{{")
        lines.append(f"{pad}  OFFSET {off[0]:.6f} {off[1]:.6f} {off[2]:.6f}")
        ch = "CHANNELS 6 Xposition Yposition Zposition Zrotation Yrotation Xrotation" if parents[i] < 0 \
            else "CHANNELS 3 Zrotation Yrotation Xrotation"
        lines.append(f"{pad}  {ch}")
        order.append(i)
        for c in children[i]:
            emit(c, depth + 1)
        if not children[i]:
            lines.extend([f"{pad}  End Site", f"{pad}  {{", f"{pad}    OFFSET 0 0 0", f"{pad}  }}"])
        lines.append(f"{pad}}}")

    emit(0, 0)
    euler = matrix_to_euler_zyx_deg(quat_xyzw_to_matrix(frames[..., 3:7]))  # [F, J, 3]
    lines += ["MOTION", f"Frames: {len(frames)}", f"Frame Time: {1.0 / FPS:.8f}"]
    for f in range(len(frames)):
        vals = []
        for i in order:
            if parents[i] < 0:
                vals += list(frames[f, i, :3] * 100.0)
            vals += list(euler[f, i])
        lines.append(" ".join(f"{v:.5f}" for v in vals))
    path.write_text("\n".join(lines) + "\n")


def check_roundtrip(path: Path, skeleton, frames):
    """Reload the BVH with MotionBricks' own loader and compare world joint positions."""
    clip = rt.load_bvh(path, skeleton)
    parents = np.asarray(skeleton.parent_indices)
    err = 0.0
    for f in range(0, len(frames), 7):
        a = T.compute_world_poses(frames[f], parents)[:, :3]
        b = T.compute_world_poses(clip.sample(f / FPS), parents)[:, :3]
        err = max(err, float(np.abs(a - b).max()))
    return err


def main():
    ap = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    ap.add_argument("--scenario", default="all", choices=["all", *SCENARIOS])
    ap.add_argument("--dtype", default="bfloat16", choices=["float32", "float16", "bfloat16"])
    args = ap.parse_args()
    OUT_DIR.mkdir(parents=True, exist_ok=True)
    for name in (SCENARIOS if args.scenario == "all" else [args.scenario]):
        skeleton, frames = generate(name, args.dtype)
        out = OUT_DIR / f"mb_{name}.bvh"
        write_bvh(out, skeleton, frames)
        err = check_roundtrip(out, skeleton, frames)
        root = frames[:, 0, :3]
        print(f"  wrote {out.relative_to(PROJECT)}  ({out.stat().st_size/1e6:.1f} MB), round-trip max error {err*1000:.3f} mm, "
              f"root travel x {root[-1,0]-root[0,0]:.2f} z {root[-1,2]-root[0,2]:.2f} m, hips y {root[:,1].min():.2f}-{root[:,1].max():.2f} m")


if __name__ == "__main__":
    main()
