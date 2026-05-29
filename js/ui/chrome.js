// The ambient on-screen furniture: the title flash, the universe-name chip,
// the one-line explainer, the FPS counter, toasts, and the shortcuts overlay.
// Everything here is DOM the module owns end-to-end, styled by class in CSS.

const el = (tag, cls, text) => {
  const n = document.createElement(tag);
  if (cls) n.className = cls;
  if (text != null) n.textContent = text;
  return n;
};

export function initChrome(app) {
  const reduced = matchMedia('(prefers-reduced-motion: reduce)').matches;

  // Universe name chip (top-left)
  const nameChip = el('button', 'pm-name');
  nameChip.title = 'Copy this universe link';
  nameChip.innerHTML = `<span class="pm-name-dot"></span><span class="pm-name-text"></span>`;
  nameChip.addEventListener('click', () => app.share());
  document.body.appendChild(nameChip);
  const nameText = nameChip.querySelector('.pm-name-text');

  // Title flash (center) — auto-removes
  const title = el('div', 'pm-title' + (reduced ? ' pm-reduced' : ''));
  title.innerHTML = `<h1>Primordium</h1><p>life, from almost nothing</p>`;
  document.body.appendChild(title);
  setTimeout(() => title.classList.add('pm-title-out'), reduced ? 1200 : 2600);
  setTimeout(() => title.remove(), reduced ? 1600 : 3800);

  // One-line explainer pill (bottom-center), dismissible & remembered
  let hint = null;
  if (!localStorage.getItem('primordium_seen_intro')) {
    hint = el('div', 'pm-hint');
    hint.innerHTML = `Every dot follows one rule about who to chase and who to flee.
      <b>Drag</b> to stir it &nbsp;·&nbsp; <b>Randomize</b> to discover a new world.
      <button class="pm-hint-x" aria-label="Dismiss">×</button>`;
    document.body.appendChild(hint);
    const dismiss = () => {
      if (!hint) return;
      hint.classList.add('pm-hint-out');
      localStorage.setItem('primordium_seen_intro', '1');
      setTimeout(() => hint && hint.remove(), 400);
      hint = null;
    };
    hint.querySelector('.pm-hint-x').addEventListener('click', dismiss);
    setTimeout(dismiss, 12000);
  }

  // FPS / count counter (toggle with F)
  const counter = el('div', 'pm-counter');
  document.body.appendChild(counter);

  // Toast region
  const toasts = el('div', 'pm-toasts');
  toasts.setAttribute('aria-live', 'polite');
  document.body.appendChild(toasts);

  // Shortcuts overlay (toggle with ?)
  const help = el('div', 'pm-help');
  help.innerHTML = `
    <div class="pm-help-card">
      <h2>Primordium</h2>
      <p>Thousands of particles, a few species, one tiny rule each about attraction
         and repulsion. Everything you see — cells, chasers, membranes — emerges.</p>
      <dl>
        <dt>Drag</dt><dd>stir the soup (hold Shift to pull instead of push)</dd>
        <dt>R</dt><dd>randomize a new universe</dd>
        <dt>M</dt><dd>mutate the current one</dd>
        <dt>Space</dt><dd>pause / resume</dd>
        <dt>S</dt><dd>save a PNG &nbsp;·&nbsp; <dt>C</dt><dd>copy share link</dd>
        <dt>F</dt><dd>toggle counter &nbsp;·&nbsp; <dt>?</dt><dd>this help</dd>
      </dl>
      <button class="pm-help-close">Got it</button>
    </div>`;
  help.addEventListener('click', (e) => {
    if (e.target === help || e.target.classList.contains('pm-help-close')) toggleHelp(false);
  });
  document.body.appendChild(help);

  function toggleHelp(show) {
    help.classList.toggle('pm-help-open', show ?? !help.classList.contains('pm-help-open'));
  }

  let counterOn = false;
  return {
    setName(name) {
      nameText.textContent = name;
    },
    setFps(fps, count) {
      if (counterOn) counter.textContent = `${fps} fps · ${count.toLocaleString()} particles`;
    },
    toggleCounter() {
      counterOn = !counterOn;
      counter.classList.toggle('pm-counter-on', counterOn);
    },
    toggleHelp,
    toast(msg) {
      const t = el('div', 'pm-toast', msg);
      toasts.appendChild(t);
      requestAnimationFrame(() => t.classList.add('pm-toast-in'));
      setTimeout(() => {
        t.classList.remove('pm-toast-in');
        setTimeout(() => t.remove(), 300);
      }, 2200);
    },
  };
}
