//! chara-engine: generates SOMA locomotion with NVIDIA MotionBricks (Rust Metal runtime) on request.
//!
//! The Electron app starts this process and talks to it with one JSON object per line.
//!
//! Requests (stdin):
//!   {"cmd":"control","dir":[x,z],"gait":"walk"|"jog"|"stop","speed":1.3}
//!       steering in the viewer's Y-up world: ground direction (x, z), gait, ground speed in m/s
//!   {"cmd":"action","poses":[[...],[[...],[...],[...],[...]]],"early":[6,0],"hold":1}
//!       move through targets and hold the last pose: MotionBricks generates the motion into each
//!       target in turn, moving on `early` frames before it is reached. A target is one pose (one
//!       frame in the "frames" layout below, viewer space: held still) or four poses 1/30 s apart
//!       (a target in motion: the generated motion arrives at the first with their velocity).
//!       `hold` extra generations then keep the last pose still, and steering takes over again.
//!       (The app sends a punch this way: the wind-up, then the strike as a pose in motion.)
//!   {"cmd":"vault","origin":[x,z],"dir":[x,z],"height":0.75,"half":0.48,"speed":1.3}
//!       place an official SOMA jump primitive at the box in viewer space
//!   {"cmd":"step","n":8}      generate (if needed) and play n frames at 30 Hz, return them
//!   {"cmd":"reset"}           stand at the origin again
//!   {"cmd":"quit"}
//!
//! Replies (stdout):
//!   {"type":"ready","fps":30,"joints":[...],"parents":[...],"load_ms":...}
//!   {"type":"frames","frame":i,"n":n,"gens":[ms...],"tags":[t...],"data":[...]}
//!       tags: per frame, what the motion was generated toward: 0 steering, i (1-based) the
//!       action's target i, 255 holding the action's last pose (the app speeds up the strike)
//!       per frame: root position (3, meters, Y up), root quaternion (4, xyzw, Y up),
//!       then the local quaternion of every other joint (4 each), in "joints" order
//!   {"type":"error","message":"..."}
//! Logs go to stderr.

mod vault;
mod turn;
use std::collections::HashMap;
use std::fmt::Write as _;
use std::io::{self, BufRead, Write};
use std::path::PathBuf;
use std::sync::Arc;
use std::time::Instant;

use anyhow::{Context, Result, bail};
use motionbricks_rs::config::checkpoint_dir;
use motionbricks_rs::metal::model::MetalModel;
use motionbricks_rs::runtime::math::{quat_from_axis_angle, quat_normalize};
use motionbricks_rs::runtime::*;
use serde_json::{Value, json};

const FPS: f32 = MODEL_SAMPLE_RATE; // 30 Hz
const LEAD_SECONDS: f32 = 1.0;
const STOP_LEAD: f32 = 0.45;
const TRANSITION_EARLY_BY: usize = 4;
const TURN_THRESHOLD_DEG: f32 = 12.0;
const SPEED_THRESHOLD: f32 = 0.15;
const WALK: &str = "Neutral_walk_forward_002__A057";
const JOG: &str = "neutral_jog_ff_180_R_001__A534";
/// Clip time of the poses used as the moving target (any time inside the steady gait works).
const TARGET_TIME: f32 = 1.8;
/// Token counts for moving into an action pose: 6 tokens (0.6 s) is the model's shortest motion.
const ACTION_TOKENS: [i32; 2] = [6, 7];

/// Poses to move through, holding the last (see the "action" request).
struct Action {
    /// target poses and how many frames before reaching each to move on
    stages: Vec<vault::Stage>,
    /// stages generated so far
    next: usize,
    /// the last pose, still, for holding it
    hold_target: Vec<Vec<Transform>>,
    /// generations still to make after the last stage, to hold its pose
    holds: u32,
}

#[derive(Clone, Copy, PartialEq, Eq, Hash, Debug)]
enum Gait {
    Walk,
    Jog,
    Stop,
}

impl Gait {
    fn parse(s: &str) -> Result<Gait> {
        Ok(match s {
            "walk" => Gait::Walk,
            "jog" | "run" => Gait::Jog,
            "stop" | "stand" => Gait::Stop,
            _ => bail!("unknown gait {s:?}"),
        })
    }
}

