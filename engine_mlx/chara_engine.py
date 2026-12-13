#!/usr/bin/env python3
"""chara-engine (MLX): generates SOMA locomotion with NVIDIA MotionBricks on the MLX Python port.

A port of the Rust engine (engine/src): same requests and replies, one JSON object per line.
The Electron app starts it by default; `./start.sh --rust` starts the Rust engine instead.

Requests (stdin):
  {"cmd":"control","dir":[x,z],"gait":"walk"|"jog"|"stop","speed":1.3}
  {"cmd":"action","poses":[...],"early":[6,0],"hold":1}
  {"cmd":"vault","origin":[x,z],"dir":[x,z],"height":0.75,"half":0.48,"speed":1.3}
  {"cmd":"step","n":8}
  {"cmd":"reset"}
  {"cmd":"quit"}
Replies (stdout): "ready", "frames" and "error" lines; see engine/src/main.rs for the fields.
Logs go to stderr.

Run with the MotionBricks MLX environment:
  third_party/motionbricks-mlx/.venv/bin/python engine_mlx/chara_engine.py [bfloat16|float16|float32]
"""
from __future__ import annotations

import json
import math
import os
import sys
import time
from dataclasses import dataclass, replace
from pathlib import Path

import numpy as np

from motionbricks_mlx import runtime as rt
from motionbricks_mlx.runtime import transforms as T
from motionbricks_mlx.runtime.target_pose import IKPin, TargetPoseInferenceParams, solve_two_bone_ik

F = np.float32
FPS = rt.MODEL_SAMPLE_RATE  # 30 Hz
POSES = rt.MODEL_POSES_PER_TOKEN  # 4
LEAD_SECONDS = 1.0
STOP_LEAD = 0.45
TRANSITION_EARLY_BY = 4
TURN_THRESHOLD_DEG = 12.0
SPEED_THRESHOLD = 0.15
WALK = "Neutral_walk_forward_002__A057"
JOG = "neutral_jog_ff_180_R_001__A534"
# Clip time of the poses used as the moving target (any time inside the steady gait works).
TARGET_TIME = 1.8
# Token counts for moving into an action pose: 6 tokens (0.6 s) is the model's shortest motion.
ACTION_TOKENS = (6, 7)
TURN_FRAMES = 18  # 0.6 seconds at 30 Hz
UP = np.array([0.0, 0.0, 1.0], F)

MB_ROOT = Path(os.environ.get("CHARA_MB_ROOT") or Path(__file__).resolve().parents[1] / "third_party" / "motionbricks-mlx")


def log(msg: str) -> None:
    print(msg, file=sys.stderr, flush=True)


# ---------------------------------------------------------------- small math helpers (Z up)
def tf(p, q) -> np.ndarray:
    return T.transform(np.asarray(p, F), np.asarray(q, F))


mul, inverse, point, vector = T.transform_mul, T.transform_inverse, T.transform_point, T.transform_vector


def yaw_quat(angle: float) -> np.ndarray:
    return T.quat_from_axis_angle(UP, F(angle))


def smooth(t: float) -> float:
    t = min(max(t, 0.0), 1.0)
    return t * t * (3.0 - 2.0 * t)


def length(v) -> float:
    return float(np.linalg.norm(v))


def joint(skeleton, name: str) -> int:
    i = skeleton.joint_index(name)
    if i < 0:
        raise ValueError(f"missing joint {name}")
    return i


def write_chain(skeleton, pose, chain, parent, a, b, c) -> None:
    """Store the solved world transforms of a two-bone chain as local transforms."""
    pose[chain.root_index] = mul(inverse(parent), a)
    pose[chain.mid_index] = mul(inverse(a), b)
    pose[chain.tip_index] = mul(inverse(b), c)


def num(v) -> float:
    if isinstance(v, bool) or not isinstance(v, (int, float)):
        raise ValueError("expected a number")
    return float(v)


def uint(v):
    return v if isinstance(v, int) and not isinstance(v, bool) and v >= 0 else None


def params(early: int, count: int = 4, mask=IKPin.NONE, tokens=None) -> TargetPoseInferenceParams:
    return TargetPoseInferenceParams(early, count, mask, None if tokens is None else tuple(tokens))


