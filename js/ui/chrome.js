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

  // Mode toggle pill (top-center): Sandbox <-> Evolve
  const modePill = el('div', 'pm-modepill');
  modePill.innerHTML = `
    <button class="pm-mode-seg" data-mode="sandbox">◇ Sandbox</button>
    <button class="pm-mode-seg" data-mode="evolve">✦ Evolve</button>`;
  document.body.appendChild(modePill);
  modePill.querySelectorAll('.pm-mode-seg').forEach((b) =>
    b.addEventListener('click', () => app.setMode(b.dataset.mode)));
  function setEvolve(on) {
    modePill.querySelectorAll('.pm-mode-seg').forEach((b) =>
      b.classList.toggle('pm-mode-on', (b.dataset.mode === 'evolve') === on));
    document.body.classList.toggle('pm-evolving', on);
  }

  // Title flash (center) — auto-removes
  const title = el('div', 'pm-title');
  title.innerHTML = `<h1>Primordium</h1><p>life, from almost nothing</p>`;
  document.body.appendChild(title);
  setTimeout(() => title.classList.add('pm-title-out'), reduced ? 1200 : 2600);
  setTimeout(() => title.remove(), reduced ? 1600 : 3800);

  // One-line explainer pill (bottom-center), dismissible & remembered.
  // Text depends on the mode the visitor lands in.
  const evolveLanding = app.state.mode === 'evolve';
  const hintKey = evolveLanding ? 'primordium_seen_evolve' : 'primordium_seen_intro';
  let hint = null;
  if (!localStorage.getItem(hintKey)) {
    hint = el('div', 'pm-hint');
    hint.innerHTML = (evolveLanding
      ? `You are <b>not</b> steering this — dots are born, eat, breed a mutated child, then die.
         <b>Brighter = bolder.</b> &nbsp;·&nbsp; <b>Click &amp; hold</b> the soup to drop food.`
      : `Every dot follows one rule about who to chase and who to flee.
         <b>Drag</b> to stir it &nbsp;·&nbsp; <b>Randomize</b> to discover a new world.`)
      + `<button class="pm-hint-x" aria-label="Dismiss">×</button>`;
    document.body.appendChild(hint);
    const dismiss = () => {
      if (!hint) return;
      hint.classList.add('pm-hint-out');
      localStorage.setItem(hintKey, '1');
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
      <p><b>Sandbox</b> — thousands of particles, a few species, one tiny rule each about
         attraction and repulsion. Cells, chasers and membranes emerge from the rules alone.</p>
      <p><b>Evolve</b> — now the particles are alive. Chasing becomes <i>eating</i>; well-fed
         dots breed a slightly-mutated child, the starving die. Brightness = a creature's
         "boldness" gene; bold eats more but burns more. No one steers it — watch selection
         pick winners as the world swings between feast and famine.</p>
      <dl>
        <dt>E</dt><dd>switch Sandbox ⟷ Evolve</dd>
        <dt>Drag</dt><dd>Sandbox: stir (Shift to pull) &nbsp;·&nbsp; Evolve: drop food</dd>
        <dt>R</dt><dd>a new world</dd>
        <dt>M</dt><dd>mutate (Sandbox)</dd>
        <dt>Space</dt><dd>pause / resume</dd>
        <dt>S</dt><dd>save PNG &nbsp;·&nbsp; <dt>C</dt><dd>copy link</dd>
        <dt>F</dt><dd>counter &nbsp;·&nbsp; <dt>?</dt><dd>this help</dd>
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
    setEvolve,
    toast(msg, accent) {
      const t = el('div', 'pm-toast', msg);
      if (accent) {
        t.classList.add('pm-toast-accent');
        t.style.setProperty('--toast-accent', accent);
      }
      toasts.appendChild(t);
      requestAnimationFrame(() => t.classList.add('pm-toast-in'));
      setTimeout(() => {
        t.classList.remove('pm-toast-in');
        setTimeout(() => t.remove(), 300);
      }, 2600);
    },
  };
}
