// The artificial-life model lives here, on the CPU side. None of this touches
// the GPU — it just produces the K×K attraction matrix and the tunable
// parameters that the compute shader reads. A[i][j] is how strongly a particle
// of species i is pulled toward species j (positive = attract, negative = repel).

export const COUNT_TIERS = [2000, 4000, 6000, 8000];
export const TIER_LABELS = ['Low', 'Med', 'High', 'Ultra'];
export const MAX_PARTICLES = 8192; // brute-force O(n²) 60fps ceiling

export const DEFAULTS = {
  K: 5,
  countTier: 2, // -> 6000
  rMax: 0.1,
  beta: 0.3,
  forceScale: 10,
  frictionHalfLife: 0.04,
  dt: 0.02,
  spriteRadius: 0.0065,
  fadeAlpha: 0.08,
  mouseRadius: 0.16,
  mouseSigma: 0.06,
  mouseStrength: 3.2,
  paletteIndex: 0,
};

// Evolve-mode ecosystem parameters (see the design spec). The gene is "aggression":
// linear feeding benefit, quadratic cost -> an interior optimum that moves with the
// environment, so selection produces visible reversing sweeps. Invariant asserted at
// startup: eBirth <= eRepro <= eMax (else reproduction can never trigger).
// Tuned empirically against the headless 75s harness (verify-evolve.mjs): the
// failure mode is a population pinned at the slot cap with the gene marching to
// 1.0. The fix is density-limited ambient as the real energy base (Nstar set for
// the actual ~126-neighbour density at cap so carrying capacity lands well below
// the cap) plus rare, low-energy births so reproduction isn't a free-energy pump.
export const EVOLVE_DEFAULTS = {
  S0: 16,          // peak ambient "sunlight" energy/sec
  Nstar: 60,       // ambient hits 0 at ~60 neighbours -> carrying capacity ~half the slots
  Fmax: 6,         // peak feeding rate per prey (lower -> slower, less winner-take-all)
  rEat: 0.06,      // feeding radius (< rMax so you must close in)
  M0: 6,           // basal metabolism (S0 > M0 guarantees a lone survivor -> no extinction)
  Mv: 1.5,         // movement tax (quadratic in speed)
  Mg: 12,          // gene tax (quadratic in gene) -> steep tradeoff, interior optimum
  Aeat: 0.5,       // attraction threshold above which i can eat j
  eRepro: 130,     // high threshold -> only well-fed lineages breed (paces growth)
  eBirth: 18,      // low newborn energy -> births aren't a free-energy pump
  eMax: 150,       // energy cap (can't hoard)
  eInit: 45,       // starting energy for the seeded population
  geneSigma: 0.05, // gaussian gene mutation per birth
  speciesFlipP: 0.02, // rare color macro-mutation (RPS rescue)
  birthJitter: 0.004, // child spawn offset
  foodRadius: 0.13,   // "Drop Food" radius (reuses mouse uniform words in Evolve)
  foodStrength: 80,   // "Drop Food" energy/sec at the cursor
};

