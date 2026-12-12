// Read the NVIDIA SOMA hand vaults from motionbricks-mlx.
// Their authored axes are +Y along the crossing, +Z up. Keep the clip
// samples in that space until the approach supplies the world pivot.
use super::*;
use motionbricks_rs::runtime::math::{blend_transform, quat_between_vectors, quat_mul};

pub type Stage = (Vec<Vec<Transform>>, TargetPoseInferenceParams);

struct Sequence {
    stages: Vec<Stage>,
    speed: f32,
}

pub struct Vaults(Vec<Sequence>);

fn targets<'a>(
    node: &'a Value,
    parent: Transform,
    out: &mut HashMap<u64, (Transform, &'a Value)>,
) -> Result<()> {
    let t = &node["local_transform"];
    let p: [f32; 3] = serde_json::from_value(t["translation"].clone())?;
    let q: [f32; 4] = serde_json::from_value(t["rotation_xyzw"].clone())?;
    let world = parent * Transform::new(Vec3(p), q);
    for component in node["components"].as_array().context("components")? {
        if component["type"] == "target_pose" {
            out.insert(node["id"].as_u64().context("node id")?, (world, component));
        }
    }
    for child in node["children"].as_array().context("children")? {
        targets(child, world, out)?;
    }
    Ok(())
}

impl Vaults {
    pub fn load(skeleton: &Arc<Skeleton>) -> Result<Self> {
        let mut sequences = Vec::new();
        let path = mb_root()
            .join("app-rs/assets/smart_primitives/soma")
            .join("jump_0_75m.smart_primitive.json");
        let doc: Value = serde_json::from_slice(&std::fs::read(path)?)?;
        let mut nodes = HashMap::new();
        targets(&doc["root"], Transform::IDENTITY, &mut nodes)?;
        for seq in doc["sequences"].as_array().context("sequences")? {
            // Use only hand-supported vaults.
            if !seq["name"]
                .as_str()
                .unwrap_or("")
                .starts_with("OneHandedJump")
            {
                continue;
            }
            let mut stages = Vec::new();
            let mut clips = HashMap::new();
            for id in seq["node_ids"].as_array().context("node ids")? {
                let &(offset, c) = nodes
                    .get(&id.as_u64().context("id")?)
                    .context("missing pose")?;
                let file = std::path::Path::new(c["clip"].as_str().context("clip")?)
                    .file_name()
                    .context("filename")?;
                let path = mb_root().join("checkpoints/motions/soma/jump").join(file);
                if !clips.contains_key(file) {
                    clips.insert(
                        file,
                        load_bvh(&path, Some(skeleton.clone()), true)
                            .with_context(|| format!("loading {}", path.display()))?,
                    );
                }
                let poses = window(&clips[file], num(c.get("sample_time_seconds"))?, offset)?;
                let mut params = TargetPoseInferenceParams::new(
                    serde_json::from_value(c["transition_early_by_frames"].clone())?,
                    serde_json::from_value(c["num_poses_to_use"].clone())?,
                );
                params.ik_pin_mask = serde_json::from_value(c["ik_pin_mask"].clone())?;
                let min: i32 = serde_json::from_value(c["min_tokens"].clone())?;
                let max: i32 = serde_json::from_value(c["max_tokens"].clone())?;
                params.allowed_token_counts = Some((min..=max).collect());
                stages.push((poses, params));
            }
            if stages.len() != 3 {
                bail!("expected entry, crossing and exit");
            }
            let entry = &stages[0].0;
            let speed = (entry[1][0].p - entry[0][0].p).length() * FPS;
            sequences.push(Sequence { stages, speed });
        }
        Ok(Self(sequences))
    }

    pub fn place(&self, pivot: Transform, height: f32, speed: f32) -> Result<Vec<Stage>> {
        let seq = self
            .0
            .iter()
            .min_by(|a, b| (a.speed - speed).abs().total_cmp(&(b.speed - speed).abs()))
            .context("missing jump variation")?;
        let mut stages = seq.stages.clone();
        // The authored jumps are over a narrow obstacle. Leave extra room
        // for the far edge and do not lower the torso to reach the hand pin.
        for pose in &mut stages[2].0 {
            pose[0].p.0[1] += 0.42;
        }
        for pose in &mut stages[1].0 {
            pose[0].p.0[1] += 0.08;
            pose[0].p.0[2] += height - 0.84;
        }
        for (poses, _) in &mut stages {
            for pose in poses {
                pose[0] = pivot * pose[0];
            }
        }
        Ok(stages)
    }
}

// Keep the tucked-leg portion of the authored crossing over the full
// depth of the obstacle. Blend out before landing; never freeze root travel.
pub struct Crossing {
    inverse: Transform,
    pub height: f32,
    half: f32,
    guided: Vec<usize>,
    chains: Vec<TwoBoneIkChainConfig>,
    fingers: Vec<usize>,
    spine: usize,
    contact: Vec<Vec<Transform>>,
}

