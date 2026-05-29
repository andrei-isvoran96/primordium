// GPU buffers and the CPU-side packing of the params uniform. The byte layout
// here MUST match the WGSL structs in shaders.js exactly.
import { mulberry32 } from '../sim/model.js';

export const PARTICLE_STRIDE = 32; // bytes: pos(8) vel(8) kind(4) age(4) pad(8)
export const PARAMS_SIZE = 448; // bytes

// Seed a fresh particle buffer. `mode: 'bigbang'` packs everything into a tight
// cluster at the centre so it explodes outward; otherwise positions are uniform.
export function makeParticleBuffer(device, { count, K, seed, mode = 'uniform' }) {
  const buf = device.createBuffer({
    size: count * PARTICLE_STRIDE,
    usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST | GPUBufferUsage.COPY_SRC,
    mappedAtCreation: true,
  });
  const range = buf.getMappedRange();
  const f = new Float32Array(range);
  const u = new Uint32Array(range);
  const rng = mulberry32(seed >>> 0);
  for (let i = 0; i < count; i++) {
    const b = i * 8;
    let x, y;
    if (mode === 'bigbang') {
      const ang = rng() * Math.PI * 2;
      const rad = 0.03 * Math.sqrt(rng());
      x = 0.5 + Math.cos(ang) * rad;
      y = 0.5 + Math.sin(ang) * rad;
    } else {
      x = rng();
      y = rng();
    }
    f[b + 0] = x;
    f[b + 1] = y;
    f[b + 2] = 0; // vel.x
    f[b + 3] = 0; // vel.y
    u[b + 4] = i % K; // kind — evenly split across species
    f[b + 5] = 0; // age
    f[b + 6] = 0; // pad
    f[b + 7] = 0;
  }
  buf.unmap();
  if (buf.size !== count * PARTICLE_STRIDE) throw new Error('particle stride mismatch');
  return buf;
}

export function makeParamsBuffer(device) {
  const ab = new ArrayBuffer(PARAMS_SIZE);
  return {
    buf: device.createBuffer({
      size: PARAMS_SIZE,
      usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
    }),
    ab,
    f32: new Float32Array(ab),
    u32: new Uint32Array(ab),
  };
}

// Pack the live parameters into the aliased Float32/Uint32 views.
// `A` is the K×K matrix; `palette` is an array of [r,g,b] in 0..1.
export function packParams(f, u, p) {
  f[0] = p.dt;
  f[1] = p.rMax;
  f[2] = p.beta;
  f[3] = p.forceScale;
  f[4] = p.frictionFactor;
  f[5] = p.spriteRadius;
  f[6] = p.fadeAlpha;
  f[7] = p.introOpacity;
  f[8] = p.mouse[0];
  f[9] = p.mouse[1];
  f[10] = p.mouseButton;
  f[11] = p.mouseRadius;
  f[12] = p.mouseStrength;
  f[13] = p.mouseSigma;
  u[14] = p.count;
  u[15] = p.kTypes;

  // palette: array<vec4f,8> at float word 16
  for (let k = 0; k < 8; k++) {
    const c = p.palette[k] || [0, 0, 0];
    const o = 16 + k * 4;
    f[o] = c[0];
    f[o + 1] = c[1];
    f[o + 2] = c[2];
    f[o + 3] = 1;
  }

  // attract: array<vec4f,16> at float word 48; flat index n = i*K + j
  const K = p.kTypes;
  for (let n = 0; n < 64; n++) f[48 + n] = 0;
  for (let i = 0; i < K; i++)
    for (let j = 0; j < K; j++) f[48 + i * K + j] = p.A[i][j];
}
