// QR code encoder. Byte mode, error correction level M, versions 1-14.
// No dependencies, no network. Used by the browser for receipts and by Node tests.
// Structure follows the ISO/IEC 18004 model (Nayuki's public-domain layout).

const EXP = new Array(256);
const LOG = new Array(256);
{
  let x = 1;
  for (let i = 0; i < 255; i++) { EXP[i] = x; LOG[x] = i; x = (x << 1) ^ (x >= 128 ? 0x11d : 0); }
  EXP[255] = EXP[0];
}
const gmul = (a, b) => (a === 0 || b === 0) ? 0 : EXP[(LOG[a] + LOG[b]) % 255];

function rsDivisor(degree) {
  const result = new Array(degree).fill(0);
  result[degree - 1] = 1;
  let root = 1;
  for (let i = 0; i < degree; i++) {
    for (let j = 0; j < degree; j++) {
      result[j] = gmul(result[j], root);
      if (j + 1 < degree) result[j] ^= result[j + 1];
    }
    root = gmul(root, 2);
  }
  return result;
}
function rsRemainder(data, divisor) {
  const result = new Array(divisor.length).fill(0);
  for (const b of data) {
    const factor = b ^ result.shift();
    result.push(0);
    for (let i = 0; i < divisor.length; i++) result[i] ^= gmul(divisor[i], factor);
  }
  return result;
}

// Error correction level M tables for QR versions 1-40 (ISO/IEC 18004).
// Index 0 is padding. The block groups are derived from these values.
const ECC_PER_BLOCK = [-1, 10, 16, 26, 18, 24, 16, 18, 22, 22, 26, 30, 22, 22, 24, 24, 28, 28, 26, 26, 26, 26, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28];
const NUM_BLOCKS = [-1, 1, 1, 1, 2, 2, 4, 4, 4, 5, 5, 5, 8, 9, 9, 10, 10, 11, 13, 14, 16, 17, 17, 18, 20, 21, 23, 25, 26, 28, 29, 31, 33, 35, 37, 38, 40, 43, 45, 47, 49];
const MAX_VERSION = 40;

function rawDataModules(v) {
  let result = (16 * v + 128) * v + 64;
  if (v >= 2) {
    const numAlign = Math.floor(v / 7) + 2;
    result -= (25 * numAlign - 10) * numAlign - 55;
    if (v >= 7) result -= 36;
  }
  return result;
}

// Groups for one version: [blockCount, totalCodewords, dataCodewords].
const blockCache = {};
function blocksOf(v) {
  if (blockCache[v]) return blockCache[v];
  const raw = Math.floor(rawDataModules(v) / 8);
  const numBlocks = NUM_BLOCKS[v];
  const eccLen = ECC_PER_BLOCK[v];
  const shortLen = Math.floor(raw / numBlocks);
  const numLong = raw % numBlocks;
  const numShort = numBlocks - numLong;
  const shortData = shortLen - eccLen;
  const groups = [];
  if (numShort) groups.push([numShort, shortLen, shortData]);
  if (numLong) groups.push([numLong, shortLen + 1, shortData + 1]);
  return (blockCache[v] = groups);
}
const dataBitsOf = (v) => blocksOf(v).reduce((s, [n, , d]) => s + n * d * 8, 0);
const countBits = (v) => (v <= 9 ? 8 : 16);

function alignmentPositions(version, size) {
  if (version === 1) return [];
  const num = Math.floor(version / 7) + 2;
  const step = Math.floor((version * 8 + num * 3 + 5) / (num * 4 - 4)) * 2;
  const out = [6];
  for (let pos = size - 7; out.length < num; pos -= step) out.splice(1, 0, pos);
  return out;
}

const MASKS = [
  (x, y) => (x + y) % 2 === 0,
  (x, y) => y % 2 === 0,
  (x) => x % 3 === 0,
  (x, y) => (x + y) % 3 === 0,
  (x, y) => (Math.floor(x / 3) + Math.floor(y / 2)) % 2 === 0,
  (x, y) => ((x * y) % 2) + ((x * y) % 3) === 0,
  (x, y) => (((x * y) % 2) + ((x * y) % 3)) % 2 === 0,
  (x, y) => (((x + y) % 2) + ((x * y) % 3)) % 2 === 0,
];