def action_settings(early: int) -> TargetPoseInferenceParams:
    return params(early, 4, tokens=ACTION_TOKENS)


# ---------------------------------------------------------------- clips and targets
def clip_path(name: str) -> Path:
    return MB_ROOT / "checkpoints/motions/soma/locomotion/bs_1d_linear" / f"{name}.bvh"


TO_RUNTIME = rt.model_to_runtime("soma")


def window(clip, start: float, offset) -> np.ndarray:
    """Four 30 Hz clip poses from `start`, roots moved by `offset * model_to_runtime` (runtime space)."""
    o = mul(offset, TO_RUNTIME)
    return np.stack([clip.sample(start + i / FPS, root_offset=o) for i in range(POSES)])


def canonical(origin, heading: float) -> np.ndarray:
    """The transform that moves `origin` to the ground origin and turns `heading` to +X."""
    return inverse(tf([origin[0], origin[1], 0.0], yaw_quat(heading)))


def heading_of(a, b) -> float:
    return math.atan2(float(b[1] - a[1]), float(b[0] - a[0]))


def moving_target(clip, speed: float) -> np.ndarray:
    raw = window(clip, TARGET_TIME, T.IDENTITY)
    a, b = raw[0, 0, :3], raw[POSES - 1, 0, :3]
    poses = window(clip, TARGET_TIME, canonical(a, heading_of(a, b)))
    rt.adjust_target_pose_speed(poses, speed)
    return poses


def standing_target(walk) -> np.ndarray:
    raw = window(walk, TARGET_TIME, T.IDENTITY)
    heading = heading_of(raw[0, 0, :3], raw[POSES - 1, 0, :3])
    t = walk.duration - 0.3
    stand = window(walk, t, T.IDENTITY)
    return window(walk, t, canonical(stand[0, 0, :3], heading))


# ---------------------------------------------------------------- hand vaults (engine/src/vault.rs)
class Vaults:
    """The NVIDIA SOMA hand vaults: authored with +Y along the crossing and +Z up."""

    def __init__(self, skeleton) -> None:
        path = MB_ROOT / "app-rs/assets/smart_primitives/soma/jump_0_75m.smart_primitive.json"
        doc = json.loads(path.read_text())
        nodes = {}

        def targets(node, parent):
            t = node["local_transform"]
            world = mul(parent, tf(t["translation"], t["rotation_xyzw"]))
            for component in node["components"]:
                if component["type"] == "target_pose":
                    nodes[node["id"]] = (world, component)
            for child in node["children"]:
                targets(child, world)

        targets(doc["root"], T.IDENTITY)
        clips = {}
        self.sequences = []
        for seq in doc["sequences"]:
            if not str(seq.get("name", "")).startswith("OneHandedJump"):  # hand-supported vaults only
                continue
            stages = []
            for node_id in seq["node_ids"]:
                offset, c = nodes[node_id]
                file = Path(c["clip"]).name
                if file not in clips:
                    clips[file] = rt.load_bvh(MB_ROOT / "checkpoints/motions/soma/jump" / file, skeleton)
                poses = window(clips[file], num(c["sample_time_seconds"]), offset)
                settings = params(c["transition_early_by_frames"], c["num_poses_to_use"], c["ik_pin_mask"],
                                  range(c["min_tokens"], c["max_tokens"] + 1))
                stages.append((poses, settings))
            if len(stages) != 3:
                raise ValueError("expected entry, crossing and exit")
            entry = stages[0][0]
            speed = length(entry[1, 0, :3] - entry[0, 0, :3]) * FPS
            self.sequences.append((stages, speed))
        if not self.sequences:
            raise ValueError("missing jump variation")

    def place(self, pivot, height: float, speed: float):
        stages, _ = min(self.sequences, key=lambda s: abs(s[1] - speed))
        stages = [(poses.copy(), settings) for poses, settings in stages]
        # The authored jumps are over a narrow obstacle. Leave extra room
        # for the far edge and do not lower the torso to reach the hand pin.
        stages[2][0][:, 0, 1] += 0.42
        stages[1][0][:, 0, 1] += 0.08
        stages[1][0][:, 0, 2] += height - 0.84
        for poses, _ in stages:
            poses[:, 0] = mul(pivot, poses[:, 0])
        return stages


