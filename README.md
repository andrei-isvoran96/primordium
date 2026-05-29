# Primordium

**Life, from almost nothing.**

A WebGPU artificial-life sandbox. Thousands of glowing particles obey one tiny rule —
an asymmetric attraction matrix between a handful of "species" — and from that, cells,
membranes, chasers, snakes and self-replicating creatures spontaneously emerge.

No physics engine. No AI. No assets. Just simple rules → life.

## Live

Open `index.html` in a WebGPU-capable browser (Chrome/Edge 113+, Safari 18+, Firefox 141+).
It's a fully static site — drop it on GitHub Pages or Cloudflare Pages, no backend, no build step.

## What makes it interesting

- **Emergence.** The same handful of rules produce wildly different lifeforms. Nothing
  is hand-animated — every behaviour you see is self-organised.
- **Discovery.** `Randomize` rolls a new universe; `Mutate` explores its neighbours;
  curated presets are starting points.
- **Shareable.** Every universe you discover encodes into the URL. Send the link, your
  friend sees the exact same world. Zero backend.
- **GPU-fast.** All simulation and rendering runs in WebGPU compute/render shaders.

## Controls

- **Mouse / touch** — poke the soup (attract / repel).
- Floating panel — randomize, mutate, presets, species count, speed/force/friction,
  palette, pause, share permalink, snapshot PNG.

## Tech

Vanilla JS (ES modules) + WGSL. No dependencies, no build tooling.

- `index.html` — shell, UI, meta tags
- `style.css` — dark/glass visual language
- `src/` — app logic, WebGPU pipeline, shaders, presets, sharing

## Deploy

```
# GitHub Pages: push and enable Pages on the repo root.
# Cloudflare Pages: connect repo, build command = (none), output dir = /.
```