/// Root directory of the MotionBricks checkout (clips live under checkpoints/motions).
fn mb_root() -> PathBuf {
    std::env::var_os("CHARA_MB_ROOT").map(PathBuf::from).unwrap_or_else(|| {
        PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../third_party/motionbricks-mlx")
    })
}

fn clip_path(name: &str) -> PathBuf {
    mb_root()
        .join("checkpoints/motions/soma/locomotion/bs_1d_linear")
        .join(format!("{name}.bvh"))
}

/// Four 30 Hz clip poses from `start`, roots moved by `offset * model_to_runtime` (runtime space, Z up).
fn window(clip: &AnimationBuffer, start: f32, offset: Transform) -> Result<Vec<Vec<Transform>>> {
    let o = offset * model_to_runtime(ModelRig::Soma);
    (0..MODEL_POSES_PER_TOKEN)
        .map(|i| clip.sample(start + i as f32 / FPS, o))
        .collect()
}

/// The transform that moves `origin` to the ground origin and turns `heading` (radians) to +X.
fn canonical(origin: Vec3, heading: f32) -> Transform {
    Transform::new(
        Vec3::new(origin.x(), origin.y(), 0.0),
        quat_from_axis_angle(Vec3::new(0.0, 0.0, 1.0), heading),
    )
    .inverse()
}

fn heading_of(a: Vec3, b: Vec3) -> f32 {
    (b.y() - a.y()).atan2(b.x() - a.x())
}

/// Target poses of a steady gait: at the origin, facing +X, scaled to `speed`.
fn moving_target(clip: &AnimationBuffer, speed: f32) -> Result<Vec<Vec<Transform>>> {
    let raw = window(clip, TARGET_TIME, Transform::IDENTITY)?;
    let (a, b) = (raw[0][0].p, raw[MODEL_POSES_PER_TOKEN - 1][0].p);
    let mut poses = window(clip, TARGET_TIME, canonical(a, heading_of(a, b)))?;
    adjust_target_pose_speed(&mut poses, speed)?;
    Ok(poses)
}

/// Target poses of standing still: the end of the walk clip, which stops; facing +X.
fn standing_target(walk: &AnimationBuffer) -> Result<Vec<Vec<Transform>>> {
    let raw = window(walk, TARGET_TIME, Transform::IDENTITY)?;
    let heading = heading_of(raw[0][0].p, raw[MODEL_POSES_PER_TOKEN - 1][0].p);
    let t = walk.duration() - 0.3;
    let stand = window(walk, t, Transform::IDENTITY)?;
    window(walk, t, canonical(stand[0][0].p, heading))
}

struct Engine {
    skeleton: Arc<Skeleton>,
    walk: AnimationBuffer,
    jog: AnimationBuffer,
    player: GeneratedMotionPlayer<MetalModel>,
    settings: TargetPoseInferenceParams,
    targets: HashMap<(Gait, i32), Vec<Vec<Transform>>>,
    to_runtime: Transform,
    from_runtime: Transform,
    pose: Vec<Transform>,
    // control (runtime space)
    dir: Vec3,
    gait: Gait,
    speed: f32,
    // what the playing motion was generated for
    generated: Option<(Vec3, Gait, f32)>,
    action: Option<Action>,
    vaults: Option<vault::Vaults>,
    ik: TargetPoseIkCorrector,
    crossing: Option<vault::Crossing>,
    turn: Option<turn::Turn>,
    frame: u64,
    /// what the playing motion was generated toward (see "tags" in the frames reply)
    tag: u8,
}

