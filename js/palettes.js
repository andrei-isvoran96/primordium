// Colour palettes for the species. Each palette is up to 8 vivid colours that
// read as bioluminescent on a near-black background. When there are fewer
// species than colours we just use the first K.

function hexToRgb(hex) {
  const n = parseInt(hex.slice(1), 16);
  return [((n >> 16) & 255) / 255, ((n >> 8) & 255) / 255, (n & 255) / 255];
}

const RAW = {
  Abyss: ['#19E3FF', '#FF2D95', '#13F1A6', '#FFD166', '#9B7BFF', '#FF6B3D', '#54E0FF', '#B8FFE3'],
  Ember: ['#FF7A18', '#FFD23F', '#FF3C5F', '#FFA630', '#FF5714', '#FFC15E', '#E8472B', '#FFE066'],
  Spectrum: ['#FF5D73', '#FFD23F', '#8DE969', '#33B0FF', '#A77BFF', '#FF9F4C', '#33D9B2', '#FF6FD8'],
  Ice: ['#CAF0F8', '#6FE3FF', '#39A0FF', '#7C8BFF', '#9BF6FF', '#4CC9F0', '#62B6FF', '#A0E9FF'],
  Plasma: ['#F0F921', '#FDB42F', '#F1734A', '#D8576B', '#C03A83', '#8B0AA5', '#9D5BFF', '#5BC8FF'],
  Bloom: ['#FF4D9D', '#FF8FB1', '#C77DFF', '#7B5BFF', '#41E2BA', '#FFE066', '#FF6FB5', '#73E5FF'],
};

export const PALETTES = Object.entries(RAW).map(([name, hexes]) => ({
  name,
  hex: hexes,
  rgb: hexes.map(hexToRgb),
}));

export const PALETTE_NAMES = PALETTES.map((p) => p.name);

// Smooth crossfade between two palettes (per-channel lerp) used when switching.
export function lerpPalette(a, b, t) {
  return a.rgb.map((c, i) => {
    const d = b.rgb[i] || c;
    return [c[0] + (d[0] - c[0]) * t, c[1] + (d[1] - c[1]) * t, c[2] + (d[2] - c[2]) * t];
  });
}