class Crossing:
    """Keeps the tucked-leg portion of the authored crossing over the full depth of the obstacle."""

    def __init__(self, skeleton, pivot, height: float, half: float, stages) -> None:
        self.pivot = pivot
        self.inverse = inverse(pivot)
        self.height = height
        self.half = half
        self.guided = [joint(skeleton, f"{side}{j}") for side in ("Left", "Right") for j in ("Leg", "Shin", "Foot", "ToeBase")]
        if height > 0.5:
            self.guided += [joint(skeleton, n) for n in ("Spine1", "Spine2", "Chest", "LeftShoulder")]
        self.fingers = [i for i, n in enumerate(skeleton.joint_names)
                        if n.startswith("LeftHand") and (n.endswith("End") or n.endswith("2"))]
        self.chains = rt.create_soma_target_pose_ik_rig(skeleton)
        self.spine = joint(skeleton, "Spine1")
        self.contact = stages[1][0].copy()

    def _along(self, p) -> float:
        return float(point(self.inverse, p)[1])

    def step_over(self, skeleton, pose) -> None:
        """Adapt the generated flat walk at playback (distances relative to the tread centre)."""
        d = self._along(pose[0, :3])
        weight = smooth((d + 1.18) / 0.36) * smooth((1.09 - d) / 0.36)
        if weight == 0.0:
            return

        def ramp(a, b):
            return smooth((d - a) / (b - a))

        h = self.height
        # The right foot bears weight until the left sole is on the box.
        # Lift the trailing boot before its toe reaches the near edge.
        up, down, stride = ramp(-0.83, -0.33), ramp(0.22, 0.73), ramp(-0.29, 0.17)
        left = (-1.04 + 0.98 * up + 1.04 * down,
                h * (ramp(-0.83, -0.57) - ramp(0.48, 0.73)) + 0.065 * (math.sin(math.pi * up) + math.sin(math.pi * down)))
        right = (-0.57 + 1.02 * stride, (h + 0.065) * (ramp(-0.32, -0.18) - ramp(0.085, 0.22)))
        world = skeleton.compute_world_transforms(pose)
        rise = 0.78 * h * ramp(-0.32, -0.04) * (1.0 - ramp(-0.03, 0.22))
        goals = []
        for c in self.chains:
            if c.pin == IKPin.LEFT_FOOT:
                side, (y, z) = 1.0, left
            elif c.pin == IKPin.RIGHT_FOOT:
                side, (y, z) = -1.0, right
            else:
                continue
            # Inverse of the mirrored boot basis in web/js/walk.js.
            q = T.quat_from_matrix(T.matrix_from_cols(T.normalize(np.array([0.0, side * 0.944, -side * 0.33], F)),
                                                      T.normalize(np.array([0.0, -side * 0.33, -side * 0.944], F)),
                                                      np.array([-1.0, 0.0, 0.0], F)))
            goal = mul(self.pivot, tf([-side * 0.095, y, z + 0.066], q))
            hip, knee = world[c.root_index, :3], world[c.mid_index, :3]
            reach = length(hip - knee) + length(knee - world[c.tip_index, :3]) - 0.005
            delta = goal[:3] - hip
            # Lower the pelvis as needed to keep the supporting knee soft.
            rise = min(rise, float(delta[2]) + math.sqrt(max(reach * reach - float(delta[0]) ** 2 - float(delta[1]) ** 2, 0.0)))
            goals.append((c, goal))
        pose[0, 2] += weight * rise
        world = skeleton.compute_world_transforms(pose)
        forward = vector(self.pivot, np.array([0.0, 1.0, 0.0], F))
        for c, goal in goals:
            parent = world[skeleton.parent_indices[c.root_index]]
            hip, tip = world[c.root_index], world[c.tip_index]
            a, b, t = solve_two_bone_ik(1.0, parent, hip, world[c.mid_index], tip,
                                        T.blend_transform(tip, goal, F(weight)), True, hip[:3] + forward)
            write_chain(skeleton, pose, c, parent, a, b, t)

    def hand_pin(self, skeleton) -> np.ndarray:
        pin = self.contact[0].copy()
        world = skeleton.compute_world_transforms(pin)
        hand = joint(skeleton, "LeftHand")
        wrist = world[hand]
        middle = world[joint(skeleton, "LeftHandMiddleEnd")]
        finger = T.normalize(middle[:3] - wrist[:3])
        tangent = T.normalize(np.array([finger[0], finger[1], 0.0], F))
        parent = world[joint(skeleton, "LeftForeArm")]
        q = T.quat_mul(T.quat_between_vectors(finger, tangent), wrist[3:])
        pin[hand, 3:] = mul(inverse(parent), tf(wrist[:3], q))[3:]
        pin[0, 2] += self.height + 0.03 - wrist[2]
        return pin

    def release(self, pose) -> float:
        return min(max((0.63 - self._along(pose[0, :3])) / 0.50, 0.0), 1.0)

    def guide(self, pose) -> None:
        distance = self._along(pose[0, :3])
        margin = 0.30 if distance < 0.0 else 0.0
        blend = smooth((self.half + 0.58 + margin - abs(distance)) / 0.61)
        if blend <= 0.0:
            return
        sample = min(max(1.5 + distance, 0.0), 2.99)
        index = int(sample)
        frac = F(sample - index)

        def at(j):
            return T.blend_transform(self.contact[index, j], self.contact[index + 1, j], frac)

        root = pose[0].copy()
        goal = at(0)
        goal[0], goal[1] = root[0], root[1]
        pose[0] = T.blend_transform(root, goal, F(blend))
        for j in self.guided:
            pose[j] = T.blend_transform(pose[j], at(j), F(blend))
        if self.height > 0.5:
            # Lean toward the supporting arm so it can reach without stretching.
            axis = vector(self.pivot, np.array([0.0, 1.0, 0.0], F))
            lean = T.quat_from_axis_angle(vector(inverse(pose[0]), axis), F(-0.31 * blend))
            pose[self.spine, 3:] = T.quat_mul(lean, pose[self.spine, 3:])

    def clear_rim(self, skeleton, pose) -> None:
        """Keep fingers, heels and toes above the box edges (all tests in pivot space)."""
        if abs(self._along(pose[0, :3])) > self.half + 1.25:
            return
        world = skeleton.compute_world_transforms(pose)

        def required(p, radius):
            v = point(self.inverse, p)
            gap = max(abs(float(v[0])) - 0.10, abs(float(v[1]))) - self.half - radius
            return max(self.height + radius + 0.003 - float(v[2]), 0.0) * smooth((0.13 - gap) / 0.105)

        for c in self.chains:
            tip = world[c.tip_index]
            lift = 0.0
            if c.pin == IKPin.LEFT_HAND:
                lift = required(tip[:3], 0.025)
                for i in self.fingers:
                    lift = max(lift, required(world[i, :3], 0.013))
            elif c.pin in (IKPin.LEFT_FOOT, IKPin.RIGHT_FOOT):
                # SOMA foot axes and the boot sole in web/js/walk.js.
                side = 1.0 if c.pin == IKPin.LEFT_FOOT else -1.0
                for z in (-0.067, 0.0, 0.10, 0.20):
                    for x in (-0.05, 0.05):
                        p = point(tip, np.array([side * (0.944 * z + 0.33 * 0.063), side * (-0.33 * z + 0.944 * 0.063), x], F))
                        lift = max(lift, required(p, 0.0))
            if lift < 1e-4:
                continue
            parent = world[skeleton.parent_indices[c.root_index]]
            mid = world[c.mid_index]
            goal = tip.copy()
            goal[2] += lift
            a, b, t = solve_two_bone_ik(1.0, parent, world[c.root_index], mid, tip, goal, True,
                                        point(mid, np.asarray(c.hint_offset_local, F)))
            write_chain(skeleton, pose, c, parent, a, b, t)


