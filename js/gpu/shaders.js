// All WGSL, as template-literal strings. The Particle and Params structs are
// shared verbatim across modules; their byte layout must match buffers.js exactly
// (offset table in .claude/project_state.md). Sandbox uses computeVelocity +
// integrate; Evolve uses senseAndForce + evolveIntegrate + reproduce (+ seedLife
// once on the Sandbox->Evolve transition). Both share one bind group.

const PARTICLE_STRUCT = /* wgsl */ `
struct Particle {
  pos    : vec2f,  // @0   position on the unit torus [0,1)
  vel    : vec2f,  // @8   velocity, world units / sim-second
  kind   : u32,    // @16  species index 0..K-1 (fixed physics)
  energy : f32,    // @20  Evolve: alive iff > 0  (was 'age', unused in Sandbox)
  gene   : f32,    // @24  Evolve: aggression g in [0,1]
  seed   : u32,    // @28  Evolve: persistent per-particle PCG state
};
`;

const PARAMS_STRUCT = /* wgsl */ `
struct Params {
  dt            : f32,            // 0
  rMax          : f32,            // 4
  beta          : f32,            // 8
  forceScale    : f32,            // 12
  frictionFactor: f32,            // 16
  spriteRadius  : f32,            // 20
  fadeAlpha     : f32,            // 24 (CPU-side via blend constant)
  introOpacity  : f32,            // 28
  mouse         : vec2f,          // 32  (Evolve: "Drop Food" centre)
  mouseButton   : f32,            // 40  (Evolve: food active)
  mouseRadius   : f32,            // 44  (Evolve: food radius)
  mouseStrength : f32,            // 48  (Evolve: food strength)
  mouseSigma    : f32,            // 52
  count         : u32,            // 56
  kTypes        : u32,            // 60
  palette       : array<vec4f,8>, // 64
  attract       : array<vec4f,16>,// 192  (-> 448)
  // ---- evolve scalar block @ 448 ----
  S0            : f32,            // 448
  Nstar         : f32,            // 452
  Fmax          : f32,            // 456
  rEat          : f32,            // 460
  M0            : f32,            // 464
  Mv            : f32,            // 468
  Mg            : f32,            // 472
  Aeat          : f32,            // 476
  eRepro        : f32,            // 480
  eBirth        : f32,            // 484
  eMax          : f32,            // 488
  geneSigma     : f32,            // 492
  speciesFlipP  : f32,            // 496
  birthJitter   : f32,            // 500
  mode          : u32,            // 504  (0 = sandbox, 1 = evolve)
  frameCount    : u32,            // 508  (-> 512 bytes)
};
`;

// Shared helpers (force kernel + matrix lookup) used by both compute modules.
const COMPUTE_HELPERS = /* wgsl */ `
fn forceFn(r: f32, a: f32, beta: f32) -> f32 {
  if (r < beta) { return r / beta - 1.0; }            // hard short-range repulsion
  if (r < 1.0)  { return a * (1.0 - abs(2.0 * r - 1.0 - beta) / (1.0 - beta)); }
  return 0.0;
}
// A is packed as array<vec4f,16>; component-indexing must be static, so select().
fn attract(ti: u32, tj: u32) -> f32 {
  let n = ti * P.kTypes + tj;
  let v = P.attract[n >> 2u];
  let m = n & 3u;
  return select(select(v.x, v.y, m == 1u), select(v.z, v.w, m == 3u), m >= 2u);
}
`;

