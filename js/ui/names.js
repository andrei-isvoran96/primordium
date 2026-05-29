// Every universe gets a name derived deterministically from its seed, so a
// shared link shows the same name to everyone. "{Adjective} {Noun} {Numeral}".
import { mulberry32 } from '../sim/model.js';

const ADJ = [
  'Luminous', 'Drifting', 'Silent', 'Restless', 'Crimson', 'Verdant', 'Hollow',
  'Radiant', 'Frozen', 'Molten', 'Tidal', 'Spectral', 'Gilded', 'Feral',
  'Ancient', 'Nascent', 'Boundless', 'Fractured', 'Velvet', 'Electric',
  'Whispering', 'Cobalt', 'Amber', 'Obsidian', 'Pale', 'Wandering', 'Endless',
  'Quiet', 'Teeming', 'Glacial', 'Solar', 'Lunar', 'Twilight', 'Primal',
];

const NOUN = [
  'Drift', 'Bloom', 'Garden', 'Tide', 'Swarm', 'Lattice', 'Nebula', 'Hollow',
  'Reef', 'Cradle', 'Expanse', 'Meadow', 'Current', 'Verge', 'Hatchery',
  'Confluence', 'Murmur', 'Cascade', 'Sprawl', 'Colony', 'Threshold', 'Vortex',
  'Marrow', 'Plume', 'Pulse', 'Brood', 'Weave', 'Spiral', 'Continuum', 'Ember',
  'Filament', 'Genesis', 'Mire', 'Aurora',
];

const ROMAN = [
  ['', 'I', 'II', 'III', 'IV', 'V', 'VI', 'VII', 'VIII', 'IX'],
  ['', 'X', 'XX', 'XXX', 'XL', 'L', 'LX', 'LXX', 'LXXX', 'XC'],
];

function roman(n) {
  n = (n % 99) + 1;
  return ROMAN[1][Math.floor(n / 10)] + ROMAN[0][n % 10];
}

export function universeName(seed) {
  const rng = mulberry32((seed ^ 0x9e3779b9) >>> 0);
  const a = ADJ[Math.floor(rng() * ADJ.length)];
  const n = NOUN[Math.floor(rng() * NOUN.length)];
  const r = roman(Math.floor(rng() * 99));
  return `${a} ${n}${r ? ' ' + r : ''}`;
}

export function slugify(name) {
  return name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
}
