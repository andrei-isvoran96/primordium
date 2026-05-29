# Primordium

**Life, from almost nothing.**

A WebGPU artificial-life sandbox with two modes:

- **Sandbox** — thousands of glowing particles obey one tiny rule (an asymmetric
  attraction matrix between a handful of "species") and from that, cells, membranes,
  chasers and snakes spontaneously emerge.
- **Evolve** — the particles come alive. Chasing becomes *eating* (predators gain
  energy, prey die); well-fed dots breed a slightly-mutated child, the starving die.
  With **no human steering**, predator–prey cycles and natural selection emerge — you
  watch the population boom and crash and the average "boldness" gene drift over
  minutes, tracked live on a population graph.

No physics engine. No AI. No assets. Just simple rules → life. All simulation and
rendering runs in WebGPU compute/render shaders.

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

- **Top pill** — switch **Sandbox ⟷ Evolve** (or press `E`).
- **Mouse / touch** — Sandbox: stir the soup (Shift to pull). Evolve: drop food.
- Floating panel — randomize, mutate, presets, species count, speed/force/friction,
  palette, pause, share permalink, snapshot PNG.
- `R` new world · `M` mutate · `Space` pause · `S` snapshot · `C` copy link · `?` help.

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
