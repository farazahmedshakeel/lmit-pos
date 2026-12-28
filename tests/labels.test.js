import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  resolveLabelConfig, buildLabelHtml, labelCss, labelPageCss, labelPageSize, labelDocumentHtml, labelGuideHtml, LABEL_PRESETS,
} from '../public/js/labels.js';
import { code128Svg } from '../public/js/code128.js';

const product = { id: 1, name_ar: 'قهوة عربية', name_en: 'Arabic Coffee', barcode: '6281007000011', price: 1995 };
const money = (h) => (Number(h || 0) / 100).toFixed(2);

test('label sizes accept presets, custom width and height, and keep old saved sizes', () => {
  assert.deepEqual(resolveLabelConfig({ preset: '58x40' }).width, LABEL_PRESETS['58x40'].width);
  const legacy = resolveLabelConfig({ size: '40x30' });
  assert.equal(legacy.width, 40);
  assert.equal(legacy.height, 30);
  assert.equal(legacy.preset, '40x30');
  const custom = resolveLabelConfig({ preset: 'custom', width: 63.5, height: 42, gap: 3.5, align: 'left' });
  assert.equal(custom.width, 63.5);
  assert.equal(custom.height, 42);
  assert.equal(custom.gap, 3.5);
  assert.equal(custom.align, 'left');
  assert.equal(custom.preset, 'custom');
  // Values outside the safe range are clamped.
  const clamped = resolveLabelConfig({ preset: 'custom', width: 2, height: 999, gap: 99, align: 'bad' });
  assert.equal(clamped.width, 10);
  assert.equal(clamped.height, 300);
  assert.equal(clamped.gap, 30);
  assert.equal(clamped.align, 'center');
});

test('label price uses the new riyal symbol by default and SAR when chosen', () => {
  const cfg = { preset: '60x40', price: true, name: true };
  const sym = buildLabelHtml(product, cfg, { money, sellerName: 'Store', currency: 'SAR' });
  assert.match(sym, /class="riyal-icon"/, 'default label shows the riyal symbol');
  assert.match(sym, /aria-label="SAR"/);
  assert.equal(/SAR<\/small>/.test(sym), false);
  const sar = buildLabelHtml(product, { ...cfg, currency_mode: 'sar' }, { money, sellerName: 'Store', currency: 'SAR' });
  assert.match(sar, /SAR<\/small>/);
  assert.equal(/riyal-icon/.test(sar), false, 'SAR text mode has no symbol');
  // Another currency keeps its code even in symbol mode.
  const usd = buildLabelHtml(product, cfg, { money, sellerName: 'Store', currency: 'USD' });
  assert.match(usd, /USD<\/small>/);
  assert.equal(/riyal-icon/.test(usd), false);
  assert.equal(resolveLabelConfig({}).currency_mode, 'symbol');
  assert.equal(resolveLabelConfig({ currency_mode: 'sar' }).currency_mode, 'sar');
  assert.equal(resolveLabelConfig({ currency_mode: 'other' }).currency_mode, 'symbol');
});

