// Minimal Code 128 encoder (subset B for text, subset C for long digit runs).
const P = ('212222 222122 222221 121223 121322 131222 122213 122312 132212 221213 221312 231212 112232 122132 122231 113222 123122 123221 223211 221132 221231 213212 223112 312131 311222 321122 321221 312212 322112 322211 212123 212321 232121 111323 131123 131321 112313 132113 132311 211313 231113 231311 112133 112331 132131 113123 113321 133121 313121 211331 231131 213113 213311 213131 311123 311321 331121 312113 312311 332111 314111 221411 431111 111224 111422 121124 121421 141122 141221 112214 112412 122114 122411 142112 142211 241211 221114 413111 241112 134111 111242 121142 121241 114212 124112 124211 411212 421112 421211 212141 214121 412121 111143 111341 131141 114113 114311 411113 411311 113141 114131 311141 411131 211412 211214 211232 2331112').split(' ');

export function code128Widths(text) {
  const s = String(text);
  const codes = [];
  const digits = /^\d+$/.test(s) && s.length >= 4;
  if (digits) {
    codes.push(105);
    let i = 0;
    for (; i + 1 < s.length; i += 2) codes.push(Number(s.slice(i, i + 2)));
    if (i < s.length) { codes.push(100); codes.push(s.charCodeAt(i) - 32); }
  } else {
    codes.push(104);
    for (const ch of s) {
      const c = ch.charCodeAt(0) - 32;
      codes.push(c >= 0 && c < 95 ? c : 0);
    }
  }
  let sum = codes[0];
  for (let i = 1; i < codes.length; i++) sum += codes[i] * i;
  codes.push(sum % 103, 106);
  return codes.map((c) => P[c]).join('');
}

// Total Code 128 width in modules, including the quiet zones.
export function code128ModuleCount(text, quiet = 10) {
  return [...code128Widths(text)].reduce((sum, w) => sum + Number(w), 0) + quiet * 2;
}

// Returns an SVG string. Module width is 1 unit; the caller scales with CSS.
export function code128Svg(text, { height = 40, quiet = 10 } = {}) {
  const widths = code128Widths(text);
  let x = quiet; let bars = '';
  [...widths].forEach((w, i) => {
    const n = Number(w);
    if (i % 2 === 0) bars += `<rect x="${x}" y="0" width="${n}" height="${height}"/>`;
    x += n;
  });
  const total = x + quiet;
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${total} ${height}" preserveAspectRatio="none" fill="#000" shape-rendering="crispEdges">${bars}</svg>`;
}