// ---- SANDBOX compute: forces -> velocity, then integrate -> position ---------
export const SIM_WGSL = /* wgsl */ `
${PARTICLE_STRUCT}
${PARAMS_STRUCT}
@group(0) @binding(0) var<storage, read_write> particles : array<Particle>;
@group(0) @binding(1) var<uniform> P : Params;
${COMPUTE_HELPERS}

@compute @workgroup_size(64)
fn computeVelocity(@builtin(global_invocation_id) gid: vec3u) {
  let i = gid.x;
  if (i >= P.count) { return; }
  let pi = particles[i].pos;
  let ti = particles[i].kind;
  let rMax2 = P.rMax * P.rMax;
  var f = vec2f(0.0, 0.0);
  for (var j = 0u; j < P.count; j = j + 1u) {
    if (j == i) { continue; }
    var d = particles[j].pos - pi;
    d = d - round(d);
    let r2 = dot(d, d);
    if (r2 > 0.0 && r2 < rMax2) {
      let dist = sqrt(r2);
      let a = attract(ti, particles[j].kind);
      f += (d / dist) * forceFn(dist / P.rMax, a, P.beta);
    }
  }
  let acc = f * P.rMax * P.forceScale;
  var v = particles[i].vel * P.frictionFactor + acc * P.dt;
  if (P.mouseButton != 0.0) {
    var md = pi - P.mouse;
    md = md - round(md);
    let mr = length(md);
    if (mr > 1e-4 && mr < P.mouseRadius) {
      let falloff = exp(-(mr * mr) / (2.0 * P.mouseSigma * P.mouseSigma));
      v += (md / mr) * (P.mouseStrength * falloff * P.mouseButton);
    }
  }
  particles[i].vel = v;
}

@compute @workgroup_size(64)
fn integrate(@builtin(global_invocation_id) gid: vec3u) {
  let i = gid.x;
  if (i >= P.count) { return; }
  particles[i].pos = fract(particles[i].pos + particles[i].vel * P.dt);
}
`;

