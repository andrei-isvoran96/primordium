import { initGPU } from './gpu/device.js';
import { makeParticleBuffer, makeParamsBuffer, packParams } from './gpu/buffers.js';
import { createPipelines, makeTrail } from './gpu/pipelines.js';
import { makeReadback, savePng } from './share/snapshot.js';
import { decode, readHash, writeHash, shareUrl } from './share/codec.js';
import { universeName } from './ui/names.js';
import { initChrome } from './ui/chrome.js';
import { initPanel } from './ui/panel.js';
import { initDashboard } from './ui/dashboard.js';
import { PALETTES } from './palettes.js';
import {
  DEFAULTS, EVOLVE_DEFAULTS, COUNT_TIERS, MAX_PARTICLES,
  mulberry32, randomMatrix, mutate, evolveMatrix, presetByName,
} from './sim/model.js';

const clamp = (x, a, b) => Math.max(a, Math.min(b, x));
const smoothstep = (x) => x * x * (3 - 2 * x);
const newSeed = () => (Math.random() * 0x100000000) >>> 0;
const DEFAULT_SEED = 0x9e3779b9;

// startup invariant: reproduction is reachable
if (!(EVOLVE_DEFAULTS.eBirth <= EVOLVE_DEFAULTS.eRepro && EVOLVE_DEFAULTS.eRepro <= EVOLVE_DEFAULTS.eMax))
  throw new Error('Evolve energy invariant violated');

const canvas = document.getElementById('c');
const DBG = location.search.includes('pmdebug'); // gated stats hook for verification only

main();