impl Crossing {
    pub fn new(
        skeleton: &Skeleton,
        pivot: Transform,
        height: f32,
        half: f32,
        stages: &[Stage],
    ) -> Result<Self> {
        let mut guided = vec![];
        for side in ["Left", "Right"] {
            for joint in ["Leg", "Shin", "Foot", "ToeBase"] {
                guided.push(
                    skeleton
                        .joint_index(&format!("{side}{joint}"))
                        .context("leg joint")?,
                );
            }
        }
        if height > 0.5 {
            for name in ["Spine1", "Spine2", "Chest", "LeftShoulder"] {
                guided.push(skeleton.joint_index(name).context("spine")?);
            }
        }
        let fingers = skeleton
            .joint_names()
            .iter()
            .enumerate()
            .filter(|(_, n)| n.starts_with("LeftHand") && (n.ends_with("End") || n.ends_with('2')))
            .map(|(i, _)| i)
            .collect();
        Ok(Self {
            inverse: pivot.inverse(),
            height,
            half,
            guided,
            fingers,
            chains: create_soma_target_pose_ik_rig(skeleton)?,
            spine: skeleton.joint_index("Spine1").context("spine")?,
            contact: stages[1].0.clone(),
        })
    }

    // Adapt the generated flat walk at playback, so the next inference still
    // continues a normal stride. Distances are relative to the tread centre.
    pub fn step_over(&self, skeleton: &Skeleton, pose: &mut [Transform]) {
        use motionbricks_rs::runtime::math::quat_from_cols;
        let smooth = |t: f32| {
            let t = t.clamp(0., 1.);
            t * t * (3. - 2. * t)
        };
        let pivot = self.inverse.inverse();
        let d = self.inverse.point(pose[0].p).y();
        let weight = smooth((d + 1.18) / 0.36) * smooth((1.09 - d) / 0.36);
        if weight == 0. {
            return;
        }
        let ramp = |a: f32, b: f32| smooth((d - a) / (b - a));
        let h = self.height;
        // The right foot bears weight until the left sole is on the box.
        // Lift the trailing boot before its toe reaches the near edge.
        let up = ramp(-0.83, -0.33);
        let down = ramp(0.22, 0.73);
        let stride = ramp(-0.29, 0.17);
        let left = (
            -1.04 + 0.98 * up + 1.04 * down,
            h * (ramp(-0.83, -0.57) - ramp(0.48, 0.73))
                + 0.065 * ((std::f32::consts::PI * up).sin() + (std::f32::consts::PI * down).sin()),
        );
        let right = (
            -0.57 + 1.02 * stride,
            (h + 0.065) * (ramp(-0.32, -0.18) - ramp(0.085, 0.22)),
        );
        let world = skeleton.compute_world_transforms(pose, Transform::IDENTITY);
        let mut rise = 0.78 * h * ramp(-0.32, -0.04) * (1. - ramp(-0.03, 0.22));
        let mut goals = Vec::with_capacity(2);
        for c in &self.chains {
            let (side, (y, z)) = match c.pin {
                ik_pin::LEFT_FOOT => (1., left),
                ik_pin::RIGHT_FOOT => (-1., right),
                _ => continue,
            };
            // Inverse of the mirrored boot basis in web/js/walk.js.
            let q = quat_from_cols(
                Vec3::new(0., side * 0.944, -side * 0.33).normalize(),
                Vec3::new(0., -side * 0.33, -side * 0.944).normalize(),
                Vec3::new(-1., 0., 0.),
            );
            let goal = pivot * Transform::new(Vec3::new(-side * 0.095, y, z + 0.066), q);
            let hip = world[c.root_index].p;
            let knee = world[c.mid_index].p;
            let reach = (hip - knee).length() + (knee - world[c.tip_index].p).length() - 0.005;
            let delta = goal.p - hip;
            // Lower the pelvis as needed to keep the supporting knee soft.
            rise = rise.min(
                delta.z()
                    + (reach * reach - delta.x().powi(2) - delta.y().powi(2))
                        .max(0.)
                        .sqrt(),
            );
            goals.push((c, goal));
        }
        pose[0].p.0[2] += weight * rise;
        let world = skeleton.compute_world_transforms(pose, Transform::IDENTITY);
        for (c, goal) in goals {
            let parent = world[skeleton.parent_indices()[c.root_index] as usize];
            let hip = world[c.root_index];
            let tip = world[c.tip_index];
            let (a, b, t) = target_pose::solve_two_bone_ik(
                1.,
                parent,
                hip,
                world[c.mid_index],
                tip,
                blend_transform(tip, goal, weight),
                true,
                hip.p + pivot.vector(Vec3::new(0., 1., 0.)),
            );
            pose[c.root_index] = parent.inverse() * a;
            pose[c.mid_index] = a.inverse() * b;
            pose[c.tip_index] = b.inverse() * t;
        }
    }