// ---- EVOLVE compute: ecosystem with energy, feeding, reproduction, death -----
export const EVOLVE_WGSL = /* wgsl */ `
${PARTICLE_STRUCT}
${PARAMS_STRUCT}
@group(0) @binding(0) var<storage, read_write> particles : array<Particle>;
@group(0) @binding(1) var<uniform> P : Params;
@group(0) @binding(2) var<storage, read_write> auxDelta : array<f32>;
@group(0) @binding(3) var<storage, read_write> stats : array<atomic<u32>, 16>;
${COMPUTE_HELPERS}

fn feedMult(g: f32) -> f32 { return 0.5 + 1.5 * g; } // linear benefit
fn geneCost(g: f32) -> f32 { return g * g; }         // quadratic cost -> interior optimum

fn pcg(s: u32) -> u32 {
  let state = s * 747796405u + 2891336453u;
  let word = ((state >> ((state >> 28u) + 4u)) ^ state) * 277803737u;
  return (word >> 22u) ^ word;
}
fn nextu(state: ptr<function, u32>) -> u32 { *state = pcg(*state); return *state; }
fn rand01(state: ptr<function, u32>) -> f32 { return f32(nextu(state)) / 4294967296.0; }
fn randNormal(state: ptr<function, u32>) -> f32 {
  let u1 = max(1e-7, rand01(state));
  let u2 = rand01(state);
  return sqrt(-2.0 * log(u1)) * cos(6.2831853 * u2);
}

// Pass A: read-only on particles. Writes vel + the per-particle energy delta.
@compute @workgroup_size(64)
fn senseAndForce(@builtin(global_invocation_id) gid: vec3u) {
  let i = gid.x;
  if (i >= P.count) { return; }
  if (particles[i].energy <= 0.0) { particles[i].vel = vec2f(0.0); auxDelta[i] = 0.0; return; }
  let pi = particles[i].pos;
  let ti = particles[i].kind;
  let gi = particles[i].gene;
  let rMax2 = P.rMax * P.rMax;
  var f = vec2f(0.0, 0.0);
  var nLocal = 0.0;
  var gain = 0.0;
  var loss = 0.0;
  for (var j = 0u; j < P.count; j = j + 1u) {
    if (j == i) { continue; }
    if (particles[j].energy <= 0.0) { continue; }   // corpses exert no force, are no food
    var d = particles[j].pos - pi;
    d = d - round(d);
    let r2 = dot(d, d);
    if (r2 > 0.0 && r2 < rMax2) {
      let dist = sqrt(r2);
      let tj = particles[j].kind;
      let aij = attract(ti, tj);
      f += (d / dist) * forceFn(dist / P.rMax, aij, P.beta);
      nLocal += 1.0;
      if (dist < P.rEat) {
        let aji = attract(tj, ti);
        let ov = 1.0 - dist / P.rEat;
        if (aij >= P.Aeat && aji < P.Aeat) { gain += P.Fmax * feedMult(gi) * ov; }            // i eats j
        if (aji >= P.Aeat && aij < P.Aeat) { loss += P.Fmax * feedMult(particles[j].gene) * ov; } // j eats i
      }
    }
  }
  let acc = f * P.rMax * P.forceScale;
  particles[i].vel = particles[i].vel * P.frictionFactor + acc * P.dt;

  if (P.mouseButton != 0.0) {                  // Drop Food: transient energy source
    var md = pi - P.mouse;
    md = md - round(md);
    let mr = length(md);
    if (mr < P.mouseRadius) { gain += P.mouseStrength * (1.0 - mr / P.mouseRadius); }
  }

  let ambient = P.S0 * max(0.0, 1.0 - nLocal / P.Nstar);
  auxDelta[i] = ambient + gain - loss;         // metabolism applied in integrate (needs final speed)
}

// Pass B: the only writer of energy/pos. Applies metabolism, kills, tallies stats.
@compute @workgroup_size(64)
fn evolveIntegrate(@builtin(global_invocation_id) gid: vec3u) {
  let i = gid.x;
  if (i >= P.count) { return; }
  if (particles[i].energy <= 0.0) { return; }
  let speed = length(particles[i].vel);
  let g = particles[i].gene;
  let metab = P.M0 + P.Mv * speed * speed + P.Mg * geneCost(g);
  let e = min(particles[i].energy + (auxDelta[i] - metab) * P.dt, P.eMax);
  particles[i].pos = fract(particles[i].pos + particles[i].vel * P.dt);
  if (e <= 0.0) {
    particles[i].energy = 0.0;                 // death; not counted, slot reusable
  } else {
    particles[i].energy = e;
    let k = particles[i].kind;
    atomicAdd(&stats[k], 1u);                   // living count
    atomicAdd(&stats[8u + k], u32(round(g * 1024.0))); // fixed-point gene sum
  }
}

// Pass C: dead slots adopt a fit parent's mutated gene. Atomic-free: each dead
// slot writes only itself; live parents are never written here.
@compute @workgroup_size(64)
fn reproduce(@builtin(global_invocation_id) gid: vec3u) {
  let i = gid.x;
  if (i >= P.count) { return; }
  if (particles[i].energy > 0.0) { return; }   // only dead slots act
  var s = particles[i].seed;
  let parent = nextu(&s) % P.count;
  if (parent != i && particles[parent].energy >= P.eRepro) {
    particles[i].pos = fract(particles[parent].pos + vec2f(randNormal(&s), randNormal(&s)) * P.birthJitter);
    particles[i].vel = particles[parent].vel * 0.5;
    particles[i].gene = clamp(particles[parent].gene + randNormal(&s) * P.geneSigma, 0.0, 1.0);
    let flip = rand01(&s) < P.speciesFlipP;
    particles[i].kind = select(particles[parent].kind, nextu(&s) % P.kTypes, flip);
    particles[i].energy = P.eBirth;
    atomicAdd(&stats[15], 1u);                  // cumulative births (word 15 never zeroed)
  }
  particles[i].seed = s;                       // advance even if no birth (no lockstep bias)
}

// One-shot: brings the current sandbox soup alive on the Sandbox->Evolve toggle.
@compute @workgroup_size(64)
fn seedLife(@builtin(global_invocation_id) gid: vec3u) {
  let i = gid.x;
  if (i >= P.count) { return; }
  var s = particles[i].seed;
  if (s == 0u) { s = (i * 2654435761u) | 1u; }
  particles[i].energy = P.eBirth + rand01(&s) * (P.eMax - P.eBirth) * 0.5;
  particles[i].gene = clamp(0.5 + randNormal(&s) * 0.12, 0.0, 1.0);
  particles[i].seed = s;
}
`;

