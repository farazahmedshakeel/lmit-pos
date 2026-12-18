// secp256k1 elliptic curve + ECDSA-SHA256 signing — pure JS BigInt.
// ZATCA Phase 2 requires ECDSA over secp256k1, which WebCrypto does not
// support, so this is a self-contained implementation.
// Only what onboarding and invoice signing need: keygen, public key export,
// and deterministic-free (CSPRNG k) signing. Verification is used by tests.

import { integer, seq } from './asn1.js';

const P = 2n ** 256n - 2n ** 32n - 977n;
const N = 0xfffffffffffffffffffffffffffffffebaaedce6af48a03bbfd25e8cd0364141n;
const Gx = 0x79be667ef9dcbbac55a06295ce870b07029bfcdb2dce28d959f2815b16f81798n;
const Gy = 0x483ada7726a3c4655da4fbfc0e1108a8fd17b448a68554199c47d08ffb10d4b8n;

const mod = (a) => ((a % P) + P) % P;

function invMod(a) {
  // extended euclid, a in [0, P)
  let [r0, r1] = [P, a];
  let [s0, s1] = [0n, 1n];
  while (r1 !== 0n) {
    const q = r0 / r1;
    [r0, r1] = [r1, r0 - q * r1];
    [s0, s1] = [s1, s0 - q * s1];
  }
  return mod(s0);
}

function invModN(a) {
  // inverse modulo the curve order N (ECDSA uses this, not the field P)
  a = ((a % N) + N) % N;
  let [r0, r1] = [N, a];
  let [s0, s1] = [0n, 1n];
  while (r1 !== 0n) {
    const q = r0 / r1;
    [r0, r1] = [r1, r0 - q * r1];
    [s0, s1] = [s1, s0 - q * s1];
  }
  return ((s0 % N) + N) % N;
}

// Jacobian point ops
function dbl(pt) {
  if (!pt) return pt;
  const [x, y, z] = pt;
  if (y === 0n) return null;
  const ysq = mod(y * y);
  const s = mod(4n * x * ysq);
  const m = mod(3n * x * x);
  const nx = mod(m * m - 2n * s);
  const ny = mod(m * (s - nx) - 8n * ysq * ysq);
  const nz = mod(2n * y * z);
  return [nx, ny, nz];
}

function add(p, q) {
  if (!p) return q;
  if (!q) return p;
  const [x1, y1, z1] = p;
  const [x2, y2, z2] = q;
  const z1sq = mod(z1 * z1);
  const z2sq = mod(z2 * z2);
  const u1 = mod(x1 * z2sq);
  const u2 = mod(x2 * z1sq);
  const s1 = mod(y1 * z2sq * z2);
  const s2 = mod(y2 * z1sq * z1);
  if (u1 === u2) {
    if (s1 !== s2) return null;
    return dbl(p);
  }
  const h = mod(u2 - u1);
  const i = mod(4n * h * h);
  const j = mod(h * i);
  const rr = mod(2n * (s2 - s1));
  const v = mod(u1 * i);
  const x3 = mod(rr * rr - j - 2n * v);
  const y3 = mod(rr * (v - x3) - 2n * s1 * j);
  const z3 = mod(2n * h * z1 * z2);
  return [x3, y3, z3];
}

function mulG(k) {
  k = ((k % N) + N) % N;
  if (k === 0n) return null;
  let r = null;
  const g = [Gx, Gy, 1n];
  for (let i = 255n; i >= 0n; i--) {
    r = dbl(r);
    if ((k >> i) & 1n) r = add(r, g);
  }
  return r;
}

function toAffine(pt) {
  if (!pt) return null;
  const [x, y, z] = pt;
  const zinv = invMod(z);
  const zinv2 = mod(zinv * zinv);
  return [mod(x * zinv2), mod(y * zinv2 * zinv)];
}

export function randomScalar() {
  const b = new Uint8Array(32);
  crypto.getRandomValues(b);
  let v = 0n;
  for (const x of b) v = (v << 8n) | BigInt(x);
  v = (v % (N - 1n)) + 1n; // [1, N-1]
  return v;
}

export function generateKey() {
  const d = randomScalar();
  const pub = toAffine(mulG(d));
  return { d, pub: { x: pub[0], y: pub[1] } };
}

/** Uncompressed SEC1 point: 0x04 || X || Y (65 bytes). */
export function pointBytes(pub) {
  const be = (v) => {
    const b = new Uint8Array(32);
    for (let i = 31; i >= 0; i--) { b[i] = Number(v & 0xffn); v >>= 8n; }
    return b;
  };
  return new Uint8Array([0x04, ...be(pub.x), ...be(pub.y)]);
}

function beToBig(buf) {
  let v = 0n;
  for (const x of buf) v = (v << 8n) | BigInt(x);
  return v;
}

/** DER-encoded ECDSA signature (SEQUENCE of INTEGERs r, s). */
export function signDigest(derDigest, d) {
  const z = beToBig(derDigest);
  for (;;) {
    const k = randomScalar();
    const pt = toAffine(mulG(k));
    const r = pt[0] % N;
    if (r === 0n) continue;
    const s = (invModN(k) * (z + r * d)) % N;
    if (s === 0n) continue;
    return ecdsaDer(r, s);
  }
}

export function ecdsaDer(r, s) {
  return seq(integer(r), integer(s));
}

/** Verify a DER ECDSA signature over a 32-byte digest (tests only). */
export function verifyDigest(derDigest, sigDer, pub) {
  const nodes = sigDerTree(sigDer);
  if (!nodes) return false;
  const [rNode, sNode] = nodes;
  const r = beToBig(sigDer.subarray(rNode.start, rNode.end));
  const s = beToBig(sigDer.subarray(sNode.start, sNode.end));
  if (r < 1n || r >= N || s < 1n || s >= N) return false;
  const w = invModN(s);
  const z = beToBig(derDigest) % N;
  const u1 = (z * w) % N;
  const u2 = (r * w) % N;
  const pt = toAffine(add(mulG(u1), mulJacobian(u2, [pub.x, pub.y, 1n])));
  if (!pt) return false;
  return pt[0] % N === r % N;
}

function mulJacobian(k, pt) {
  k = ((k % N) + N) % N;
  if (k === 0n) return null;
  let r = null;
  for (let i = 255n; i >= 0n; i--) {
    r = dbl(r);
    if ((k >> i) & 1n) r = add(r, pt);
  }
  return r;
}

function sigDerTree(sigDer) {
  // SEQUENCE { INTEGER r, INTEGER s } — minimal manual walk (no asn1 import)
  if (sigDer[0] !== 0x30) return null;
  let o = 2;
  if (sigDer[1] & 0x80) o = 2 + (sigDer[1] & 0x7f);
  const parts = [];
  for (let i = 0; i < 2; i++) {
    if (sigDer[o] !== 0x02) return null;
    let len = sigDer[o + 1];
    let p = o + 2;
    if (len & 0x80) { const n = len & 0x7f; len = 0; for (let j = 0; j < n; j++) len = (len << 8) | sigDer[p++]; }
    parts.push({ start: p, end: p + len });
    o = p + len;
  }
  return parts;
}