# ---------------------------------------------------------------- standing turn (engine/src/turn.rs)
class Turn:
    """Keeps the generated upper-body motion and gives each foot its own lift, pivot and plant."""

    @classmethod
    def new(cls, skeleton, pose, start_dir, angle: float):
        legs = [c for c in rt.create_soma_target_pose_ik_rig(skeleton) if c.pin in (IKPin.LEFT_FOOT, IKPin.RIGHT_FOOT)]
        # A stop request may still be decelerating: let the locomotion transition land that stride.
        world = skeleton.compute_world_transforms(pose)
        for leg in legs:
            ankle = world[leg.tip_index, :3]
            if ankle[2] > 0.095 or abs(float(T.dot(ankle - pose[0, :3], start_dir))) > 0.25:
                return None
        return cls(pose.copy(), world, legs, start_dir, angle)

    def __init__(self, start, world, legs, start_dir, angle) -> None:
        self.start, self.world, self.legs, self.dir, self.angle = start, world, legs, start_dir, angle
        self.frame = 0

    def done(self) -> bool:
        return self.frame >= TURN_FRAMES

    def apply(self, skeleton, pose) -> None:
        self.frame += 1
        t = min(self.frame / TURN_FRAMES, 1.0)
        centre = self.start[0, :3]
        body = yaw_quat(self.angle * smooth((t - 0.06) / 0.88))
        sway = math.sin(math.tau * t)
        envelope = math.sin(math.pi * t) ** 2
        pose[...] = T.blend_transform(self.start, pose, F(envelope))
        # Weight shifts onto the outside foot first, then onto the new support.
        right = T.quat_rotate(body, T.cross(self.dir, UP))
        pose[0, :3] = centre + right * (0.038 * math.copysign(1.0, self.angle) * sway) - UP * (0.022 * envelope)
        pose[0, 3:] = T.quat_mul(body, self.start[0, 3:])
        if t >= 1.0:
            return
        current = skeleton.compute_world_transforms(pose)
        for leg in self.legs:
            first = (leg.pin == IKPin.LEFT_FOOT) == (self.angle > 0.0)
            u = smooth((t - (0.04 if first else 0.52)) / 0.44)
            rot = yaw_quat(self.angle * u)
            foot = self.world[leg.tip_index]
            lift = 0.054 * math.sin(math.pi * u)
            goal = tf(centre + T.quat_rotate(rot, foot[:3] - centre) + UP * lift, T.quat_mul(rot, foot[3:]))
            parent = current[skeleton.parent_indices[leg.root_index]]
            mid = current[leg.mid_index]
            a, b, c = solve_two_bone_ik(1.0, parent, current[leg.root_index], mid, current[leg.tip_index], goal, True,
                                        point(mid, np.asarray(leg.hint_offset_local, F)))
            write_chain(skeleton, pose, leg, parent, a, b, c)