// ---- render: one glowing instanced quad per particle ------------------------
export const SPRITE_WGSL = /* wgsl */ `
${PARTICLE_STRUCT}
${PARAMS_STRUCT}
@group(0) @binding(0) var<storage, read> particles : array<Particle>;
@group(0) @binding(1) var<uniform> P : Params;

struct VSOut {
  @builtin(position) clip : vec4f,
  @location(0) uv : vec2f,
  @location(1) tint : vec3f,
};

const CORNERS = array<vec2f,6>(
  vec2f(-1.0, -1.0), vec2f(1.0, -1.0), vec2f(-1.0, 1.0),
  vec2f(-1.0, 1.0),  vec2f(1.0, -1.0), vec2f(1.0, 1.0)
);

@vertex
fn vs(@builtin(vertex_index) vi: u32, @builtin(instance_index) ii: u32) -> VSOut {
  let pt = particles[ii];
  var out: VSOut;
  if (P.mode == 1u && pt.energy <= 0.0) {       // dead -> degenerate triangle, clipped away
    out.clip = vec4f(2.0, 2.0, 2.0, 1.0);
    out.uv = vec2f(0.0);
    out.tint = vec3f(0.0);
    return out;
  }
  var sizeScale = 1.0;
  var bright = 1.0;
  if (P.mode == 1u) {
    let eScale = clamp(pt.energy / P.eBirth, 0.35, 1.8);
    sizeScale = eScale;
    bright = mix(0.5, 1.0, pt.gene) * (0.6 + 0.4 * eScale); // brightness = the evolving gene
  }
  let corner = CORNERS[vi];
  let worldPos = pt.pos + corner * P.spriteRadius * sizeScale;
  let ndc = worldPos * 2.0 - 1.0;
  out.clip = vec4f(ndc.x, -ndc.y, 0.0, 1.0);
  out.uv = corner;
  out.tint = P.palette[pt.kind].rgb * bright * P.introOpacity;
  return out;
}

@fragment
fn fs(in: VSOut) -> @location(0) vec4f {
  let d = length(in.uv);
  let glow = clamp(1.0 - d, 0.0, 1.0);
  let a = glow * glow;
  return vec4f(in.tint * a, a);                 // premultiplied; additive (one,one)
}
`;

// ---- fullscreen: trail fade + tonemapped blit to the swapchain --------------
export const FULLSCREEN_WGSL = /* wgsl */ `
struct FSIn { @builtin(position) pos: vec4f, @location(0) uv: vec2f };

@vertex
fn vsTri(@builtin(vertex_index) vi: u32) -> FSIn {
  var p = array<vec2f,3>(vec2f(-1.0, -1.0), vec2f(3.0, -1.0), vec2f(-1.0, 3.0));
  let xy = p[vi];
  var out: FSIn;
  out.pos = vec4f(xy, 0.0, 1.0);
  out.uv = vec2f((xy.x + 1.0) * 0.5, (1.0 - xy.y) * 0.5);
  return out;
}

@fragment
fn fsFade(in: FSIn) -> @location(0) vec4f {
  return vec4f(0.0, 0.0, 0.0, 1.0);
}

@group(0) @binding(0) var samp : sampler;
@group(0) @binding(1) var tex  : texture_2d<f32>;

@fragment
fn fsBlit(in: FSIn) -> @location(0) vec4f {
  let c = textureSample(tex, samp, in.uv).rgb;
  let mapped = c / (c + vec3f(1.0));            // Reinhard tonemap
  return vec4f(mapped, 1.0);
}
`;