impl Engine {
    fn load(precision: &str) -> Result<Engine> {
        let walk_path = clip_path(WALK);
        let skeleton = Arc::new(
            load_skeleton_from_bvh(&walk_path, true, true)
                .with_context(|| format!("loading {}", walk_path.display()))?,
        );
        let walk = load_bvh(&walk_path, Some(skeleton.clone()), true)?;
        let jog = load_bvh(clip_path(JOG), Some(skeleton.clone()), true)?;
        let model = MetalModel::from_checkpoints_with("soma", checkpoint_dir("soma"), 1, precision)?;
        let to_runtime = model_to_runtime(ModelRig::Soma);
        let engine = MotionBricksSomaEngine::new(Some(model), to_runtime)?;
        let player = GeneratedMotionPlayer::new(engine, &skeleton, 32)?;
        let mut e = Engine {
            pose: skeleton.reference_local_transforms().to_vec(),
            vaults: vault::Vaults::load(&skeleton).map_err(|e| eprintln!("vaults disabled: {e:#}")).ok(),
            crossing: None,
            turn: None,
            ik: TargetPoseIkCorrector::new(&skeleton, create_soma_target_pose_ik_rig(&skeleton)?)?,
            skeleton,
            walk,
            jog,
            player,
            settings: TargetPoseInferenceParams::new(TRANSITION_EARLY_BY, 4),
            targets: HashMap::new(),
            to_runtime,
            from_runtime: to_runtime.inverse(),
            dir: Vec3::new(1.0, 0.0, 0.0),
            gait: Gait::Stop,
            speed: 0.0,
            generated: None,
            action: None,
            frame: 0,
            tag: 0,
        };
        e.reset()?;
        Ok(e)
    }

    fn target(&mut self, gait: Gait, speed: f32) -> Result<&Vec<Vec<Transform>>> {
        let key = (gait, (speed * 10.0).round() as i32);
        if !self.targets.contains_key(&key) {
            let t = match gait {
                Gait::Walk => moving_target(&self.walk, speed)?,
                Gait::Jog => moving_target(&self.jog, speed)?,
                Gait::Stop => standing_target(&self.walk)?,
            };
            self.targets.insert(key, t);
        }
        Ok(&self.targets[&key])
    }

    /// Stand at the origin, facing the viewer's +Z (the runtime direction of the viewer's +Z).
    fn reset(&mut self) -> Result<()> {
        let facing = self.viewer_dir_to_runtime(0.0, 1.0);
        let stand = self.target(Gait::Stop, 0.0)?.clone();
        let placed = place_target_poses(Vec3::ZERO, facing, &stand);
        self.pose = placed[MODEL_POSES_PER_TOKEN - 1].clone();
        self.player.seed_history_from_pose(&self.pose)?;
        self.dir = facing;
        self.gait = Gait::Stop;
        self.speed = 0.0;
        self.generated = None;
        self.action = None;
        self.turn = None;
        self.crossing = None;
        self.ik.clear_pins();
        self.tag = 0;
        self.frame = 0;
        Ok(())
    }

    /// One pose in the reply layout (viewer space) as local transforms in runtime space.
    fn pose_from_frame(&self, data: &Value) -> Result<Vec<Transform>> {
        let data = data.as_array().context("a pose is an array of numbers")?;
        let reference = self.skeleton.reference_local_transforms();
        let joints = reference.len();
        if data.len() != 3 + 4 * joints {
            bail!("action pose has {} numbers, expected {}", data.len(), 3 + 4 * joints);
        }
        let v: Vec<f32> = data.iter().map(|x| num(Some(x))).collect::<Result<_>>()?;
        let mut pose = reference.to_vec();
        for (j, t) in pose.iter_mut().enumerate() {
            let o = 3 + 4 * j;
            t.q = quat_normalize([v[o], v[o + 1], v[o + 2], v[o + 3]]);
        }
        // the root comes in the viewer's Y-up space
        pose[0] = self.to_runtime * Transform::new(Vec3::new(v[0], v[1], v[2]), pose[0].q);
        Ok(pose)
    }

