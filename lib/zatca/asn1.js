// Minimal DER (ASN.1) encode/decode — pure JS, runs in Node and Cloudflare Workers.
// Encoding: helpers build DER trees. Decoding: a forgiving TLV walker used to
// pull fields out of X.509 certificates (the CSID) without a full parser.

export function derLength(n) {
  if (n < 0x80) return [n];
  const bytes = [];
  for (let v = n; v > 0; v >>= 8) bytes.unshift(v & 0xff);
  return [0x80 | bytes.length, ...bytes];
}

export function tlv(tag, content) {
  const len = derLength(content.length);
  return new Uint8Array([tag, ...len, ...content]);
}

export function concat(...parts) {
  let n = 0;
  for (const p of parts) n += p.length;
  const out = new Uint8Array(n);
  let o = 0;
  for (const p of parts) { out.set(p, o); o += p.length; }
  return out;
}

export const seq = (...parts) => tlv(0x30, concat(...parts));
export const set = (...parts) => tlv(0x31, concat(...parts));
export const bitString = (b) => tlv(0x03, concat([0], b));
export const octetString = (b) => tlv(0x04, b);

export function integer(n) {
  if (n === 0) return tlv(0x02, [0]);
  const bytes = [];
  let v = n;
  while (v > 0n) { bytes.unshift(Number(v & 0xffn)); v >>= 8n; }
  if (bytes[0] & 0x80) bytes.unshift(0);
  return tlv(0x02, bytes);
}

export function utf8(s) {
  return tlv(0x0c, new TextEncoder().encode(s));
}
export function printable(s) {
  return tlv(0x13, new TextEncoder().encode(s)); // ascii subset
}

export function oid(dotted) {
  const arcs = dotted.split('.').map(Number);
  const bytes = [arcs[0] * 40 + arcs[1]];
  for (const arc of arcs.slice(2)) {
    const chunk = [arc & 0x7f];
    let v = arc >> 7;
    while (v > 0) { chunk.unshift((v & 0x7f) | 0x80); v >>= 7; }
    bytes.push(...chunk);
  }
  return tlv(0x06, new Uint8Array(bytes));
}

/** Context-specific constructed [n] (explicit wrap). */
export const context = (n, content) => tlv(0xa0 | n, content);

// ---- decoding ----

export function readTlv(buf, offset = 0) {
  const tag = buf[offset];
  let o = offset + 1;
  let len = buf[o++];
  if (len & 0x80) {
    const n = len & 0x7f;
    if (n === 0 || o + n > buf.length) return null;
    len = 0;
    for (let i = 0; i < n; i++) len = (len << 8) | buf[o++];
  }
  const start = o;
  const end = start + len;
  if (end > buf.length) return null;
  return { tag, start, end, len, tlvStart: offset };
}

/**
 * Walk a DER structure into {tag, tlvStart, start, end, children} where
 * children are present for constructed tags. `start..end` covers the content;
 * `tlvStart..end` covers the full TLV (tag + length + content).
 * Forgiving: returns null on malformed input.
 */
export function parseNode(buf, offset = 0, end = buf.length) {
  const t = readTlv(buf, offset);
  if (!t || t.end > end) return null;
  const node = { tag: t.tag, tlvStart: t.tlvStart, start: t.start, end: t.end, children: [] };
  if ((t.tag & 0x20) || t.tag === 0x30 || t.tag === 0x31 || t.tag === 0xa0 || (t.tag & 0xe0) === 0xa0) {
    let p = t.start;
    while (p < t.end) {
      const c = parseNode(buf, p, t.end);
      if (!c) break;
      node.children.push(c);
      p = c.end;
    }
  }
  return node;
}

/** Find first descendant node whose tag matches; null if absent. */
export function findTag(node, tag) {
  if (!node) return null;
  if (node.tag === tag) return node;
  for (const c of node.children || []) {
    const r = findTag(c, tag);
    if (r) return r;
  }
  return null;
}

/** Find descendant by path of tags. */
export function findPath(node, ...tags) {
  let cur = node;
  for (const t of tags) {
    cur = (cur.children || []).find((c) => c.tag === t) || null;
    if (!cur) return null;
  }
  return cur;
}