function buildMatrix(size) {
  const modules = Array.from({ length: size }, () => new Array(size).fill(false));
  const isFn = Array.from({ length: size }, () => new Array(size).fill(false));
  const set = (x, y, dark) => { modules[y][x] = dark; isFn[y][x] = true; };
  // Timing patterns
  for (let i = 0; i < size; i++) { set(6, i, i % 2 === 0); set(i, 6, i % 2 === 0); }
  // Finder patterns with separators
  const finder = (cx, cy) => {
    for (let dy = -4; dy <= 4; dy++) for (let dx = -4; dx <= 4; dx++) {
      const dist = Math.max(Math.abs(dx), Math.abs(dy));
      const x = cx + dx, y = cy + dy;
      if (x >= 0 && x < size && y >= 0 && y < size) set(x, y, dist !== 2 && dist !== 4);
    }
  };
  finder(3, 3); finder(size - 4, 3); finder(3, size - 4);
  // Alignment patterns
  const align = alignmentPositions(versionOf(size), size);
  const last = align.length - 1;
  for (let i = 0; i < align.length; i++) for (let j = 0; j < align.length; j++) {
    if ((i === 0 && j === 0) || (i === 0 && j === last) || (i === last && j === 0)) continue;
    for (let dy = -2; dy <= 2; dy++) for (let dx = -2; dx <= 2; dx++)
      set(align[j] + dx, align[i] + dy, Math.max(Math.abs(dx), Math.abs(dy)) !== 1);
  }
  // Format information (level M = 0) and the dark module
  const drawFormat = (mask, apply) => {
    const data = (0 << 3) | mask;
    let rem = data;
    for (let i = 0; i < 10; i++) rem = (rem << 1) ^ (rem >> 9) * 0x537;
    const bits = ((data << 10) | rem) ^ 0x5412;
    const bit = (i) => (bits >>> i) & 1;
    for (let i = 0; i <= 5; i++) apply(8, i, bit(i));
    apply(8, 7, bit(6)); apply(8, 8, bit(7)); apply(7, 8, bit(8));
    for (let i = 9; i < 15; i++) apply(14 - i, 8, bit(i));
    for (let i = 0; i < 8; i++) apply(size - 1 - i, 8, bit(i));
    for (let i = 8; i < 15; i++) apply(8, size - 15 + i, bit(i));
    apply(8, size - 8, true);
  };
  // Version information (version 7 and up)
  const drawVersion = (apply) => {
    if (versionOf(size) < 7) return;
    let rem = versionOf(size);
    for (let i = 0; i < 12; i++) rem = (rem << 1) ^ (rem >> 11) * 0x1f25;
    const bits = (versionOf(size) << 12) | rem;
    for (let i = 0; i < 18; i++) {
      const bit = (bits >>> i) & 1;
      const a = size - 11 + (i % 3), b = Math.floor(i / 3);
      apply(a, b, bit); apply(b, a, bit);
    }
  };
  // Reserve the format, version and dark-module cells so data placement skips
  // them. Their real values are drawn later, once the mask is chosen.
  const reserve = (x, y) => { modules[y][x] = false; isFn[y][x] = true; };
  drawFormat(0, reserve);
  drawVersion(reserve);
  set(8, size - 8, true); // the always-dark module
  return { modules, isFn, set, drawFormat, drawVersion };
}
const versionOf = (size) => (size - 17) / 4;

function penalty(modules) {
  const size = modules.length;
  let score = 0;
  const inB = (x, y) => x >= 0 && x < size && y >= 0 && y < size && modules[y][x];
  // Rule 1: runs of five or more
  for (let y = 0; y < size; y++) {
    let run = 1;
    for (let x = 1; x < size; x++) {
      if (modules[y][x] === modules[y][x - 1]) { run++; if (run === 5) score += 3; else if (run > 5) score++; }
      else run = 1;
    }
  }
  for (let x = 0; x < size; x++) {
    let run = 1;
    for (let y = 1; y < size; y++) {
      if (modules[y][x] === modules[y - 1][x]) { run++; if (run === 5) score += 3; else if (run > 5) score++; }
      else run = 1;
    }
  }
  // Rule 2: 2x2 blocks of one color
  for (let y = 0; y < size - 1; y++) for (let x = 0; x < size - 1; x++) {
    const c = modules[y][x];
    if (modules[y][x + 1] === c && modules[y + 1][x] === c && modules[y + 1][x + 1] === c) score += 3;
  }
  // Rule 3: finder-like patterns
  const finderish = (x, y, dx, dy) => {
    for (let off = -4; off <= 7; off++) {
      const dark = off >= 0 && off <= 6 && [0, 2, 3, 4, 6].includes(off);
      if (off >= 0 && (off === 1 || off === 5)) { if (inB(x + dx * off, y + dy * off)) return false; continue; }
      if (inB(x + dx * off, y + dy * off) !== dark) return false;
    }
    return true;
  };
  for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) {
    if (finderish(x, y, 1, 0)) score += 40;
    if (finderish(x, y, 0, 1)) score += 40;
  }
  // Rule 4: dark module balance
  let dark = 0;
  for (const row of modules) for (const m of row) if (m) dark++;
  score += Math.floor(Math.abs(dark * 20 - size * size * 10) / (size * size)) * 10;
  return score;
}