    /// Poses to move through (see the "action" request), the last held for `hold` generations.
    fn action(&mut self, req: &Value) -> Result<()> {
        let poses = req.get("poses").and_then(Value::as_array).context("action needs poses")?;
        if poses.is_empty() || poses.len() > 4 {
            bail!("action takes 1 to 4 poses");
        }
        let early = req.get("early").and_then(Value::as_array);
        let mut stages = Vec::with_capacity(poses.len());
        for (i, p) in poses.iter().enumerate() {
            let in_motion = p.as_array().and_then(|a| a.first()).is_some_and(Value::is_array);
            let target = if in_motion {
                let frames = p.as_array().unwrap();
                if frames.len() != MODEL_POSES_PER_TOKEN {
                    bail!("a target in motion has {MODEL_POSES_PER_TOKEN} poses");
                }
                frames.iter().map(|f| self.pose_from_frame(f)).collect::<Result<Vec<_>>>()?
            } else {
                // a held pose: all four target poses the same (zero velocity at the end)
                vec![self.pose_from_frame(p)?; MODEL_POSES_PER_TOKEN]
            };
            let e = early
                .and_then(|e| e.get(i))
                .and_then(Value::as_u64)
                .map_or(TRANSITION_EARLY_BY, |e| (e as usize).min(MAX_TRANSITION_EARLY_BY_FRAMES));
            stages.push((target, Self::action_settings(e)));
        }
        // holding: the last pose of the last target, still
        let hold_target = vec![stages.last().unwrap().0[MODEL_POSES_PER_TOKEN - 1].clone(); MODEL_POSES_PER_TOKEN];
        let holds = req.get("hold").and_then(Value::as_u64).unwrap_or(1).min(4) as u32;
        self.crossing = None;
        self.action = Some(Action { stages, hold_target, next: 0, holds });
        Ok(())
    }

    fn action_settings(early: usize) -> TargetPoseInferenceParams {
        let mut settings = TargetPoseInferenceParams::new(early, 4);
        settings.allowed_token_counts = Some(ACTION_TOKENS.to_vec());
        settings
    }

    fn vault(&mut self, req: &Value) -> Result<()> {
        let origin = &req["origin"];
        let dir = &req["dir"];
        let center = self.to_runtime.point(Vec3::new(num(origin.get(0))?, 0., num(origin.get(1))?));
        let f = self.viewer_dir_to_runtime(num(dir.get(0))?, num(dir.get(1))?);
        let pivot = Transform::new(center, quat_from_axis_angle(Vec3::new(0., 0., 1.), (-f.x()).atan2(f.y())));
        let height = num(req.get("height"))?;
        let stages = if height < 0.5 {
            // Approach, tread and exit use the same walk target as ordinary locomotion.
            let walk = self.target(Gait::Walk, 1.25)?;
            [-1.2, 0., 1.2].into_iter().map(|y| {
                let mut settings = Self::action_settings(0);
                settings.allowed_token_counts = Some(vec![9, 10]);
                (place_target_poses(center + f * y, f, walk), settings)
            }).collect()
        } else {
            self.vaults.as_ref().context("missing vault clips")?.place(
            pivot, height, num(req.get("speed"))?)?
        };
        self.crossing = Some(vault::Crossing::new(&self.skeleton, pivot, height, num(req.get("half"))?, &stages)?);
        // Turning next to a box can put the entry behind the character.
        // Start directly toward the crossing instead of stepping backwards.
        let skip_entry = (stages[0].0[0][0].p - self.pose[0].p).dot(f) < -0.1;
        self.action = Some(Action { stages, next: usize::from(skip_entry), hold_target: vec![], holds: 0 });
        Ok(())
    }

    /// Generate toward the action pose when it was just requested or the last motion is ending.
    /// Returns None when there is no action (or it is over): steering decides then.
    fn maybe_generate_action(&mut self, dt: f32) -> Result<Option<Option<f64>>> {
        let Some(action) = &mut self.action else { return Ok(None) };
        if action.next > 0 && self.tag != 0 && self.player.time_to_transition() > dt as f64 {
            return Ok(Some(None)); // still moving into (or holding) a pose
        }
        let (target, settings) = if action.next < action.stages.len() {
            action.next += 1;
            self.tag = action.next as u8;
            action.stages[action.next - 1].clone()
        } else if action.holds > 0 {
            action.holds -= 1;
            self.tag = 255;
            (action.hold_target.clone(), Self::action_settings(TRANSITION_EARLY_BY))
        } else {
            self.action = None;
            self.crossing = None;
            self.ik.clear_pins();
            self.generated = None; // force a generation toward the steering target
            return Ok(None);
        };
        if settings.ik_pin_mask == ik_pin::LEFT_HAND {
            let pin = self.crossing.as_ref().context("missing obstacle")?.hand_pin(&self.skeleton)?;
            self.ik.capture_pins(&pin, settings.ik_pin_mask)?;
        } else if self.crossing.is_none() || self.tag != 3 {
            self.ik.capture_pins(&target[0], settings.ik_pin_mask)?;
        }
        let t0 = Instant::now();
        self.player.generate(&target, &settings, None)?;
        self.generated = None; // the playing motion is not a steering one
        Ok(Some(Some(t0.elapsed().as_secs_f64() * 1e3)))
    }