# ---------------------------------------------------------------- engine (engine/src/main.rs)
@dataclass
class Action:
    """Poses to move through, holding the last (see the "action" request)."""

    stages: list
    next: int
    hold_target: np.ndarray | None
    holds: int


GAITS = {"walk": "walk", "jog": "jog", "run": "jog", "stop": "stop", "stand": "stop"}


class Engine:
    def __init__(self, precision: str) -> None:
        walk_path = clip_path(WALK)
        self.skeleton = rt.load_skeleton_from_bvh(walk_path, remove_root=True)
        self.walk = rt.load_bvh(walk_path, self.skeleton)
        self.jog = rt.load_bvh(clip_path(JOG), self.skeleton)
        checkpoints = MB_ROOT / "checkpoints/MotionBricks/soma"
        self.model = rt.MotionBricksSOMAEngine.from_checkpoints(str(checkpoints), dtype=precision, model_to_runtime=TO_RUNTIME)
        self.player = rt.GeneratedMotionPlayer(self.model, self.skeleton, history_capacity=32)
        self.settings = params(TRANSITION_EARLY_BY, 4)
        self.targets = {}
        self.to_runtime = TO_RUNTIME
        self.from_runtime = inverse(TO_RUNTIME)
        self.ik = rt.TargetPoseIKCorrector(self.skeleton, rt.create_soma_target_pose_ik_rig(self.skeleton))
        try:
            self.vaults = Vaults(self.skeleton)
        except Exception as e:  # noqa: BLE001 - the engine still walks without them
            log(f"vaults disabled: {e}")
            self.vaults = None
        self.contacts = np.zeros(rt.FOOT_CONTACT_COUNT, F)
        self.reset()

    def target(self, gait: str, speed: float) -> np.ndarray:
        key = (gait, round(speed * 10.0))
        if key not in self.targets:
            if gait == "walk":
                self.targets[key] = moving_target(self.walk, speed)
            elif gait == "jog":
                self.targets[key] = moving_target(self.jog, speed)
            else:
                self.targets[key] = standing_target(self.walk)
        return self.targets[key]

    def reset(self) -> None:
        """Stand at the origin, facing the viewer's +Z."""
        facing = self.viewer_dir_to_runtime(0.0, 1.0)
        placed = rt.place_target_poses(np.zeros(3, F), facing, self.target("stop", 0.0))
        self.pose = placed[POSES - 1].copy()
        self.player.seed_history_from_pose(self.pose)
        self.dir = facing
        self.gait = "stop"
        self.speed = 0.0
        self.generated = None  # (dir, gait, speed) the playing motion was generated for
        self.action = None
        self.turn = None
        self.crossing = None
        self.ik.clear_pins()
        self.tag = 0
        self.frame = 0

    def viewer_dir_to_runtime(self, x: float, z: float) -> np.ndarray:
        """A ground direction of the viewer (Y up; x, z) in runtime space (Z up; x, y)."""
        v = vector(self.to_runtime, np.array([x, 0.0, z], F))
        return T.normalize(np.array([v[0], v[1], 0.0], F))

    def pose_from_frame(self, data) -> np.ndarray:
        """One pose in the reply layout (viewer space) as local transforms in runtime space."""
        if not isinstance(data, list):
            raise ValueError("a pose is an array of numbers")
        reference = self.skeleton.reference_local_transforms
        joints = len(reference)
        if len(data) != 3 + 4 * joints:
            raise ValueError(f"action pose has {len(data)} numbers, expected {3 + 4 * joints}")
        v = np.array([num(x) for x in data], F)
        pose = reference.copy()
        pose[:, 3:] = T.quat_normalize(v[3:].reshape(joints, 4))
        pose[0] = mul(self.to_runtime, tf(v[:3], pose[0, 3:]))
        return pose

    def request_action(self, req) -> None:
        poses = req.get("poses")
        if not isinstance(poses, list):
            raise ValueError("action needs poses")
        if not 1 <= len(poses) <= 4:
            raise ValueError("action takes 1 to 4 poses")
        early = req.get("early") if isinstance(req.get("early"), list) else []
        stages = []
        for i, p in enumerate(poses):
            if isinstance(p, list) and p and isinstance(p[0], list):
                if len(p) != POSES:
                    raise ValueError(f"a target in motion has {POSES} poses")
                target = np.stack([self.pose_from_frame(f) for f in p])
            else:
                # a held pose: all four target poses the same (zero velocity at the end)
                target = np.stack([self.pose_from_frame(p)] * POSES)
            e = uint(early[i]) if i < len(early) else None
            e = TRANSITION_EARLY_BY if e is None else min(e, rt.MAX_TRANSITION_EARLY_BY_FRAMES)
            stages.append((target, action_settings(e)))
        hold_target = np.stack([stages[-1][0][POSES - 1]] * POSES)
        hold = uint(req.get("hold"))
        self.crossing = None
        self.action = Action(stages, 0, hold_target, min(1 if hold is None else hold, 4))

    def request_vault(self, req) -> None:
        origin, d = req.get("origin") or [], req.get("dir") or []
        center = point(self.to_runtime, np.array([num(origin[0]), 0.0, num(origin[1])], F))
        f = self.viewer_dir_to_runtime(num(d[0]), num(d[1]))
        pivot = tf(center, yaw_quat(math.atan2(-float(f[0]), float(f[1]))))
        height = num(req.get("height"))
        if height < 0.5:
            # Approach, tread and exit use the same walk target as ordinary locomotion.
            walk = self.target("walk", 1.25)
            stages = [(rt.place_target_poses(center + f * F(y), f, walk), params(0, 4, tokens=(9, 10)))
                      for y in (-1.2, 0.0, 1.2)]
        else:
            if self.vaults is None:
                raise ValueError("missing vault clips")
            stages = self.vaults.place(pivot, height, num(req.get("speed")))
        self.crossing = Crossing(self.skeleton, pivot, height, num(req.get("half")), stages)
        # Turning next to a box can put the entry behind the character.
        # Start directly toward the crossing instead of stepping backwards.
        skip_entry = float(T.dot(stages[0][0][0, 0, :3] - self.pose[0, :3], f)) < -0.1
        self.action = Action(stages, int(skip_entry), None, 0)

    def maybe_generate_action(self, dt: float):
        """(True, ms or None) while an action decides; (False, None) when steering decides."""
        action = self.action
        if action is None:
            return False, None
        if action.next > 0 and self.tag != 0 and self.player.time_to_transition > dt:
            return True, None  # still moving into (or holding) a pose
        if action.next < len(action.stages):
            action.next += 1
            self.tag = action.next
            target, settings = action.stages[action.next - 1]
        elif action.holds > 0:
            action.holds -= 1
            self.tag = 255
            target, settings = action.hold_target, action_settings(TRANSITION_EARLY_BY)
        else:
            self.action = None
            self.crossing = None
            self.ik.clear_pins()
            self.generated = None  # force a generation toward the steering target
            return False, None
        if settings.ik_pin_mask == IKPin.LEFT_HAND:
            if self.crossing is None:
                raise ValueError("missing obstacle")
            self.ik.capture_pins(self.crossing.hand_pin(self.skeleton), settings.ik_pin_mask)
        elif self.crossing is None or self.tag != 3:
            self.ik.capture_pins(target[0], settings.ik_pin_mask)
        t0 = time.perf_counter()
        self.player.generate(target, settings)
        self.generated = None  # the playing motion is not a steering one
        return True, (time.perf_counter() - t0) * 1e3

    def control(self, req) -> None:
        d = req.get("dir")
        if isinstance(d, list):
            x, z = num(d[0] if d else None), num(d[1] if len(d) > 1 else None)
            if x * x + z * z > 1e-8:
                self.dir = self.viewer_dir_to_runtime(x, z)
        g = req.get("gait")
        if isinstance(g, str):
            if g not in GAITS:
                raise ValueError(f"unknown gait {g!r}")
            self.gait = GAITS[g]
        s = req.get("speed")
        if isinstance(s, (int, float)) and not isinstance(s, bool):
            self.speed = min(max(float(s), 0.0), 4.0)

    def maybe_generate(self, dt: float):
        """Generate when nothing is playing, the steering changed, or the transition point is near."""
        if self.action is not None or self.gait != "stop":
            self.turn = None
        handled, ms = self.maybe_generate_action(dt)
        if handled:
            return ms
        speed = 0.0 if self.gait == "stop" else self.speed
        if self.generated is None:
            changed = True
        else:
            d, g, s = self.generated
            angle = math.degrees(math.acos(min(max(float(T.dot(d, self.dir)), -1.0), 1.0)))
            changed = g != self.gait or angle > TURN_THRESHOLD_DEG or abs(s - speed) > SPEED_THRESHOLD
        if self.turn is not None:
            # Finish both footfalls before accepting another standing turn.
            if not self.turn.done() or not changed:
                return None
            self.turn = None
        if self.gait == "stop" and self.generated is not None and self.generated[1] == "stop":
            start = self.generated[0]
            angle = math.atan2(float(T.cross(start, self.dir)[2]), float(T.dot(start, self.dir)))
            if 15.0 <= abs(math.degrees(angle)) <= 65.0:
                self.turn = Turn.new(self.skeleton, self.pose, start, angle)
        if not changed and self.player.time_to_transition > dt:
            return None
        root = self.pose[0, :3]
        position = np.array([root[0], root[1], 0.0], F)
        if self.gait == "stop":
            # first stop request: a short step to come to a halt; afterwards stay in place
            lead = STOP_LEAD if self.generated is not None and self.generated[1] != "stop" else 0.0
        else:
            lead = speed * LEAD_SECONDS
        direction, gait = self.dir.copy(), self.gait
        target = rt.place_target_poses(position + direction * F(lead), direction, self.target(gait, speed))
        t0 = time.perf_counter()
        self.player.generate(target, self.settings)
        self.tag = 0
        self.generated = (direction, gait, speed)
        return (time.perf_counter() - t0) * 1e3

    def step(self, n: int) -> str:
        dt = 1.0 / FPS
        gens, tags, data = [], [], []
        for _ in range(n):
            ms = self.maybe_generate(dt)
            if ms is not None:
                gens.append(ms)
            if not (self.turn is not None and self.turn.done()):
                self.player.sample(dt, self.pose, self.contacts)
                if self.turn is not None:
                    self.turn.apply(self.skeleton, self.pose)
            # Same order as Scene Preview: sample, ease in IK, record the corrected pose.
            vault = self.crossing if self.crossing is not None and self.crossing.height >= 0.5 else None
            if vault is not None:
                vault.guide(self.pose)
            if self.action is not None:
                if self.crossing is not None and self.tag == 3:
                    t = self.crossing.release(self.pose)
                else:
                    duration = self.player.playback_duration
                    t = min(max(1.0 - 2.0 * self.player.time_to_transition / max(duration, 1e-6), 0.0), 1.0)
                self.ik.apply(self.pose, t * t * (3.0 - 2.0 * t))
            if vault is not None:
                vault.clear_rim(self.skeleton, self.pose)
            self.player.record_pose(dt, self.pose)
            if self.crossing is not None and self.crossing.height < 0.5:
                self.crossing.step_over(self.skeleton, self.pose)
            tags.append(str(self.tag))
            # root back to the viewer's Y-up space; the other joints are local to their parents
            root = mul(self.from_runtime, self.pose[0])
            data.append(",".join(f"{v:.5f}" for v in np.concatenate([root, self.pose[1:, 3:].ravel()]).tolist()))
            self.frame += 1
        return (f'{{"type":"frames","frame":{self.frame - n},"n":{n},"gens":[{",".join(f"{g:.1f}" for g in gens)}],'
                f'"tags":[{",".join(tags)}],"data":[{",".join(data)}]}}')


