import { initGPU } from './gpu/device.js';
import { makeParticleBuffer, makeParamsBuffer, packParams } from './gpu/buffers.js';
import { createPipelines, makeTrail } from './gpu/pipelines.js';
import { makeReadback, savePng } from './share/snapshot.js';
import { decode, readHash, writeHash, shareUrl } from './share/codec.js';
import { universeName } from './ui/names.js';
import { initChrome } from './ui/chrome.js';
import { initPanel } from './ui/panel.js';
import { PALETTES } from './palettes.js';
import {
  DEFAULTS, COUNT_TIERS, MAX_PARTICLES, mulberry32, randomMatrix, mutate, presetByName,
} from './sim/model.js';

const clamp = (x, a, b) => Math.max(a, Math.min(b, x));
const smoothstep = (x) => x * x * (3 - 2 * x);
const newSeed = () => (Math.random() * 0x100000000) >>> 0;
const DEFAULT_SEED = 0x9e3779b9; // curated, consistent landing universe

const canvas = document.getElementById('c');

main();

async function main() {
  const gpu = await initGPU(canvas, onDeviceLost);
  if (!gpu.ok) return showFallback(gpu.reason);
  const { device, context, format } = gpu;
  const P = createPipelines(device, format);
  const params = makeParamsBuffer(device);

  // ---- live state: the single source of truth ----
  const state = {
    ...structuredParamDefaults(),
    K: DEFAULTS.K,
    countTier: DEFAULTS.countTier,
    count: COUNT_TIERS[DEFAULTS.countTier],
    paletteIndex: DEFAULTS.paletteIndex,
    seed: DEFAULT_SEED,
    activePreset: 'Cells',
    A: presetByName('Cells').make(DEFAULTS.K),
    name: 'Cells',
    mouse: [0.5, 0.5],
    mouseButton: 0,
    introOpacity: 0,
    introStart: performance.now(),
    paused: false,
    pendingSnapshot: false,
  };

  // A shared link overrides the curated default.
  const fromUrl = readHash();
  if (fromUrl) loadUniverse(fromUrl);

  let particleBuf, computeBind, renderBind;
  let trailTex, trailView, blitBind, trailInit = false;

  rebuildParticles('uniform');

  // ---- app API the UI talks to (no duplicated state) ----
  const listeners = [];
  const notify = () => {
    chrome.setName(state.name);
    listeners.forEach((f) => f());
  };

  const app = {
    state,
    onChange: (f) => listeners.push(f),

    randomize() {
      state.seed = newSeed();
      state.A = randomMatrix(state.K, mulberry32(state.seed));
      state.activePreset = null;
      state.name = universeName(state.seed);
      rebuildParticles('uniform');
      coalesce();
      syncUrl();
      notify();
    },

    mutate() {
      // keep the same particles so you watch THIS world morph
      state.A = mutate(state.A, mulberry32(newSeed()));
      state.activePreset = null;
      if (state.name && !state.name.includes('·')) state.name = universeName(state.seed);
      syncUrl();
      notify();
    },

    applyPreset(name) {
      const p = presetByName(name);
      Object.assign(state, structuredParamDefaults()); // consistent base per preset
      if (p.params) Object.assign(state, p.params);
      state.K = p.K;
      state.seed = newSeed();
      state.A = p.make(p.K, mulberry32(state.seed));
      state.activePreset = name;
      state.name = name;
      rebuildParticles('uniform');
      coalesce();
      syncUrl();
      notify();
    },

    setSpecies(K) {
      state.K = K;
      state.A = state.activePreset
        ? presetByName(state.activePreset).make(K, mulberry32(state.seed))
        : randomMatrix(K, mulberry32(state.seed));
      rebuildParticles('uniform');
      coalesce(0.8);
      syncUrl();
      notify();
    },

    setCountTier(i) {
      state.countTier = i;
      rebuildParticles('uniform');
      coalesce(0.8);
      syncUrl();
      notify();
    },

    setPalette(i) {
      state.paletteIndex = i;
      syncUrl();
      notify();
    },

    setParam(key, val) {
      state[key] = val;
      if (key === 'rMax' || key === 'forceScale' || key === 'frictionHalfLife') syncUrl();
    },

    togglePause() {
      state.paused = !state.paused;
      return state.paused;
    },

    reset() {
      Object.assign(state, structuredParamDefaults());
      coalesce();
      syncUrl();
      notify();
    },

    bigBang() {
      rebuildParticles('bigbang');
      coalesce();
      notify();
    },

    async share() {
      const url = shareUrl(universe());
      syncUrl();
      try {
        await navigator.clipboard.writeText(url);
        chrome.toast('Link copied — every universe is a permalink');
      } catch {
        chrome.toast('Share link is in your address bar');
      }
    },

    snapshot() {
      state.pendingSnapshot = true;
      chrome.toast('Capturing…');
    },
  };

  const chrome = initChrome(app);
  const panel = initPanel(app);
  chrome.setName(state.name);

  // ---- helpers bound to GPU resources ----
  function rebuildParticles(mode) {
    state.count = Math.min(MAX_PARTICLES, COUNT_TIERS[state.countTier]);
    if (particleBuf) particleBuf.destroy();
    particleBuf = makeParticleBuffer(device, {
      count: state.count, K: state.K, seed: state.seed, mode,
    });
    computeBind = device.createBindGroup({
      layout: P.computeBGL,
      entries: [
        { binding: 0, resource: { buffer: particleBuf } },
        { binding: 1, resource: { buffer: params.buf } },
      ],
    });
    renderBind = device.createBindGroup({
      layout: P.renderBGL,
      entries: [
        { binding: 0, resource: { buffer: particleBuf } },
        { binding: 1, resource: { buffer: params.buf } },
      ],
    });
  }

  function resize() {
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    const w = clamp(Math.floor(canvas.clientWidth * dpr), 1, 8192);
    const h = clamp(Math.floor(canvas.clientHeight * dpr), 1, 8192);
    if (w === canvas.width && h === canvas.height && trailTex) return;
    canvas.width = w;
    canvas.height = h;
    if (trailTex) trailTex.destroy();
    trailTex = makeTrail(device, w, h);
    trailView = trailTex.createView();
    blitBind = device.createBindGroup({
      layout: P.blitBGL,
      entries: [
        { binding: 0, resource: P.sampler },
        { binding: 1, resource: trailView },
      ],
    });
    trailInit = false;
  }

  function coalesce(dur = 1.2) {
    state.introStart = performance.now();
    state.introDur = dur;
  }

  function universe() {
    return {
      K: state.K, seed: state.seed, beta: state.beta, rMax: state.rMax,
      forceScale: state.forceScale, frictionHalfLife: state.frictionHalfLife,
      paletteIndex: state.paletteIndex, countTier: state.countTier, A: state.A,
    };
  }
  function syncUrl() { writeHash(universe()); }

  function loadUniverse(u) {
    state.K = u.K;
    state.seed = u.seed;
    state.A = u.A;
    state.beta = u.beta;
    state.rMax = u.rMax;
    state.forceScale = u.forceScale;
    state.frictionHalfLife = u.frictionHalfLife;
    state.paletteIndex = clamp(u.paletteIndex, 0, PALETTES.length - 1);
    state.countTier = clamp(u.countTier, 0, COUNT_TIERS.length - 1);
    state.count = COUNT_TIERS[state.countTier];
    state.activePreset = null;
    state.name = universeName(u.seed);
  }

  // ---- input ----
  function pointerXY(e) {
    const r = canvas.getBoundingClientRect();
    state.mouse[0] = clamp((e.clientX - r.left) / r.width, 0, 1);
    state.mouse[1] = clamp((e.clientY - r.top) / r.height, 0, 1);
  }
  canvas.addEventListener('pointermove', pointerXY);
  canvas.addEventListener('pointerdown', (e) => {
    pointerXY(e);
    state.mouseButton = e.shiftKey || e.button === 2 ? -1 : 1; // pull vs push
    canvas.setPointerCapture(e.pointerId);
    canvas.classList.add('pm-grabbing');
  });
  const release = () => { state.mouseButton = 0; canvas.classList.remove('pm-grabbing'); };
  canvas.addEventListener('pointerup', release);
  canvas.addEventListener('pointercancel', release);
  canvas.addEventListener('contextmenu', (e) => e.preventDefault());

  addEventListener('keydown', (e) => {
    if (e.target.tagName === 'INPUT' || e.metaKey || e.ctrlKey) return;
    const k = e.key.toLowerCase();
    if (k === 'r') app.randomize();
    else if (k === 'm') app.mutate();
    else if (k === ' ') { e.preventDefault(); panel.updatePause(app.togglePause()); }
    else if (k === 's') app.snapshot();
    else if (k === 'c') app.share();
    else if (k === 'f') chrome.toggleCounter();
    else if (k === '?' || k === '/') chrome.toggleHelp();
    else if (k === 'escape') chrome.toggleHelp(false);
  });

  new ResizeObserver(resize).observe(canvas);
  resize();
  syncUrl();
  coalesce();

  // ---- frame loop ----
  let last = performance.now();
  let fps = 60;
  let slowSince = 0;

  function frame(now) {
    resize();
    const dtms = now - last;
    last = now;
    if (dtms > 0 && dtms < 200) fps = fps * 0.9 + (1000 / dtms) * 0.1;

    // adaptive: drop a tier if we can't hold ~60fps
    if (fps < 45 && state.countTier > 0) {
      if (!slowSince) slowSince = now;
      else if (now - slowSince > 1200) {
        slowSince = 0;
        app.setCountTier(state.countTier - 1);
        chrome.toast('Eased particle count to stay smooth');
      }
    } else slowSince = 0;

    const t = (now - state.introStart) / 1000;
    const dur = state.introDur || 1.2;
    state.introOpacity = clamp(t / (dur * 0.5), 0, 1);
    const ramp = smoothstep(clamp(t / dur, 0, 1));

    packParams(params.f32, params.u32, {
      dt: state.dt, rMax: state.rMax, beta: state.beta,
      forceScale: state.forceScale * ramp,
      frictionFactor: Math.pow(0.5, state.dt / state.frictionHalfLife),
      spriteRadius: state.spriteRadius, fadeAlpha: state.fadeAlpha,
      introOpacity: state.introOpacity,
      mouse: state.mouse, mouseButton: state.mouseButton,
      mouseRadius: state.mouseRadius, mouseSigma: state.mouseSigma, mouseStrength: state.mouseStrength,
      count: state.count, kTypes: state.K,
      palette: PALETTES[state.paletteIndex].rgb, A: state.A,
    });
    device.queue.writeBuffer(params.buf, 0, params.ab);

    const enc = device.createCommandEncoder();

    if (!state.paused) {
      const wg = Math.ceil(state.count / 64);
      let cp = enc.beginComputePass();
      cp.setPipeline(P.velPipeline);
      cp.setBindGroup(0, computeBind);
      cp.dispatchWorkgroups(wg);
      cp.end();
      cp = enc.beginComputePass();
      cp.setPipeline(P.intPipeline);
      cp.setBindGroup(0, computeBind);
      cp.dispatchWorkgroups(wg);
      cp.end();
    }

    // trail pass: decay then add glowing sprites
    const tp = enc.beginRenderPass({
      colorAttachments: [{
        view: trailView,
        loadOp: trailInit ? 'load' : 'clear',
        clearValue: { r: 0, g: 0, b: 0, a: 1 },
        storeOp: 'store',
      }],
    });
    tp.setPipeline(P.fadePipeline);
    const fa = state.fadeAlpha;
    tp.setBlendConstant({ r: fa, g: fa, b: fa, a: fa });
    tp.draw(3);
    tp.setPipeline(P.spritePipeline);
    tp.setBindGroup(0, renderBind);
    tp.draw(6, state.count);
    tp.end();
    trailInit = true;

    // blit (tonemap) to the swapchain
    const cur = context.getCurrentTexture();
    const bp = enc.beginRenderPass({
      colorAttachments: [{
        view: cur.createView(),
        loadOp: 'clear',
        clearValue: { r: 0, g: 0, b: 0, a: 1 },
        storeOp: 'store',
      }],
    });
    bp.setPipeline(P.blitPipeline);
    bp.setBindGroup(0, blitBind);
    bp.draw(3);
    bp.end();

    let rb = null;
    if (state.pendingSnapshot) {
      rb = makeReadback(device, canvas.width, canvas.height);
      enc.copyTextureToBuffer(
        { texture: cur },
        { buffer: rb.buffer, bytesPerRow: rb.bytesPerRow, rowsPerImage: canvas.height },
        { width: canvas.width, height: canvas.height },
      );
    }

    device.queue.submit([enc.finish()]);

    if (rb) {
      state.pendingSnapshot = false;
      savePng(rb, format, state.name).then(() => chrome.toast('Saved PNG'));
    }

    chrome.setFps(Math.round(fps), state.count);
    requestAnimationFrame(frame);
  }
  requestAnimationFrame(frame);
}

