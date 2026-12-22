import { test } from 'node:test';
import assert from 'node:assert/strict';
import { detectDelimiter, parseCsv, normalizeHeader, parseProductRows } from '../public/js/import.js';

const FOODICS_HEADER = ['Product', 'ProductGroup', 'SKU', 'Barcode', 'Measurement', 'Cost', 'Markup', 'Price', 'Tax', 'IsTaxInclusive', 'IsPriceChargedByWeight', 'IsUsingDefaultPrice', 'IsService', 'IsEnabled', 'Description', 'Quantity', 'Supplier', 'ReorderPoint', 'PreferredSupplier'];

test('detects tab, semicolon and comma delimiters', () => {
  assert.equal(detectDelimiter('a\tb\tc\n1\t2\t3'), '\t');
  assert.equal(detectDelimiter('a;b;c\n1;2;3'), ';');
  assert.equal(detectDelimiter('a,b,c\n1,2,3'), ',');
});

test('parses quoted TSV cells and keeps empty cells', () => {
  const rows = parseCsv('Product\tSKU\tPrice\n"Tea, large"\t\t6.95\n');
  assert.deepEqual(rows[1], ['Tea, large', '', '6.95']);
});

test('normalizes Foodics camelCase headers', () => {
  assert.equal(normalizeHeader('IsTaxInclusive'), 'istaxinclusive');
  assert.equal(normalizeHeader('SPRICE'), 'sprice');
  assert.equal(normalizeHeader('ProductGroup'), 'productgroup');
});

test('accepts a Foodics-style TSV export with empty SKU and large quantity', () => {
  const line = ['Fruit Cocktail 200 ml', 'Juices', '', '628101000001', 'Piece', '0', '0', '6.95', '15', '1', '0', '0', '0', '1', 'Fruit drink', '20000', '', '5', ''].join('\t');
  const text = `${FOODICS_HEADER.join('\t')}\n${line}\n`;
  const { products, skipped } = parseProductRows(text);
  assert.equal(skipped, 0);
  assert.equal(products.length, 1);
  const p = products[0];
  assert.equal(p.name_ar, 'Fruit Cocktail 200 ml');
  assert.equal(p.category, 'Juices');
  assert.equal(p.sku, '');
  assert.equal(p.barcode, '628101000001');
  assert.equal(p.unit, 'Piece');
  assert.equal(p.price, 695);
  assert.equal(p.tax, 15);
  assert.equal(p.stock, 20000);
  assert.equal(p.low_stock, 5);
  assert.equal(p.active, true);
  assert.equal(p.note, 'Fruit drink');
});

test('converts tax-exclusive prices when the store shows tax-inclusive prices', () => {
  const text = `${FOODICS_HEADER.join('\t')}\nItem A\tG\t\t123\tPiece\t2\t0\t10\t15\t0\t0\t0\t0\t1\t\t5\t\t3\t\n`;
  const included = parseProductRows(text, { vatIncluded: true }).products[0];
  assert.equal(included.price, 1150);
  const raw = parseProductRows(text, { vatIncluded: false }).products[0];
  assert.equal(raw.price, 1000);
});

test('respects IsEnabled, IsService and ReorderPoint', () => {
  const text = `${FOODICS_HEADER.join('\t')}\n` +
    'Disabled item\tG\tSKU-1\t111\tPiece\t0\t0\t5\t15\t1\t0\t0\t0\t0\t\t10\t\t2\t\n' +
    'Service fee\tG\tSKU-2\t222\tService\t0\t0\t5\t15\t1\t0\t0\t1\t1\t\t10\t\t2\t\n';
  const { products } = parseProductRows(text);
  assert.equal(products[0].active, false);
  assert.equal(products[0].sku, 'SKU-1');
  assert.equal(products[1].stock, 0);
  assert.equal(products[1].unit, 'Service');
});

test('skips rows without a name and supports Arabic CSV headers', () => {
  const text = 'المنتج,القسم,الباركود,السعر,الكمية\nقهوة,مشروبات,2001167000542,12.5,40\n,مشروبات,1,2,3\n';
  const { products, skipped } = parseProductRows(text);
  assert.equal(skipped, 1);
  assert.equal(products.length, 1);
  assert.equal(products[0].name_ar, 'قهوة');
  assert.equal(products[0].price, 1250);
  assert.equal(products[0].stock, 40);
});

test('repeated barcodes do not overwrite other products and exact duplicates are skipped', () => {
  const text = `${FOODICS_HEADER.join('\t')}\n` +
    'Fruit Cocktail 200 ml\t\t\t6281010000000\t\t0\t0\t6.95\t15\t1\t0\t0\t0\t1\t\t20000\t\t\t\t\t\n' +
    'Mango & Grape\t\t\t6281010000000\t\t0\t0\t12\t15\t1\t0\t0\t0\t1\t\t20000\t\t\t\t\t\n' +
    'Mango & Grape\t\t\t6281010000000\t\t0\t0\t12\t15\t1\t0\t0\t0\t1\t\t20000\t\t\t\t\t\n' +
    'Eau De Parfum\t\t\t6287010000000\t\t0\t0\t60\t15\t1\t0\t0\t0\t1\t\t20000\t\t\t\t\t\n' +
    'Cheese\t\t\t\t\t0\t0\t15\t15\t1\t0\t0\t0\t1\t\t20000\t\t\t\t\t\n' +
    'Cheese\t\t\t\t\t0\t0\t15\t15\t1\t0\t0\t0\t1\t\t20000\t\t\t\t\t\n';
  const { products, skipped, duplicates, clearedBarcodes } = parseProductRows(text);
  assert.equal(skipped, 0);
  assert.equal(duplicates, 2);
  assert.equal(clearedBarcodes, 1);
  assert.equal(products.length, 4);
  assert.equal(products[0].barcode, '6281010000000');
  assert.equal(products[1].name_ar, 'Mango & Grape');
  assert.equal(products[1].barcode, '');
  assert.equal(products[2].barcode, '6287010000000');
  assert.equal(products[3].name_ar, 'Cheese');
  assert.equal(products[3].barcode, '');
});

test('parses more than 8000 rows (catalog of 8500)', () => {
  const lines = [FOODICS_HEADER.join('\t')];
  for (let i = 0; i < 8500; i++) {
    lines.push(`Product ${i}\tGroup ${i % 10}\t\t${1000000000 + i}\tPiece\t0\t0\t${(1 + (i % 50)).toFixed(2)}\t15\t1\t0\t0\t0\t1\t\t100\t\t5\t`);
  }
  const { products, skipped } = parseProductRows(lines.join('\n'));
  assert.equal(skipped, 0);
  assert.equal(products.length, 8500);
  assert.equal(products[8499].barcode, '1000008499');
});
