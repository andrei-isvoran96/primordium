// The floating glass control panel. It writes straight into app state via the
// app.* methods — no duplicated state. A set of "syncers" pull live values back
// into the controls whenever the universe changes from elsewhere (a preset, a
// shared link, an adaptive downshift).
import { PALETTES } from '../palettes.js';
import { PRESETS, COUNT_TIERS, TIER_LABELS } from '../sim/model.js';

const el = (tag, cls, text) => {
  const n = document.createElement(tag);
  if (cls) n.className = cls;
  if (text != null) n.textContent = text;
  return n;
};

export function initPanel(app) {
  const syncers = [];
  const sync = () => syncers.forEach((f) => f());

  const panel = el('div', 'pm-panel');

  // ---- Tier 1: always-visible action row ----
  const row = el('div', 'pm-row');
  const btn = (icon, label, onClick, key) => {
    const b = el('button', 'pm-btn');
    b.innerHTML = `<span class="pm-ico">${icon}</span><span class="pm-lbl">${label}</span>`;
    if (key) b.title = `${label} (${key})`;
    b.addEventListener('click', onClick);
    row.appendChild(b);
    return b;
  };

  btn('🎲', 'Randomize', () => app.randomize(), 'R');
  btn('✦', 'Mutate', () => app.mutate(), 'M');
  const pauseBtn = btn('⏸', 'Pause', () => updatePause(app.togglePause()), 'Space');
  function updatePause(paused) {
    pauseBtn.querySelector('.pm-ico').textContent = paused ? '▶' : '⏸';
    pauseBtn.querySelector('.pm-lbl').textContent = paused ? 'Play' : 'Pause';
  }
  const presetBtn = btn('❖', 'Presets', () => presetPop.classList.toggle('pm-pop-open'));
  btn('↗', 'Share', () => app.share(), 'C');
  btn('◎', 'Snapshot', () => app.snapshot(), 'S');
  const tuneBtn = btn('⚙', 'Tune', () => {
    const open = panel.classList.toggle('pm-tuned');
    tuneBtn.classList.toggle('pm-btn-active', open);
  });
  panel.appendChild(row);

  // Presets popover (anchored above the row). It lives inside the Presets button,
  // so stop clicks inside it from bubbling to the button's open/close toggle.
  const presetPop = el('div', 'pm-pop');
  presetPop.addEventListener('click', (e) => e.stopPropagation());
  PRESETS.forEach((p) => {
    const b = el('button', 'pm-pop-item', p.name);
    b.addEventListener('click', () => {
      app.applyPreset(p.name);
      presetPop.classList.remove('pm-pop-open');
    });
    presetPop.appendChild(b);
  });
  presetBtn.appendChild(presetPop);

  // ---- Tier 2: collapsible tuning drawer ----
  const drawer = el('div', 'pm-drawer');

  const group = (title) => {
    const g = el('div', 'pm-group');
    g.appendChild(el('div', 'pm-group-title', title));
    drawer.appendChild(g);
    return g;
  };

  // segmented control
  const segmented = (parent, label, options, getIndex, onPick) => {
    const wrap = el('div', 'pm-field');
    wrap.appendChild(el('label', 'pm-field-label', label));
    const seg = el('div', 'pm-seg');
    const buttons = options.map((opt, i) => {
      const b = el('button', 'pm-seg-btn', opt);
      b.addEventListener('click', () => onPick(i));
      seg.appendChild(b);
      return b;
    });
    wrap.appendChild(seg);
    parent.appendChild(wrap);
    syncers.push(() => {
      const idx = getIndex();
      buttons.forEach((b, i) => b.classList.toggle('pm-seg-on', i === idx));
    });
  };

  // slider mapping slider-units <-> raw value via to()/from()
  const slider = (parent, label, min, max, step, getRaw, setRaw) => {
    const wrap = el('div', 'pm-field');
    const head = el('div', 'pm-field-head');
    head.appendChild(el('label', 'pm-field-label', label));
    const val = el('span', 'pm-field-val');
    head.appendChild(val);
    wrap.appendChild(head);
    const input = el('input', 'pm-slider');
    input.type = 'range';
    input.min = min;
    input.max = max;
    input.step = step;
    input.setAttribute('aria-label', label);
    input.addEventListener('input', () => {
      setRaw(parseFloat(input.value));
      val.textContent = (+input.value).toFixed(step < 0.01 ? 3 : step < 1 ? 2 : 0);
    });
    wrap.appendChild(input);
    parent.appendChild(wrap);
    syncers.push(() => {
      const v = getRaw();
      input.value = v;
      val.textContent = (+v).toFixed(step < 0.01 ? 3 : step < 1 ? 2 : 0);
    });
  };

  const life = group('Life');
  segmented(life, 'Species', ['3', '4', '5', '6', '7'], () => app.state.K - 3, (i) => app.setSpecies(i + 3));
  segmented(life, 'Particles', TIER_LABELS, () => app.state.countTier, (i) => app.setCountTier(i));

  const physics = group('Physics');
  slider(physics, 'Speed', 0.005, 0.05, 0.001, () => app.state.dt, (v) => app.setParam('dt', v));
  slider(physics, 'Force', 0, 30, 0.5, () => app.state.forceScale, (v) => app.setParam('forceScale', v));
  slider(physics, 'Liveliness', 0.02, 0.18, 0.005, () => app.state.frictionHalfLife, (v) => app.setParam('frictionHalfLife', v));
  slider(physics, 'Range', 0.04, 0.25, 0.005, () => app.state.rMax, (v) => app.setParam('rMax', v));

  const look = group('Look');
  // Trail: higher slider = longer trail = smaller fadeAlpha (inverted)
  slider(look, 'Trail', 0, 1, 0.02,
    () => (0.26 - app.state.fadeAlpha) / 0.24,
    (t) => app.setParam('fadeAlpha', 0.26 - 0.24 * t));
  slider(look, 'Glow', 0.003, 0.014, 0.0005, () => app.state.spriteRadius, (v) => app.setParam('spriteRadius', v));

  const palWrap = el('div', 'pm-field');
  palWrap.appendChild(el('label', 'pm-field-label', 'Palette'));
  const swatches = el('div', 'pm-swatches');
  const swatchEls = PALETTES.map((p, i) => {
    const s = el('button', 'pm-swatch');
    s.title = p.name;
    s.setAttribute('aria-label', `Palette ${p.name}`);
    s.style.background = `linear-gradient(135deg, ${p.hex.slice(0, 4).join(', ')})`;
    s.addEventListener('click', () => app.setPalette(i));
    swatches.appendChild(s);
    return s;
  });
  palWrap.appendChild(swatches);
  look.appendChild(palWrap);
  syncers.push(() => swatchEls.forEach((s, i) => s.classList.toggle('pm-swatch-on', i === app.state.paletteIndex)));

  const footer = el('div', 'pm-footer');
  const fbtn = (label, fn) => {
    const b = el('button', 'pm-text-btn', label);
    b.addEventListener('click', fn);
    footer.appendChild(b);
  };
  fbtn('Reset', () => app.reset());
  fbtn('Big Bang', () => app.bigBang());
  drawer.appendChild(footer);

  panel.appendChild(drawer);
  document.body.appendChild(panel);

  app.onChange(sync);
  sync();
  return { sync, updatePause, closePresets: () => presetPop.classList.remove('pm-pop-open') };
}