    /// A ground direction of the viewer (Y up; x, z) in runtime space (Z up; x, y).
    fn viewer_dir_to_runtime(&self, x: f32, z: f32) -> Vec3 {
        let v = self.to_runtime.vector(Vec3::new(x, 0.0, z));
        Vec3::new(v.x(), v.y(), 0.0).normalize()
    }

    fn control(&mut self, req: &Value) -> Result<()> {
        if let Some(d) = req.get("dir").and_then(Value::as_array) {
            let (x, z) = (num(d.first())?, num(d.get(1))?);
            if x * x + z * z > 1e-8 {
                self.dir = self.viewer_dir_to_runtime(x, z);
            }
        }
        if let Some(g) = req.get("gait").and_then(Value::as_str) {
            self.gait = Gait::parse(g)?;
        }
        if let Some(s) = req.get("speed").and_then(Value::as_f64) {
            self.speed = (s as f32).clamp(0.0, 4.0);
        }
        Ok(())
    }

    /// Generate when nothing is playing, the steering changed, or the transition point is near.
    fn maybe_generate(&mut self, dt: f32) -> Result<Option<f64>> {
        if self.action.is_some() || self.gait != Gait::Stop {
            self.turn = None;
        }
        if let Some(r) = self.maybe_generate_action(dt)? {
            return Ok(r);
        }
        let speed = if self.gait == Gait::Stop { 0.0 } else { self.speed };
        let changed = match self.generated {
            None => true,
            Some((d, g, s)) => {
                g != self.gait
                    || d.dot(self.dir).clamp(-1.0, 1.0).acos().to_degrees() > TURN_THRESHOLD_DEG
                    || (s - speed).abs() > SPEED_THRESHOLD
            }
        };
        if let Some(turn) = &self.turn {
            // Finish both footfalls before accepting another standing turn.
            if !turn.done() || !changed { return Ok(None); }
            self.turn = None;
        }
        if let (Gait::Stop, Some((from, Gait::Stop, _))) = (self.gait, self.generated) {
            let angle = from.cross(self.dir).z().atan2(from.dot(self.dir));
            if (15.0..=65.0).contains(&angle.to_degrees().abs()) {
                self.turn = turn::Turn::new(&self.skeleton, &self.pose, from, angle)?;
            }
        }
        if !changed && self.player.time_to_transition() > dt as f64 {
            return Ok(None);
        }
        let root = self.pose[0].p;
        let position = Vec3::new(root.x(), root.y(), 0.0);
        let lead = match (self.gait, self.generated) {
            // first stop request: a short step to come to a halt; afterwards stay in place
            (Gait::Stop, Some((_, g, _))) if g != Gait::Stop => STOP_LEAD,
            (Gait::Stop, _) => 0.0,
            _ => speed * LEAD_SECONDS,
        };
        let ground = position + self.dir * lead;
        let (dir, gait) = (self.dir, self.gait);
        let target = place_target_poses(ground, dir, self.target(gait, speed)?);
        let settings = self.settings.clone();
        let t0 = Instant::now();
        self.player.generate(&target, &settings, None)?;
        self.tag = 0;
        self.generated = Some((dir, gait, speed));
        Ok(Some(t0.elapsed().as_secs_f64() * 1e3))
    }