// Deterministic PRNG so a given seed reproduces the exact same universe,
// including initial particle positions — that is what makes shared links work.
export function mulberry32(seed) {
  let a = seed >>> 0;
  return function () {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function gaussian(rng) {
  // Box–Muller
  let u = 0, v = 0;
  while (u === 0) u = rng();
  while (v === 0) v = rng();
  return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * v);
}

const clamp1 = (x) => Math.max(-1, Math.min(1, x));
const zeros = (K) => Array.from({ length: K }, () => new Array(K).fill(0));

// A "good random" matrix: interesting more often than pure uniform noise.
// Off-diagonals are uniform in [-1,1]; the diagonal leans positive so each
// species has some self-cohesion (this is what gives blobs/cells something to
// build from instead of dispersing into uniform gas).
export function randomMatrix(K, rng) {
  const A = zeros(K);
  for (let i = 0; i < K; i++) {
    for (let j = 0; j < K; j++) {
      A[i][j] = i === j ? 0.3 + rng() * 0.7 : rng() * 2 - 1;
    }
  }
  return A;
}

export function mutate(A, rng, sigma = 0.15) {
  const K = A.length;
  const B = zeros(K);
  for (let i = 0; i < K; i++)
    for (let j = 0; j < K; j++) B[i][j] = clamp1(A[i][j] + gaussian(rng) * sigma);
  return B;
}

// The cyclic predator-prey backbone for Evolve mode: i eats i+1 (attraction 0.9,
// clears Aeat=0.5) and flees i-1 (-0.6, does not). Rock-paper-scissors keeps every
// species in check via negative frequency-dependence -> coexistence, no monoculture.
export function evolveMatrix(K, rng) {
  const A = zeros(K);
  for (let i = 0; i < K; i++) {
    for (let j = 0; j < K; j++) A[i][j] = (rng() * 2 - 1) * 0.15;
    A[i][i] = -0.1;
    A[i][(i + 1) % K] = 0.9;
    A[i][(i - 1 + K) % K] = -0.6;
  }
  return A;
}

// Curated preset generators. Each reliably produces a recognisable kind of life.
// `rng` is seeded, so the random-flavoured ones still reproduce from a link.
export const PRESETS = [
  {
    name: 'Cells',
    K: 5,
    make(K) {
      const A = zeros(K);
      for (let i = 0; i < K; i++)
        for (let j = 0; j < K; j++) A[i][j] = i === j ? 1.0 : -0.2;
      return A;
    },
  },
  {
    name: 'Chase',
    K: 5,
    make(K) {
      const A = zeros(K);
      for (let i = 0; i < K; i++) {
        A[i][i] = 0.4;
        A[i][(i + 1) % K] = 1.0; // pursue prey
        A[i][(i - 1 + K) % K] = -1.0; // flee predator
      }
      return A;
    },
  },
  {
    name: 'Predator–Prey',
    K: 6,
    make(K, rng) {
      const A = zeros(K);
      for (let i = 0; i < K; i++) {
        A[i][i] = 0.5;
        for (let j = 0; j < K; j++) if (i !== j) A[i][j] = rng() * 0.3 - 0.1;
      }
      for (let k = 0; 2 * k + 1 < K; k++) {
        const p = 2 * k, q = 2 * k + 1;
        A[p][q] = 1.0;
        A[q][p] = -1.0;
      }
      return A;
    },
  },
  {
    name: 'Worms',
    K: 5,
    make(K, rng) {
      const A = zeros(K);
      for (let i = 0; i < K; i++) {
        for (let j = 0; j < K; j++) A[i][j] = rng() * -0.1;
        A[i][i] = 0.7;
        A[i][(i + 1) % K] = 0.3;
        A[i][(i - 1 + K) % K] = -0.3;
      }
      return A;
    },
    params: { frictionHalfLife: 0.06, rMax: 0.12 },
  },
  {
    name: 'Nebula',
    K: 5,
    make(K, rng) {
      const A = zeros(K);
      for (let i = 0; i < K; i++)
        for (let j = 0; j < K; j++)
          A[i][j] = i === j ? 0.2 + rng() * 0.3 : rng() * 0.65 - 0.15;
      return A;
    },
    params: { rMax: 0.15, forceScale: 6 },
  },
  {
    name: 'Cliques',
    K: 6,
    make(K, rng) {
      const A = zeros(K);
      const half = Math.max(1, Math.floor(K / 2));
      const group = (i) => Math.floor(i / half);
      for (let i = 0; i < K; i++) {
        for (let j = 0; j < K; j++) {
          A[i][j] = group(i) === group(j) ? 0.3 + rng() * 0.5 : -0.8 + rng() * 0.5;
        }
        A[i][i] = 0.8;
      }
      return A;
    },
  },
];

export function presetByName(name) {
  return PRESETS.find((p) => p.name === name) || PRESETS[0];
}