export function qrEncode(text, { forcedMask = null } = {}) {
  const bytes = Array.from(new TextEncoder().encode(text));
  let version = 0;
  for (let v = 1; v <= MAX_VERSION; v++) {
    const need = 4 + countBits(v) + bytes.length * 8;
    if (need <= dataBitsOf(v)) { version = v; break; }
  }
  if (!version) throw new Error('qr_payload_too_long');
  const size = 17 + version * 4;
  const capacity = dataBitsOf(version);
  // Bit stream
  const bits = [];
  const push = (value, n) => { for (let i = n - 1; i >= 0; i--) bits.push((value >>> i) & 1); };
  push(4, 4);
  push(bytes.length, countBits(version));
  for (const b of bytes) push(b, 8);
  push(0, Math.min(4, capacity - bits.length));
  while (bits.length % 8) bits.push(0);
  for (let pad = 0; bits.length < capacity; pad ^= 1) push(pad ? 0x11 : 0xec, 8);
  const codewords = [];
  for (let i = 0; i < bits.length; i += 8) {
    let b = 0;
    for (let j = 0; j < 8; j++) b = (b << 1) | bits[i + j];
    codewords.push(b);
  }
  // Reed-Solomon blocks
  const dataBlocks = [], eccBlocks = [];
  let off = 0;
  for (const [count, total, dcount] of blocksOf(version)) {
    const div = rsDivisor(total - dcount);
    for (let c = 0; c < count; c++) {
      const block = codewords.slice(off, off + dcount);
      off += dcount;
      dataBlocks.push(block);
      eccBlocks.push(rsRemainder(block, div));
    }
  }
  const out = [];
  const maxD = Math.max(...dataBlocks.map((b) => b.length));
  const maxE = Math.max(...eccBlocks.map((b) => b.length));
  for (let i = 0; i < maxD; i++) for (const b of dataBlocks) if (i < b.length) out.push(b[i]);
  for (let i = 0; i < maxE; i++) for (const b of eccBlocks) if (i < b.length) out.push(b[i]);
  // Matrix, data placement, mask
  const frame = buildMatrix(size);
  const { modules, isFn } = frame;
  let i = 0;
  for (let right = size - 1; right >= 1; right -= 2) {
    if (right === 6) right = 5;
    for (let vert = 0; vert < size; vert++) {
      for (let j = 0; j < 2; j++) {
        const x = right - j;
        const upward = ((right + 1) & 2) === 0;
        const y = upward ? size - 1 - vert : vert;
        if (!isFn[y][x] && i < out.length * 8) {
          modules[y][x] = ((out[i >>> 3] >>> (7 - (i & 7))) & 1) === 1;
          i++;
        }
      }
    }
  }
  let mask = forcedMask ?? 0, best = null;
  const candidates = forcedMask !== null ? [forcedMask] : [...MASKS.keys()];
  for (const m of candidates) {
    frame.drawFormat(m, (x, y, dark) => { modules[y][x] = dark; });
    frame.drawVersion((x, y, dark) => { modules[y][x] = dark; });
    for (let y = 0; y < size; y++) for (let x = 0; x < size; x++)
      if (!isFn[y][x] && MASKS[m](x, y)) modules[y][x] = !modules[y][x];
    const score = penalty(modules);
    if (!best || score < best.score) best = { mask: m, score };
    for (let y = 0; y < size; y++) for (let x = 0; x < size; x++)
      if (!isFn[y][x] && MASKS[m](x, y)) modules[y][x] = !modules[y][x];
  }
  mask = best.mask;
  frame.drawFormat(mask, (x, y, dark) => { modules[y][x] = dark; });
  frame.drawVersion((x, y, dark) => { modules[y][x] = dark; });
  for (let y = 0; y < size; y++) for (let x = 0; x < size; x++)
    if (!isFn[y][x] && MASKS[mask](x, y)) modules[y][x] = !modules[y][x];
  return { size, version, mask, modules, codewords: out };
}

export function qrSvg(text, { scale = 6, margin = 3, dark = '#101410' } = {}) {
  const { size, modules } = qrEncode(text);
  const dim = (size + margin * 2) * scale;
  let rects = '';
  for (let y = 0; y < size; y++) for (let x = 0; x < size; x++)
    if (modules[y][x]) rects += `<rect x="${(x + margin) * scale}" y="${(y + margin) * scale}" width="${scale}" height="${scale}"/>`;
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${dim} ${dim}" width="${dim}" height="${dim}" role="img" aria-label="QR"><rect width="${dim}" height="${dim}" fill="#fff"/><g fill="${dark}">${rects}</g></svg>`;
}
