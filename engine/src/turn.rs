// A standing turn keeps the generated upper-body motion and gives each
// foot its own lift, pivot and plant window around a fixed centre.
use super::*;
use motionbricks_rs::runtime::math::{blend_transform, quat_mul};

const TURN_FRAMES: usize = 18; // 0.6 seconds at 30 Hz

pub struct Turn {
    start: Vec<Transform>,
    world: Vec<Transform>,
    legs: Vec<TwoBoneIkChainConfig>,
    from: Vec3,
    angle: f32,
    frame: usize,
}

impl Turn {
    pub fn new(
        skeleton: &Skeleton,
        pose: &[Transform],
        from: Vec3,
        angle: f32,
    ) -> Result<Option<Self>> {
        let mut legs = create_soma_target_pose_ik_rig(skeleton)?;
        legs.retain(|c| matches!(c.pin, ik_pin::LEFT_FOOT | ik_pin::RIGHT_FOOT));
        // A stop request may still be decelerating. Let the normal locomotion
        // transition land that stride rather than locking a raised boot in place.
        let world = skeleton.compute_world_transforms(pose, Transform::IDENTITY);
        for leg in &legs {
            let ankle = world[leg.tip_index].p;
            if ankle.z() > 0.095 || (ankle - pose[0].p).dot(from).abs() > 0.25 {
                return Ok(None);
            }
        }
        Ok(Some(Self {
            start: pose.to_vec(),
            world,
            legs,
            from,
            angle,
            frame: 0,
        }))
    }

    pub fn done(&self) -> bool {
        self.frame >= TURN_FRAMES
    }

    pub fn apply(&mut self, skeleton: &Skeleton, pose: &mut [Transform]) {
        self.frame += 1;
        let t = (self.frame as f32 / TURN_FRAMES as f32).min(1.);
        let ease = |u: f32| {
            let u = u.clamp(0., 1.);
            u * u * (3. - 2. * u)
        };
        let up = Vec3::new(0., 0., 1.);
        let yaw = |u| Transform::new(Vec3::ZERO, quat_from_axis_angle(up, self.angle * u));
        let centre = self.start[0].p;
        let body = yaw(ease((t - 0.06) / 0.88));
        let sway = (std::f32::consts::TAU * t).sin();
        let envelope = (std::f32::consts::PI * t).sin().powi(2);
        for (p, initial) in pose.iter_mut().zip(&self.start) {
            *p = blend_transform(*initial, *p, envelope);
        }
        // Weight shifts onto the outside foot first, then onto the new support.
        let right = body.vector(self.from.cross(up));
        pose[0].p = centre + right * (0.038 * self.angle.signum() * sway) - up * (0.022 * envelope);
        pose[0].q = quat_mul(body.q, self.start[0].q);
        if t >= 1. {
            return;
        }
        let current = skeleton.compute_world_transforms(pose, Transform::IDENTITY);
        for leg in &self.legs {
            let first = (leg.pin == ik_pin::LEFT_FOOT) == (self.angle > 0.);
            let u = ease((t - if first { 0.04 } else { 0.52 }) / 0.44);
            let rot = yaw(u);
            let foot = self.world[leg.tip_index];
            let lift = 0.054 * (std::f32::consts::PI * u).sin();
            let goal = Transform::new(
                centre + rot.vector(foot.p - centre) + up * lift,
                quat_mul(rot.q, foot.q),
            );
            let parent = current[skeleton.parent_indices()[leg.root_index] as usize];
            let hip = current[leg.root_index];
            let mid = current[leg.mid_index];
            let (a, b, c) = target_pose::solve_two_bone_ik(
                1.,
                parent,
                hip,
                mid,
                current[leg.tip_index],
                goal,
                true,
                mid.point(leg.hint_offset_local),
            );
            pose[leg.root_index] = parent.inverse() * a;
            pose[leg.mid_index] = a.inverse() * b;
            pose[leg.tip_index] = b.inverse() * c;
        }
    }
}