    fn step(&mut self, n: usize) -> Result<String> {
        let dt = 1.0 / FPS;
        let mut gens = Vec::new();
        let mut tags = Vec::with_capacity(n);
        let mut data = String::with_capacity(n * self.pose.len() * 4 * 9);
        for _ in 0..n {
            if let Some(ms) = self.maybe_generate(dt)? {
                gens.push(ms);
            }
            if !self.turn.as_ref().is_some_and(turn::Turn::done) {
                self.player.sample_into(dt, &mut self.pose)?;
                if let Some(turn) = &mut self.turn {
                    turn.apply(&self.skeleton, &mut self.pose);
                }
            }
            // Same order as Scene Preview: sample, ease in IK, record the corrected pose.
            let vault = self.crossing.as_ref().filter(|c| c.height >= 0.5);
            if let Some(crossing) = vault { crossing.guide(&mut self.pose); }
            if self.action.is_some() {
                let duration = self.player.playback_duration();
                let t = match (&self.crossing, self.tag) {
                    (Some(crossing), 3) => crossing.release(&self.pose),
                    _ => (1.0 - 2.0 * self.player.time_to_transition() / duration.max(1e-6)).clamp(0., 1.) as f32,
                };
                self.ik.apply(&mut self.pose, t * t * (3. - 2. * t))?;
            }
            if let Some(crossing) = vault { crossing.clear_rim(&self.skeleton, &mut self.pose); }
            self.player.record_pose(dt, &self.pose)?;
            if let Some(step) = self.crossing.as_ref().filter(|c| c.height < 0.5) {
                step.step_over(&self.skeleton, &mut self.pose);
            }
            tags.push(self.tag.to_string());
            // root back to the viewer's Y-up space; the other joints are local to their parents
            let root = self.from_runtime * self.pose[0];
            for v in root.p.0.iter().chain(root.q.iter()) {
                write!(data, "{v:.5},")?;
            }
            for t in &self.pose[1..] {
                for v in &t.q {
                    write!(data, "{v:.5},")?;
                }
            }
            self.frame += 1;
        }
        data.pop();
        let gens: Vec<String> = gens.iter().map(|g| format!("{g:.1}")).collect();
        Ok(format!(
            "{{\"type\":\"frames\",\"frame\":{},\"n\":{n},\"gens\":[{}],\"tags\":[{}],\"data\":[{data}]}}",
            self.frame - n as u64,
            gens.join(","),
            tags.join(",")
        ))
    }
}

fn num(v: Option<&Value>) -> Result<f32> {
    v.and_then(Value::as_f64)
        .map(|x| x as f32)
        .context("expected a number")
}

fn main() -> Result<()> {
    let precision = std::env::args().nth(1).unwrap_or_else(|| "bfloat16".into());
    let t0 = Instant::now();
    let mut engine = Engine::load(&precision)?;
    // the first generation is slower (kernel set-up): do it now, not on the first request
    engine.gait = Gait::Walk;
    engine.speed = 1.3;
    let warm = engine.maybe_generate(0.0)?.unwrap_or(0.0);
    engine.reset()?;
    let load_ms = t0.elapsed().as_secs_f64() * 1e3;
    eprintln!("chara-engine: {precision}, ready in {load_ms:.0} ms (first generation {warm:.1} ms)");

    let mut out = io::stdout().lock();
    let names = engine.skeleton.joint_names();
    let ready = json!({
        "type": "ready",
        "fps": FPS,
        "vaults": engine.vaults.is_some(),
        "precision": precision,
        "joints": names,
        "parents": engine.skeleton.parent_indices(),
        "load_ms": load_ms,
    });
    writeln!(out, "{ready}")?;
    out.flush()?;

    for line in io::stdin().lock().lines() {
        let line = line?;
        if line.trim().is_empty() {
            continue;
        }
        let reply: Result<Option<String>> = (|| {
            let req: Value = serde_json::from_str(&line)?;
            match req.get("cmd").and_then(Value::as_str) {
                Some("control") => engine.control(&req).map(|_| None),
                Some("step") => {
                    let n = req.get("n").and_then(Value::as_u64).unwrap_or(1).clamp(1, 120);
                    engine.step(n as usize).map(Some)
                }
                Some("reset") => engine.reset().map(|_| None),
                Some("vault") => engine.vault(&req).map(|_| None),
                Some("action") => engine.action(&req).map(|_| None),
                Some("quit") => std::process::exit(0),
                other => bail!("unknown cmd {other:?}"),
            }
        })();
        match reply {
            Ok(Some(s)) => writeln!(out, "{s}")?,
            Ok(None) => {}
            Err(e) => writeln!(out, "{}", json!({"type": "error", "message": format!("{e:#}")}))?,
        }
        out.flush()?;
    }
    Ok(())
}