function structuredParamDefaults() {
  return {
    rMax: DEFAULTS.rMax, beta: DEFAULTS.beta, forceScale: DEFAULTS.forceScale,
    frictionHalfLife: DEFAULTS.frictionHalfLife, dt: DEFAULTS.dt,
    spriteRadius: DEFAULTS.spriteRadius, fadeAlpha: DEFAULTS.fadeAlpha,
    mouseRadius: DEFAULTS.mouseRadius, mouseSigma: DEFAULTS.mouseSigma,
    mouseStrength: DEFAULTS.mouseStrength,
  };
}

function onDeviceLost(info) {
  console.warn('WebGPU device lost:', info.message);
  const f = document.getElementById('pm-fallback');
  if (f) {
    f.querySelector('.pm-fallback-msg').textContent =
      'The GPU connection was lost. Reload to bring the soup back to life.';
    f.hidden = false;
  }
}

function showFallback(reason) {
  const f = document.getElementById('pm-fallback');
  const msg = {
    'no-webgpu': 'Primordium runs on WebGPU. Open it in the latest Chrome, Edge, Safari 18+, or Firefox to watch life emerge.',
    'no-adapter': 'Your browser knows WebGPU but no graphics adapter is available — it may be blocked. Try another browser or enable hardware acceleration.',
    'init-error': "Couldn't start the GPU. Reload, or try a different browser.",
  }[reason] || 'WebGPU is unavailable in this browser.';
  if (f) {
    f.querySelector('.pm-fallback-msg').textContent = msg;
    f.hidden = false;
  }
}
