// All WGSL, as template-literal strings. Two structs are shared verbatim
// between the compute and render modules (their byte layout must match the JS
// in buffers.js exactly — see project_state.md for the offset table).

const PARTICLE_STRUCT = /* wgsl */ `
struct Particle {
  pos  : vec2f,   // @0   position on the unit torus [0,1)
  vel  : vec2f,   // @8   velocity, world units / sim-second
  kind : u32,     // @16  species index 0..K-1
  age  : f32,     // @20  seconds alive
  pad  : vec2f,   // @24  -> stride 32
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
  fadeAlpha     : f32,            // 24 (unused on GPU; fade is done via blend constant)
  introOpacity  : f32,            // 28
  mouse         : vec2f,          // 32
  mouseButton   : f32,            // 40
  mouseRadius   : f32,            // 44
  mouseStrength : f32,            // 48
  mouseSigma    : f32,            // 52
  count         : u32,            // 56
  kTypes        : u32,            // 60
  palette       : array<vec4f,8>, // 64
  attract       : array<vec4f,16>,// 192  (-> 448 bytes total)
};
`;

// ---- compute: forces -> velocity, then integrate -> position ----------------
export const SIM_WGSL = /* wgsl */ `
${PARTICLE_STRUCT}
${PARAMS_STRUCT}
@group(0) @binding(0) var<storage, read_write> particles : array<Particle>;
@group(0) @binding(1) var<uniform> P : Params;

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
    d = d - round(d);                         // toroidal minimum image on unit torus
    let r2 = dot(d, d);
    if (r2 > 0.0 && r2 < rMax2) {
      let dist = sqrt(r2);
      let a = attract(ti, particles[j].kind);
      f += (d / dist) * forceFn(dist / P.rMax, a, P.beta);
    }
  }
  let acc = f * P.rMax * P.forceScale;        // scale-invariant acceleration
  var v = particles[i].vel * P.frictionFactor + acc * P.dt;

  if (P.mouseButton != 0.0) {                 // pointer force well (+1 repel, -1 attract)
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
  var p = particles[i].pos + particles[i].vel * P.dt;
  particles[i].pos = fract(p);                // wrap into [0,1)
  particles[i].age = particles[i].age + P.dt;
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
  let corner = CORNERS[vi];
  let worldPos = pt.pos + corner * P.spriteRadius;
  let ndc = worldPos * 2.0 - 1.0;
  var out: VSOut;
  out.clip = vec4f(ndc.x, -ndc.y, 0.0, 1.0);   // y-down world
  out.uv = corner;
  out.tint = P.palette[pt.kind].rgb * P.introOpacity;
  return out;
}

@fragment
fn fs(in: VSOut) -> @location(0) vec4f {
  let d = length(in.uv);
  let glow = clamp(1.0 - d, 0.0, 1.0);
  let a = glow * glow;                         // soft radial falloff
  return vec4f(in.tint * a, a);                // premultiplied; additive (one,one)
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

// Output is ignored: the fade is dst *= (1 - blendConstant), set on the encoder.
@fragment
fn fsFade(in: FSIn) -> @location(0) vec4f {
  return vec4f(0.0, 0.0, 0.0, 1.0);
}

@group(0) @binding(0) var samp : sampler;
@group(0) @binding(1) var tex  : texture_2d<f32>;

@fragment
fn fsBlit(in: FSIn) -> @location(0) vec4f {
  let c = textureSample(tex, samp, in.uv).rgb;
  let mapped = c / (c + vec3f(1.0));           // Reinhard tonemap tames additive overshoot
  return vec4f(mapped, 1.0);
}
`;