    pub fn hand_pin(&self, skeleton: &Skeleton) -> Result<Vec<Transform>> {
        let mut pin = self.contact[0].clone();
        let world = skeleton.compute_world_transforms(&pin, Transform::IDENTITY);
        let hand = skeleton.joint_index("LeftHand").context("hand")?;
        let wrist = world[hand];
        let middle = world[skeleton
            .joint_index("LeftHandMiddleEnd")
            .context("finger")?];
        let finger = (middle.p - wrist.p).normalize();
        let tangent = Vec3::new(finger.x(), finger.y(), 0.).normalize();
        let parent = world[skeleton.joint_index("LeftForeArm").context("forearm")?];
        let q = quat_mul(quat_between_vectors(finger, tangent), wrist.q);
        pin[hand].q = (parent.inverse() * Transform::new(wrist.p, q)).q;
        pin[0].p.0[2] += self.height + 0.03 - wrist.p.z();
        Ok(pin)
    }

    pub fn release(&self, pose: &[Transform]) -> f32 {
        let y = self.inverse.point(pose[0].p).y();
        ((0.63 - y) / 0.50).clamp(0., 1.)
    }

    pub fn guide(&self, pose: &mut [Transform]) {
        let distance = self.inverse.point(pose[0].p).y();
        let margin = if distance < 0. { 0.30 } else { 0.0 };
        let t = ((self.half + 0.58 + margin - distance.abs()) / 0.61).clamp(0., 1.);
        let blend = t * t * (3. - 2. * t);
        if blend <= 0. {
            return;
        }
        let sample = (1.5 + distance).clamp(0., 2.99);
        let index = sample as usize;
        let at = |j| {
            blend_transform(
                self.contact[index][j],
                self.contact[index + 1][j],
                sample - index as f32,
            )
        };
        let root = pose[0];
        let mut goal = at(0);
        goal.p.0[0] = root.p.x();
        goal.p.0[1] = root.p.y();
        pose[0] = blend_transform(root, goal, blend);
        for &j in &self.guided {
            pose[j] = blend_transform(pose[j], at(j), blend);
        }
        if self.height > 0.5 {
            // Lean toward the supporting arm so it can reach without stretching.
            let axis = self.inverse.inverse().vector(Vec3::new(0., 1., 0.));
            let lean = quat_from_axis_angle(pose[0].inverse().vector(axis), -0.31 * blend);
            pose[self.spine].q = quat_mul(lean, pose[self.spine].q);
        }
    }

    // At entry/release the fingers can hang below the wrist. Also protect
    // heel and toe edges, not just the ankle joint. All tests in pivot space.
    pub fn clear_rim(&self, skeleton: &Skeleton, pose: &mut [Transform]) {
        if self.inverse.point(pose[0].p).y().abs() > self.half + 1.25 {
            return;
        }
        let world = skeleton.compute_world_transforms(pose, Transform::IDENTITY);
        let required = |p: Vec3, radius: f32| {
            let v = self.inverse.point(p);
            let gap = (v.x().abs() - 0.10).max(v.y().abs()) - self.half - radius;
            let t = ((0.13 - gap) / 0.105).clamp(0., 1.);
            (self.height + radius + 0.003 - v.z()).max(0.) * t * t * (3. - 2. * t)
        };
        for c in &self.chains {
            let tip = world[c.tip_index];
            let mut lift = 0.0_f32;
            if c.pin == ik_pin::LEFT_HAND {
                lift = required(tip.p, 0.025);
                for &i in &self.fingers {
                    lift = lift.max(required(world[i].p, 0.013));
                }
            } else if c.pin == ik_pin::LEFT_FOOT || c.pin == ik_pin::RIGHT_FOOT {
                // SOMA foot axes and the boot sole in web/js/walk.js.
                let side = if c.pin == ik_pin::LEFT_FOOT { 1. } else { -1. };
                for z in [-0.067, 0., 0.10, 0.20] {
                    for x in [-0.05, 0.05] {
                        let p = tip.point(Vec3::new(
                            side * (0.944 * z + 0.33 * 0.063),
                            side * (-0.33 * z + 0.944 * 0.063),
                            x,
                        ));
                        lift = lift.max(required(p, 0.));
                    }
                }
            }
            if lift < 1e-4 {
                continue;
            }
            let parent = world[skeleton.parent_indices()[c.root_index] as usize];
            let mid = world[c.mid_index];
            let mut goal = tip;
            goal.p.0[2] += lift;
            let (a, b, t) = target_pose::solve_two_bone_ik(
                1.,
                parent,
                world[c.root_index],
                mid,
                tip,
                goal,
                true,
                mid.point(c.hint_offset_local),
            );
            pose[c.root_index] = parent.inverse() * a;
            pose[c.mid_index] = a.inverse() * b;
            pose[c.tip_index] = b.inverse() * t;
        }
    }
}
