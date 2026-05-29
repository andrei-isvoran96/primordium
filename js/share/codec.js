// A whole universe fits in ~50 URL characters. We pack the rules + seed into a
// tiny byte buffer and base64url it into the location hash, so every universe
// you discover is a permalink — no backend, no database.

const VERSION = 1;

function toB64Url(bytes) {
  let s = '';
  for (let i = 0; i < bytes.length; i++) s += String.fromCharCode(bytes[i]);
  return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function fromB64Url(str) {
  const s = str.replace(/-/g, '+').replace(/_/g, '/');
  const bin = atob(s);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

const q = (v, scale, max = 255) => Math.max(0, Math.min(max, Math.round(v * scale)));

export function encode(u) {
  const K = u.K;
  const bytes = new Uint8Array(12 + K * K);
  bytes[0] = VERSION;
  bytes[1] = K;
  const dv = new DataView(bytes.buffer);
  dv.setUint32(2, u.seed >>> 0, true);
  bytes[6] = q(u.beta, 255);
  bytes[7] = q(u.rMax, 255);
  bytes[8] = q(u.forceScale, 8);
  bytes[9] = q(u.frictionHalfLife, 1000);
  bytes[10] = u.paletteIndex & 7;
  bytes[11] = u.countTier & 3;
  let o = 12;
  for (let i = 0; i < K; i++)
    for (let j = 0; j < K; j++) {
      const v = Math.max(-127, Math.min(127, Math.round(u.A[i][j] * 127)));
      bytes[o++] = v & 0xff; // stored as signed int8
    }
  return toB64Url(bytes);
}

export function decode(str) {
  try {
    const b = fromB64Url(str);
    if (b[0] !== VERSION) return null;
    const K = b[1];
    // K is restricted to the range the UI can actually represent (Species 3..7);
    // reject anything else so a crafted/legacy link falls back to defaults.
    if (K < 3 || K > 7 || b.length < 12 + K * K) return null;
    const dv = new DataView(b.buffer, b.byteOffset, b.byteLength);
    const A = [];
    let o = 12;
    for (let i = 0; i < K; i++) {
      A[i] = [];
      for (let j = 0; j < K; j++) {
        const raw = b[o++];
        const signed = raw > 127 ? raw - 256 : raw;
        A[i][j] = signed / 127;
      }
    }
    return {
      K,
      seed: dv.getUint32(2, true),
      beta: b[6] / 255,
      rMax: b[7] / 255,
      forceScale: b[8] / 8,
      frictionHalfLife: b[9] / 1000,
      paletteIndex: b[10] & 7,
      countTier: b[11] & 3,
      A,
    };
  } catch (e) {
    return null;
  }
}

export function writeHash(u) {
  const enc = encode(u);
  history.replaceState(null, '', '#u=' + enc);
  return enc;
}

export function readHash() {
  const m = location.hash.match(/[#&]u=([^&]+)/);
  return m ? decode(m[1]) : null;
}

export function shareUrl(u) {
  return location.origin + location.pathname + '#u=' + encode(u);
}