async function main() {
  let running = true;
  const gpu = await initGPU(canvas, (info) => { running = false; onDeviceLost(info); });
  if (!gpu.ok) return showFallback(gpu.reason);
  const { device, context, format } = gpu;
  const P = createPipelines(device, format);
  const params = makeParamsBuffer(device);

  // evolve buffers: energy-delta scratch + atomic stats + double-buffered readback
  const auxBuf = device.createBuffer({ size: MAX_PARTICLES * 4, usage: GPUBufferUsage.STORAGE });
  const statsBuf = device.createBuffer({
    size: 64, usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_SRC | GPUBufferUsage.COPY_DST,
  });
  const ZEROS15 = new Uint32Array(15); // words 0..14 (word 15 = cumulative births, never zeroed)
  const staging = [0, 1].map(() =>
    device.createBuffer({ size: 64, usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ }));
  const stagingBusy = [false, false];

  // ---- live state: the single source of truth ----
  const savedMode = localStorage.getItem('primordium_mode');
  const fromUrl = readHash();
  const startMode = fromUrl ? 'sandbox' : savedMode === 'sandbox' ? 'sandbox' : 'evolve';

  const state = {
    ...structuredParamDefaults(),
    mode: startMode,
    K: DEFAULTS.K,
    countTier: startMode === 'evolve' ? 1 : DEFAULTS.countTier, // evolve: 4000 for the 3rd pass
    count: 0,
    paletteIndex: DEFAULTS.paletteIndex,
    seed: DEFAULT_SEED,
    activePreset: 'Cells',
    A: presetByName('Cells').make(DEFAULTS.K),
    name: 'Cells',
    mutations: 0,
    evolve: { ...EVOLVE_DEFAULTS },
    frameCount: 0,
    mouse: [0.5, 0.5],
    mouseButton: 0,
    introOpacity: 0,
    introStart: performance.now(),
    introDur: 1.2,
    paused: false,
    pendingSnapshot: false,
  };

  if (startMode === 'evolve') {
    state.A = evolveMatrix(state.K, mulberry32(state.seed));
    state.activePreset = 'evolve';
    state.name = universeName(state.seed);
  } else if (fromUrl) {
    loadUniverse(fromUrl);
  }
  state.count = COUNT_TIERS[state.countTier];

  let particleBuf, computeBind, renderBind;
  let trailTex, trailView, blitBind, trailInit = false;
  let needSeed = startMode === 'evolve';
  let evolveStart = performance.now();

  rebuildParticles('uniform');

  // ---- app API ----
  const listeners = [];
  const notify = () => { chrome.setName(state.name); listeners.forEach((f) => f()); };
  const isEvolve = () => state.mode === 'evolve';

  let urlTimer = 0;
  const scheduleSyncUrl = () => { clearTimeout(urlTimer); urlTimer = setTimeout(syncUrl, 150); };

  const app = {
    state,
    onChange: (f) => listeners.push(f),

    setMode(m) {
      if (m === state.mode) return;
      state.mode = m;
      localStorage.setItem('primordium_mode', m);
      if (m === 'evolve') {
        state.A = evolveMatrix(state.K, mulberry32(state.seed));
        state.activePreset = 'evolve';
        state.name = universeName(state.seed);
        needSeed = true;
        evolveStart = performance.now();
        dashboard.reset();
        dashboard.show();
        chrome.setEvolve(true);
        chrome.toast('✺ Life begins — no one is steering this');
      } else {
        dashboard.hide();
        chrome.setEvolve(false);
      }
      coalesce(0.5);
      notify();
    },

    randomize() {
      state.seed = newSeed();
      state.A = isEvolve() ? evolveMatrix(state.K, mulberry32(state.seed))
        : randomMatrix(state.K, mulberry32(state.seed));
      state.activePreset = isEvolve() ? 'evolve' : null;
      state.name = universeName(state.seed);
      state.mutations = 0;
      rebuildParticles('uniform');
      if (isEvolve()) { needSeed = true; evolveStart = performance.now(); dashboard.reset(); }
      coalesce();
      syncUrl();
      notify();
    },

    mutate() {
      state.A = mutate(state.A, mulberry32(newSeed()));
      state.activePreset = null;
      state.mutations += 1;
      state.name = universeName((state.seed ^ Math.imul(state.mutations, 0x9e3779b9)) >>> 0);
      syncUrl();
      notify();
    },

    applyPreset(name) {
      const p = presetByName(name);
      Object.assign(state, structuredParamDefaults());
      if (p.params) Object.assign(state, p.params);
      state.K = p.K;
      state.seed = newSeed();
      state.A = p.make(p.K, mulberry32(state.seed));
      state.activePreset = name;
      state.name = name;
      state.mutations = 0;
      rebuildParticles('uniform');
      coalesce();
      syncUrl();
      notify();
    },

    setSpecies(K) {
      state.K = K;
      state.A = isEvolve() ? evolveMatrix(K, mulberry32(state.seed))
        : state.activePreset ? presetByName(state.activePreset).make(K, mulberry32(state.seed))
          : randomMatrix(K, mulberry32(state.seed));
      rebuildParticles('uniform');
      if (isEvolve()) { needSeed = true; dashboard.reset(); }
      coalesce(0.8);
      syncUrl();
      notify();
    },

    setCountTier(i, { animate = true, persist = true } = {}) {
      state.countTier = i;
      rebuildParticles('uniform');
      if (isEvolve()) { needSeed = true; if (animate) dashboard.reset(); }
      coalesce(animate ? 0.8 : 0.25);
      if (persist) syncUrl();
      notify();
    },

    setPalette(i) { state.paletteIndex = i; syncUrl(); notify(); },

    setParam(key, val) {
      state[key] = val;
      if (key === 'rMax' || key === 'forceScale' || key === 'frictionHalfLife') scheduleSyncUrl();
    },

    togglePause() { state.paused = !state.paused; return state.paused; },

    reseed() { // bring (new) life — used by Reseed button and on entering evolve
      state.seed = newSeed();
      state.A = evolveMatrix(state.K, mulberry32(state.seed));
      state.name = universeName(state.seed);
      rebuildParticles('uniform');
      needSeed = true;
      evolveStart = performance.now();
      dashboard.reset();
      coalesce();
      notify();
    },

    reset() {
      // restore the default landing world for the current mode (internally consistent)
      Object.assign(state, structuredParamDefaults());
      state.K = DEFAULTS.K;
      state.countTier = isEvolve() ? 1 : DEFAULTS.countTier;
      state.paletteIndex = DEFAULTS.paletteIndex;
      state.seed = isEvolve() ? newSeed() : DEFAULT_SEED;
      state.mutations = 0;
      if (isEvolve()) {
        state.A = evolveMatrix(state.K, mulberry32(state.seed));
        state.activePreset = 'evolve';
        state.name = universeName(state.seed);
        needSeed = true; evolveStart = performance.now(); dashboard.reset();
      } else {
        state.A = presetByName('Cells').make(DEFAULTS.K);
        state.activePreset = 'Cells';
        state.name = 'Cells';
      }
      rebuildParticles('uniform');
      coalesce();
      syncUrl();
      notify();
    },

    bigBang() {
      rebuildParticles('bigbang');
      if (isEvolve()) { needSeed = true; }
      coalesce();
      notify();
    },

    meteor() { meteorUntil = performance.now() + 850; chrome.toast('☄ Meteor strike'); },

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

    snapshot() { state.pendingSnapshot = true; chrome.toast('Capturing…'); },
  };

  const chrome = initChrome(app);
  const panel = initPanel(app);
  const dashboard = initDashboard(app);
  chrome.setName(state.name);
  chrome.setEvolve(isEvolve());
  if (isEvolve()) dashboard.show();

  // ---- GPU-bound helpers ----
  function rebuildParticles(seedMode) {
    state.count = Math.min(MAX_PARTICLES, COUNT_TIERS[state.countTier]);
    if (particleBuf) particleBuf.destroy();
    particleBuf = makeParticleBuffer(device, { count: state.count, K: state.K, seed: state.seed, mode: seedMode });
    computeBind = device.createBindGroup({
      layout: P.computeBGL,
      entries: [
        { binding: 0, resource: { buffer: particleBuf } },
        { binding: 1, resource: { buffer: params.buf } },
        { binding: 2, resource: { buffer: auxBuf } },
        { binding: 3, resource: { buffer: statsBuf } },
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
      entries: [{ binding: 0, resource: P.sampler }, { binding: 1, resource: trailView }],
    });
    trailInit = false;
  }

  function coalesce(dur = 1.2) { state.introStart = performance.now(); state.introDur = dur; }

  function universe() {
    return {
      K: state.K, seed: state.seed, beta: state.beta, rMax: state.rMax,
      forceScale: state.forceScale, frictionHalfLife: state.frictionHalfLife,
      paletteIndex: state.paletteIndex, countTier: state.countTier, A: state.A,
    };
  }
  function syncUrl() { writeHash(universe()); }

  function loadUniverse(u) {
    const fin = (x, d) => (Number.isFinite(x) ? x : d);
    state.K = clamp(u.K, 3, 7);
    state.seed = u.seed;
    state.A = u.A;
    state.beta = clamp(fin(u.beta, DEFAULTS.beta), 0, 0.98);
    state.rMax = clamp(fin(u.rMax, DEFAULTS.rMax), 0.04, 0.25);
    state.forceScale = clamp(fin(u.forceScale, DEFAULTS.forceScale), 0, 30);
    state.frictionHalfLife = clamp(fin(u.frictionHalfLife, DEFAULTS.frictionHalfLife), 0.02, 0.18);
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
  // a ring that follows the cursor while feeding (Evolve), so it reads as "drop food"
  const feedRing = document.createElement('div');
  feedRing.className = 'pm-feedring';
  document.body.appendChild(feedRing);
  const moveRing = (e) => { feedRing.style.left = `${e.clientX}px`; feedRing.style.top = `${e.clientY}px`; };

  canvas.addEventListener('pointermove', (e) => {
    pointerXY(e);
    if (state.mouseButton !== 0 && isEvolve()) moveRing(e);
  });
  canvas.addEventListener('pointerdown', (e) => {
    pointerXY(e);
    // Evolve: drag drops food (+1). Sandbox: push (+1) / pull with shift or right (-1).
    state.mouseButton = isEvolve() ? 1 : (e.shiftKey || e.button === 2 ? -1 : 1);
    canvas.setPointerCapture(e.pointerId);
    canvas.classList.add('pm-grabbing');
    if (isEvolve()) moveRing(e); // position now; the frame loop toggles visibility
  });
  const release = () => {
    state.mouseButton = 0;
    canvas.classList.remove('pm-grabbing');
  };
  canvas.addEventListener('pointerup', release);
  canvas.addEventListener('pointercancel', release);
  canvas.addEventListener('contextmenu', (e) => e.preventDefault());

  addEventListener('keydown', (e) => {
    if (e.metaKey || e.ctrlKey) return;
    if (e.target instanceof Element && e.target.closest('input,textarea,select,[contenteditable],button')) return;
    const k = e.key.toLowerCase();
    if (k === 'r') app.randomize();
    else if (k === 'm') app.mutate();
    else if (k === ' ') { e.preventDefault(); panel.updatePause(app.togglePause()); }
    else if (k === 's') app.snapshot();
    else if (k === 'c') app.share();
    else if (k === 'e') app.setMode(isEvolve() ? 'sandbox' : 'evolve');
    else if (k === 'f') chrome.toggleCounter();
    else if (k === '?' || k === '/') chrome.toggleHelp();
    else if (k === 'escape') { chrome.toggleHelp(false); panel.closePresets(); }
  });
  addEventListener('pointerdown', (e) => {
    if (!(e.target instanceof Element) || !e.target.closest('.pm-pop, .pm-btn')) panel.closePresets();
  }, true);

  new ResizeObserver(resize).observe(canvas);
  resize();
  if (!isEvolve()) syncUrl();
  coalesce();

  // ---- frame loop ----
  let last = performance.now();
  let fps = 60;
  let slowSince = 0;
  let cooldownUntil = 0;
  let meteorUntil = 0;

  function frame(now) {
    if (!running) return;
    resize();
    const dtms = now - last;
    last = now;
    if (dtms > 0 && dtms < 200) fps = fps * 0.9 + (1000 / dtms) * 0.1;
    state.frameCount++;

    // adaptive: drop one tier on a sustained dip, then cool down so it can't cascade
    if (now > cooldownUntil && fps < 45 && state.countTier > 0) {
      if (!slowSince) slowSince = now;
      else if (now - slowSince > 1200) {
        slowSince = 0; fps = 60; cooldownUntil = now + 3000;
        app.setCountTier(state.countTier - 1, { animate: false, persist: false });
        chrome.toast('Eased particle count to stay smooth');
      }
    } else slowSince = 0;

    const t = (now - state.introStart) / 1000;
    const dur = state.introDur || 1.2;
    state.introOpacity = clamp(t / (dur * 0.5), 0, 1);
    const ramp = smoothstep(clamp(t / dur, 0, 1));
    const evolving = isEvolve();

    // pointer: Drop Food in evolve (reuse mouse uniform), push/pull in sandbox
    const food = evolving && state.mouseButton !== 0;
    feedRing.classList.toggle('pm-feedring-on', food); // ring reflects the shader's food state
    const meteor = now < meteorUntil;
    packParams(params.f32, params.u32, {
      dt: state.dt, rMax: state.rMax, beta: state.beta,
      forceScale: state.forceScale * (evolving ? 1 : ramp),
      frictionFactor: Math.pow(0.5, state.dt / state.frictionHalfLife),
      spriteRadius: state.spriteRadius, fadeAlpha: state.fadeAlpha,
      introOpacity: state.introOpacity,
      mouse: state.mouse,
      mouseButton: meteor ? 0 : state.mouseButton,
      mouseRadius: food ? state.evolve.foodRadius : state.mouseRadius,
      mouseSigma: state.mouseSigma,
      mouseStrength: food ? state.evolve.foodStrength : state.mouseStrength,
      count: state.count, kTypes: state.K,
      palette: PALETTES[state.paletteIndex].rgb, A: state.A,
      evolve: meteor ? { ...state.evolve, S0: -120, Nstar: 0.001 } : state.evolve, // meteor: starve everything
      mode: evolving ? 1 : 0, frameCount: state.frameCount,
    });
    device.queue.writeBuffer(params.buf, 0, params.ab);

    // sample stats this frame? (only in evolve, only with a free staging buffer)
    let sampleIdx = -1;
    if (evolving && !state.paused && state.frameCount % 8 === 0) {
      if (!stagingBusy[0]) sampleIdx = 0; else if (!stagingBusy[1]) sampleIdx = 1;
    }

    const enc = device.createCommandEncoder();
    const wg = Math.ceil(state.count / 64);
    const pass = (pipeline) => {
      const cp = enc.beginComputePass();
      cp.setPipeline(pipeline);
      cp.setBindGroup(0, computeBind);
      cp.dispatchWorkgroups(wg);
      cp.end();
    };

    if (!state.paused) {
      if (evolving) {
        device.queue.writeBuffer(statsBuf, 0, ZEROS15); // zero counts; births (word 15) persist
        if (needSeed) { pass(P.seedLifePipeline); needSeed = false; }
        pass(P.sensePipeline);
        pass(P.evolveIntPipeline);
        pass(P.reproducePipeline);
        if (sampleIdx >= 0) enc.copyBufferToBuffer(statsBuf, 0, staging[sampleIdx], 0, 64);
      } else {
        pass(P.velPipeline);
        pass(P.intPipeline);
      }
    }

    // trail pass: decay then add glowing sprites
    const tp = enc.beginRenderPass({
      colorAttachments: [{
        view: trailView, loadOp: trailInit ? 'load' : 'clear',
        clearValue: { r: 0, g: 0, b: 0, a: 1 }, storeOp: 'store',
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

    const cur = context.getCurrentTexture();
    const bp = enc.beginRenderPass({
      colorAttachments: [{
        view: cur.createView(), loadOp: 'clear',
        clearValue: { r: 0, g: 0, b: 0, a: 1 }, storeOp: 'store',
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
      savePng(rb, format, state.name)
        .then(() => chrome.toast('Saved PNG'))
        .catch((e) => { console.warn('Snapshot failed:', e); chrome.toast('Snapshot failed'); });
    }

    if (sampleIdx >= 0) {
      const buf = staging[sampleIdx];
      stagingBusy[sampleIdx] = true;
      buf.mapAsync(GPUMapMode.READ)
        .then(() => {
          const a = new Uint32Array(buf.getMappedRange()).slice();
          buf.unmap();
          stagingBusy[sampleIdx] = false;
          onStats(a);
        })
        .catch(() => { stagingBusy[sampleIdx] = false; });
    }

    chrome.setFps(Math.round(fps), state.count);
    requestAnimationFrame(frame);
  }
  requestAnimationFrame(frame);

  // ---- evolve stats -> dashboard + narrative events ----
  function onStats(a) {
    const K = state.K;
    const counts = [];
    let total = 0;
    let geneWeighted = 0;
    for (let k = 0; k < K; k++) { counts[k] = a[k]; total += a[k]; geneWeighted += a[8 + k]; }
    const meanGene = total > 0 ? (geneWeighted / 1024) / total : 0.5;
    const perMean = counts.map((c, k) => (c > 0 ? (a[8 + k] / 1024) / c : 0));
    const elapsed = (performance.now() - evolveStart) / 1000;
    dashboard.update({ counts, total, cap: state.count, meanGene, perMean, births: a[15], elapsed });
    detectEvents(counts, total, meanGene);
    if (DBG) window.__pmStats = { counts: counts.slice(), total, cap: state.count, meanGene, births: a[15], elapsed };
  }

  // narrative toasts with cooldowns
  const ev = { cd: {}, prevProp: null, peak: 0, trough: 1e9, prevGene: null, gene20: [] };
  function cool(key, ms, now) { if ((ev.cd[key] || 0) > now) return false; ev.cd[key] = now + ms; return true; }
  function detectEvents(counts, total, meanGene) {
    const now = performance.now();
    const cap = state.count;
    const prop = counts.map((c) => (total > 0 ? c / total : 0));
    ev.peak = Math.max(ev.peak * 0.997, total); // slow-decaying peak
    ev.trough = Math.min(ev.trough * 1.003 + 1, total);

    if (total < ev.peak * 0.6 && ev.peak > cap * 0.35 && total < cap * 0.45 && cool('crash', 18000, now))
      chrome.toast('☄ Mass extinction — the world is crashing');
    else if (total > ev.trough * 1.6 && total > cap * 0.45 && cool('boom', 16000, now))
      chrome.toast('🌱 Life is bouncing back');

    const hex = (k) => PALETTES[state.paletteIndex].hex[k] || '#fff';

    // takeover
    let topK = 0; for (let k = 1; k < prop.length; k++) if (prop[k] > prop[topK]) topK = k;
    if (ev.prevProp && prop[topK] >= 0.5 && prop[topK] - (ev.prevProp[topK] ?? 0) >= 0.1 && cool('take' + topK, 22000, now))
      chrome.toast('One colour is taking over the soup', hex(topK));

    // species extinction (held a real share, now gone)
    if (ev.prevProp) for (let k = 0; k < prop.length; k++)
      if ((ev.prevProp[k] ?? 0) >= 0.06 && counts[k] === 0 && cool('ext' + k, 8000, now))
        chrome.toast('💀 A whole lineage just died out', hex(k));

    // gene sweeps
    ev.gene20.push({ now, g: meanGene });
    while (ev.gene20.length && now - ev.gene20[0].now > 12000) ev.gene20.shift();
    if (meanGene > 0.7 && (ev.prevGene ?? 0) <= 0.7 && cool('bold', 30000, now))
      chrome.toast('🔥 Survival of the boldest');
    else if (meanGene < 0.32 && (ev.prevGene ?? 1) >= 0.32 && cool('meek', 30000, now))
      chrome.toast('🍃 The meek inherit the soup');

    ev.prevProp = prop;
    ev.prevGene = meanGene;
  }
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