def main() -> None:
    precision = sys.argv[1] if len(sys.argv) > 1 else "bfloat16"
    t0 = time.perf_counter()
    engine = Engine(precision)
    # the first generation is slower (compilation): do it now, not on the first request
    engine.gait, engine.speed = "walk", 1.3
    warm = engine.maybe_generate(0.0) or 0.0
    engine.reset()
    load_ms = (time.perf_counter() - t0) * 1e3
    log(f"chara-engine (mlx): {precision}, ready in {load_ms:.0f} ms (first generation {warm:.1f} ms)")
    out = sys.stdout
    out.write(json.dumps({
        "type": "ready", "fps": FPS, "vaults": engine.vaults is not None, "precision": precision, "backend": "mlx",
        "joints": list(engine.skeleton.joint_names), "parents": [int(p) for p in engine.skeleton.parent_indices],
        "load_ms": load_ms,
    }) + "\n")
    out.flush()
    for line in sys.stdin:
        if not line.strip():
            continue
        try:
            req = json.loads(line)
            cmd = req.get("cmd") if isinstance(req, dict) else None
            reply = None
            if cmd == "control":
                engine.control(req)
            elif cmd == "step":
                n = uint(req.get("n"))
                reply = engine.step(min(max(1 if n is None else n, 1), 120))
            elif cmd == "reset":
                engine.reset()
            elif cmd == "vault":
                engine.request_vault(req)
            elif cmd == "action":
                engine.request_action(req)
            elif cmd == "quit":
                return
            else:
                raise ValueError(f"unknown cmd {cmd!r}")
        except Exception as e:  # noqa: BLE001 - report to the app and keep serving
            reply = json.dumps({"type": "error", "message": f"{type(e).__name__}: {e}"})
        if reply is not None:
            out.write(reply + "\n")
            out.flush()


if __name__ == "__main__":
    main()