test('label HTML and print CSS use the exact custom size, alignment, gap and barcode', () => {
  const cfg = { preset: 'custom', width: 60, height: 40, gap: 3, align: 'right', layout: 'sheet', barcode: true, name: true, price: true };
  const html = buildLabelHtml(product, cfg, { money, sellerName: 'Store', currency: 'SAR' });
  assert.match(html, /width:60mm;height:40mm/);
  assert.match(html, /text-align:right/);
  assert.match(html, /<svg/);
  assert.match(html, /6281007000011/);
  assert.match(html, /19\.95/);
  assert.match(labelCss(cfg), /text-align:right/);
  const sheetCss = labelPageCss(cfg);
  assert.match(sheetCss, /@page\{size:A4;margin:0\}/);
  assert.match(sheetCss, /\.sheet \.lb\{display:inline-flex/);
  assert.match(sheetCss, /margin:0 3mm 3mm 0/);
  assert.match(sheetCss, /text-align:right/);
  const rollCss = labelPageCss({ ...cfg, layout: 'roll' });
  assert.match(rollCss, /@page\{size:60mm 40mm;margin:0\}/);
  assert.match(rollCss, /page-break-after:always/);
});

test('single test label uses the label page size and not an A4 sheet', () => {
  const cfg = { preset: 'custom', width: 55, height: 35, layout: 'sheet' };
  const html = labelDocumentHtml({ labels: buildLabelHtml(product, cfg, { money }), cfg, single: true });
  assert.match(html, /@page\{size:55mm 35mm;margin:0\}/);
  assert.equal(/class="sheet"/.test(html), false);
  const normal = labelDocumentHtml({ labels: buildLabelHtml(product, cfg, { money }), cfg });
  assert.match(normal, /class="sheet"/);
});

test('size guide has illustrations and explains width, height, backing paper, gap and test print', () => {
  const en = labelGuideHtml(false);
  assert.ok((en.match(/<svg/g) || []).length >= 2, 'two illustrations');
  for (const word of ['Width', 'Height', 'backing paper', 'Gap', 'Test print one label', 'A4']) {
    assert.ok(en.includes(word), `guide explains ${word}`);
  }
  const ar = labelGuideHtml(true);
  assert.ok((ar.match(/<svg/g) || []).length >= 2);
  assert.ok(ar.includes('العرض') && ar.includes('الطول') && ar.includes('ورق الظهر') && ar.includes('الفراغ'));
});

test('continuous media adds the spacing to each label page so the app controls the feed', () => {
  const gapCfg = { preset: 'custom', width: 60, height: 40, layout: 'roll', media: 'gap', gap: 3 };
  const contCfg = { ...gapCfg, media: 'continuous' };
  assert.equal(resolveLabelConfig(contCfg).media, 'continuous');
  assert.equal(resolveLabelConfig(gapCfg).media, 'gap');
  assert.match(labelPageCss(gapCfg), /@page\{size:60mm 40mm;margin:0\}/);
  assert.match(labelPageCss(contCfg), /@page\{size:60mm 43mm;margin:0\}/);
  assert.deepEqual(labelPageSize(gapCfg), { width: 60, height: 40 });
  assert.deepEqual(labelPageSize(contCfg), { width: 60, height: 43 });
  // A single test label keeps its own height.
  assert.deepEqual(labelPageSize(contCfg, true), { width: 60, height: 40 });
});

test('short labels keep one name line and a barcode that fits on the label', () => {
  const short = { preset: 'custom', width: 38, height: 25 };
  const tall = { preset: 'custom', width: 40, height: 30 };
  assert.match(labelCss(short), /-webkit-line-clamp:1;/);
  assert.match(labelCss(short), /max-height:1\.2em/);
  assert.match(labelCss(short), /min-height:8mm/);
  assert.match(labelCss(tall), /-webkit-line-clamp:2;/);
  assert.match(labelCss(tall), /min-height:9\.6mm/);
  // Very short custom labels use compact type and a short barcode so the price is not clipped.
  assert.match(labelCss({ preset: 'custom', width: 40, height: 18 }), /min-height:3mm/);
  assert.match(labelCss({ preset: 'custom', width: 40, height: 12 }), /min-height:1\.5mm/);
  assert.match(labelCss({ preset: 'custom', width: 40, height: 12 }), /font-size:9pt/);
  // The smallest allowed labels (10-11 mm) shrink further so the price stays visible.
  assert.match(labelCss({ preset: 'custom', width: 40, height: 10 }), /min-height:0\.6mm/);
  assert.match(labelCss({ preset: 'custom', width: 40, height: 10 }), /font-size:8pt/);
});

test('barcode SVG keeps a quiet zone and encodes long codes', () => {
  const id = code128Svg('6281007000011');
  assert.match(id, /<svg /);
  assert.ok((id.match(/<rect /g) || []).length > 10);
  const long = code128Svg('ABCDEFGHIJKLMNOPQRST');
  assert.match(long, /<svg /);
  assert.ok((long.match(/<rect /g) || []).length > 10);
  // The viewBox is wider than the bars because both quiet zones are included.
  const view = Number(/viewBox="0 0 (\d+)/.exec(id)[1]);
  const lastBar = [...id.matchAll(/x="(\d+)"/g)].reduce((max, m) => Math.max(max, Number(m[1])), 0);
  assert.ok(view > lastBar + 10, 'quiet zone on the right side');
});
