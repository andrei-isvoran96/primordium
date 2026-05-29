// The left-hand "is it evolving?" dashboard, shown only in Evolve mode. It reads
// the ~7Hz GPU stats sample and renders: a stacked population graph over time, a
// total-population line, a mean-gene ("frugal <-> bold") needle, and a per-species
// legend. This is what turns abstract motion into a visible story of selection.
import { PALETTES } from '../palettes.js';

const el = (tag, cls, text) => {
  const n = document.createElement(tag);
  if (cls) n.className = cls;
  if (text != null) n.textContent = text;
  return n;
};

const HISTORY = 240; // samples (~30-40s at 7Hz)

export function initDashboard(app) {
  const root = el('div', 'pm-dashboard');
  root.innerHTML = `
    <div class="pm-dash-head">
      <span class="pm-dash-clock">✦ 0:00</span>
      <button class="pm-dash-reseed" title="Start a fresh world">⟳ Reseed</button>
    </div>
    <div class="pm-dash-sub"><span class="pm-dash-pop">—</span><span class="pm-dash-gen">gen 0</span></div>
    <canvas class="pm-dash-graph"></canvas>
    <div class="pm-dash-gene">
      <div class="pm-dash-gene-label">Average creature&nbsp;&nbsp;<span class="pm-dash-trend">≈</span></div>
      <div class="pm-dash-gene-track"><div class="pm-dash-gene-dot"></div></div>
      <div class="pm-dash-gene-ends"><span>frugal</span><span>bold</span></div>
    </div>
    <div class="pm-dash-legend"></div>
    <div class="pm-dash-foot">No one is in control. The survivors breed the next generation.</div>`;
  document.body.appendChild(root);

  root.querySelector('.pm-dash-reseed').addEventListener('click', () => app.reseed());

  const clockEl = root.querySelector('.pm-dash-clock');
  const popEl = root.querySelector('.pm-dash-pop');
  const genEl = root.querySelector('.pm-dash-gen');
  const trendEl = root.querySelector('.pm-dash-trend');
  const geneDot = root.querySelector('.pm-dash-gene-dot');
  const legendEl = root.querySelector('.pm-dash-legend');
  const canvas = root.querySelector('.pm-dash-graph');
  const ctx = canvas.getContext('2d');

  let history = [];
  let geneHistory = [];
  let cssW = 232, cssH = 132;

  function sizeCanvas() {
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    const r = canvas.getBoundingClientRect();
    cssW = Math.max(120, r.width || 232);
    cssH = r.height || 132;
    canvas.width = Math.round(cssW * dpr);
    canvas.height = Math.round(cssH * dpr);
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  }

  function draw() {
    const pal = PALETTES[app.state.paletteIndex];
    ctx.clearRect(0, 0, cssW, cssH);
    if (!history.length) return;
    const n = history.length;
    const step = cssW / HISTORY;
    const x0 = cssW - n * step; // right-aligned ("now" on the right)

    // stacked species proportions (filled columns)
    for (let i = 0; i < n; i++) {
      const s = history[i];
      const x = x0 + i * step;
      let yTop = 0;
      for (let k = 0; k < s.prop.length; k++) {
        const h = s.prop[k] * cssH;
        if (h > 0.2) {
          ctx.fillStyle = pal.hex[k] || '#888';
          ctx.globalAlpha = 0.82;
          ctx.fillRect(x, yTop, step + 0.6, h + 0.6);
        }
        yTop += h;
      }
    }
    ctx.globalAlpha = 1;

    // total-population line (absolute, 0..cap)
    ctx.beginPath();
    for (let i = 0; i < n; i++) {
      const x = x0 + i * step;
      const y = cssH - history[i].totalFrac * cssH;
      if (i === 0) ctx.moveTo(x, y); else ctx.lineTo(x, y);
    }
    ctx.strokeStyle = 'rgba(255,255,255,0.78)';
    ctx.lineWidth = 1.5;
    ctx.stroke();
  }

  function fmtTime(s) {
    const m = Math.floor(s / 60);
    const ss = Math.floor(s % 60);
    return `${m}:${ss.toString().padStart(2, '0')}`;
  }

  return {
    show() { root.classList.add('pm-dash-show'); sizeCanvas(); draw(); },
    hide() { root.classList.remove('pm-dash-show'); },
    reset() { history = []; geneHistory = []; ctx.clearRect(0, 0, cssW, cssH); legendEl.innerHTML = ''; },

    update(d) {
      const totalFrac = d.cap > 0 ? Math.min(1, d.total / d.cap) : 0;
      history.push({ prop: d.counts.map((c) => (d.total > 0 ? c / d.total : 0)), totalFrac });
      if (history.length > HISTORY) history.shift();

      clockEl.textContent = `✦ ${fmtTime(d.elapsed)}`;
      popEl.textContent = `pop ${d.total.toLocaleString()} / ${d.cap.toLocaleString()}`;
      genEl.textContent = `gen ${Math.floor(d.births / Math.max(1, d.cap))}`;

      // mean-gene needle (0 = frugal, 1 = bold); dot brightness mirrors the gene
      geneDot.style.left = `${(d.meanGene * 100).toFixed(1)}%`;
      const b = 0.4 + 0.6 * d.meanGene;
      geneDot.style.background = `rgba(255,255,255,${b.toFixed(2)})`;
      geneDot.style.boxShadow = `0 0 ${(6 + 10 * d.meanGene).toFixed(0)}px rgba(255,255,255,${(0.3 + 0.5 * d.meanGene).toFixed(2)})`;

      // gene trend over the last ~18 samples (~2.5s)
      geneHistory.push(d.meanGene);
      if (geneHistory.length > 24) geneHistory.shift();
      const slope = geneHistory.length > 6 ? d.meanGene - geneHistory[Math.max(0, geneHistory.length - 18)] : 0;
      trendEl.textContent = slope > 0.03 ? '▲ getting bolder' : slope < -0.03 ? '▼ getting frugal' : '≈ steady';
      trendEl.className = 'pm-dash-trend ' + (slope > 0.03 ? 'up' : slope < -0.03 ? 'down' : '');

      // legend (living species only, by share)
      const pal = PALETTES[app.state.paletteIndex];
      const rows = d.counts
        .map((c, k) => ({ c, k }))
        .filter((r) => r.c > 0)
        .sort((a, z) => z.c - a.c);
      legendEl.innerHTML = rows.map((r) => {
        const pct = d.total > 0 ? Math.round((r.c / d.total) * 100) : 0;
        return `<div class="pm-leg-row"><span class="pm-leg-dot" style="background:${pal.hex[r.k]}"></span>
          <span class="pm-leg-pct">${pct}%</span><span class="pm-leg-n">${r.c.toLocaleString()}</span></div>`;
      }).join('');

      draw();
    },
  };
}
