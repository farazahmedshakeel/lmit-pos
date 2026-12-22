// Product import parser. Accepts CSV and TSV files from Excel, Google Sheets,
// SnS exports and Foodics-style catalog exports. Pure functions so the parser
// can be tested without a browser.

export function detectDelimiter(text) {
  const line = String(text).split(/\r?\n/).find((row) => row.trim()) || '';
  const counts = { '\t': 0, ',': 0, ';': 0, '|': 0 };
  let quoted = false;
  for (const ch of line) {
    if (ch === '"') quoted = !quoted;
    else if (!quoted && ch in counts) counts[ch]++;
  }
  return ['|', '\t', ';', ','].reduce((best, d) => (counts[d] > counts[best] ? d : best), ',');
}

export function parseCsv(text, delimiter) {
  let d = delimiter || detectDelimiter(text);
  let src = String(text);
  if (d === '|') {
    src = src.split(/\r?\n/).map((line) => {
      let s = line.trim();
      if (s.startsWith('|')) s = s.slice(1);
      if (s.endsWith('|')) s = s.slice(0, -1);
      return s.split('|').map((c) => c.trim()).join('\t');
    }).join('\n');
    d = '\t';
  }
  const rows = [];
  let row = [], cell = '', quoted = false;
  for (let i = 0; i < src.length; i++) {
    const ch = src[i];
    if (quoted) {
      if (ch === '"') {
        if (src[i + 1] === '"') { cell += '"'; i++; }
        else quoted = false;
      } else cell += ch;
    } else if (ch === '"') quoted = true;
    else if (ch === d) { row.push(cell); cell = ''; }
    else if (ch === '\n') { row.push(cell); rows.push(row); row = []; cell = ''; }
    else if (ch !== '\r') cell += ch;
  }
  if (cell.length || row.length) { row.push(cell); rows.push(row); }
  return rows.filter((r) => r.some((c) => String(c).trim()));
}

export function normalizeHeader(h) {
  return String(h).replace(/^\uFEFF/, '').trim().toLowerCase()
    .replace(/[\s\-./]+/g, '_').replace(/[^a-z0-9_\u0600-\u06FF]/g, '');
}

const ALIASES = {
  name: ['product', 'name', 'product_name', 'item_name', 'item', 'name_ar', 'arabic_name', 'الاسم_بالعربية', 'الاسم', 'اسم_المنتج', 'المنتج', 'الصنف'],
  nameEn: ['name_en', 'english_name', 'english', 'englishname', 'الاسم_بالإنجليزية'],
  sku: ['sku', 'code', 'item_code', 'product_code', 'sku_code'],
  barcode: ['barcode', 'bar_code', 'ean', 'ean13', 'upc', 'الباركود'],
  category: ['productgroup', 'product_group', 'group', 'category', 'department', 'القسم', 'المجموعة'],
  unit: ['measurement', 'unit', 'uom', 'measure', 'الوحدة'],
  price: ['price', 'sale_price', 'selling_price', 'unit_price', 'retail_price', 'السعر', 'سعر_البيع'],
  cost: ['cost', 'cost_price', 'purchase_price', 'buy_price', 'سعر_التكلفة'],
  tax: ['tax', 'vat', 'vat_pct', 'tax_rate', 'vat_rate', 'tax_percent', 'ضريبة'],
  taxInclusive: ['istaxinclusive', 'is_tax_inclusive', 'taxinclusive', 'tax_inclusive'],
  service: ['isservice', 'is_service', 'service'],
  active: ['isenabled', 'is_enabled', 'active', 'enabled', 'فعال'],
  stock: ['quantity', 'stock', 'qty', 'stock_qty', 'on_hand', 'onhand', 'المخزون', 'الكمية'],
  low: ['reorderpoint', 'reorder_point', 'reorder', 'low_stock', 'low', 'min_stock', 'reorder_level', 'alert_qty', 'حد_التنبيه'],
  expiry: ['expiry', 'expiry_date', 'expiration', 'expire_date', 'تاريخ_الانتهاء'],
  stop: ['stop_sale', 'disabled', 'stopped', 'إيقاف_البيع'],
  note: ['note', 'notes', 'ملاحظة'],
  description: ['description', 'desc', 'details'],
  discount: ['discount', 'discount_pct', 'discount_percent', 'خصم'],
};

function num(v) {
  const s = String(v ?? '').trim().replace(/[,\s\u00A0]/g, '');
  if (!s) return 0;
  const n = Number(s);
  return Number.isFinite(n) ? n : 0;
}
const halalas = (v) => Math.round(num(v) * 100);
const flag = (v) => ['1', 'true', 'yes', 'y', 'نعم'].includes(String(v ?? '').trim().toLowerCase());
const clamp = (n, lo, hi) => Math.max(lo, Math.min(hi, n));
const cut = (s, max) => String(s ?? '').trim().slice(0, max);

// Parse product rows from CSV/TSV text. Prices are stored in halalas, the same
// unit the POS uses. When the file marks prices as tax-exclusive and the store
// shows tax-inclusive prices, VAT is added so the final shelf price is unchanged.
export function parseProductRows(text, { vatIncluded = true } = {}) {
  const trimmed = String(text ?? '').trim();
  if (trimmed.startsWith('{') || trimmed.startsWith('[')) {
    let data = null;
    try { data = JSON.parse(trimmed); } catch { /* fall through to CSV/TSV */ }
    if (data) {
      const arr = Array.isArray(data) ? data : (Array.isArray(data.products) ? data.products : []);
      const products = arr.map((p) => ({
        name_ar: String(p.name_ar || p.name || '').trim(),
        name_en: String(p.name_en || '').trim(),
        category: String(p.category || '').trim(),
        sku: String(p.sku || '').trim(),
        barcode: String(p.barcode || '').trim(),
        unit: String(p.unit || '').trim(),
        price: Math.max(0, Math.round(Number(p.price) || 0)),
        cost: Math.max(0, Math.round(Number(p.cost) || 0)),
        stock: Math.max(0, Math.round(Number(p.stock) || 0)),
        low_stock: Math.max(0, Math.round(Number(p.low_stock) || 5)),
        expiry: String(p.expiry || '').trim(),
        stop_sale: !!p.stop_sale,
        note: String(p.note || p.description || '').trim(),
        description: String(p.description || '').trim(),
        discount: Math.max(0, Math.min(100, Math.round(Number(p.discount) || 0))),
        tax: Math.max(0, Math.min(100, Math.round(Number(p.tax) || 15))),
        active: p.active !== false,
      })).filter((p) => p.name_ar || p.name_en);
      return { products, skipped: 0, duplicates: 0, clearedBarcodes: 0, headers: [] };
    }
  }
  const rows = parseCsv(text);
  if (rows.length < 2) return { products: [], skipped: 0, headers: rows[0] || [] };
  const header = rows[0].map(normalizeHeader);
  const col = (...names) => {
    for (const name of names) {
      const index = header.findIndex((h) => h === name || h === name.replace(/_/g, ''));
      if (index >= 0) return index;
    }
    return -1;
  };
  const i = {};
  for (const [key, names] of Object.entries(ALIASES)) i[key] = col(...names);
  if (i.name < 0 && i.nameEn < 0) return { products: [], skipped: 0, headers: rows[0] || [], error: 'no_name' };

  const products = [];
  let skipped = 0;
  let duplicates = 0;
  let clearedBarcodes = 0;
  // Many exported catalogues repeat one placeholder barcode on different
  // products. The import matches products by barcode, so a repeated barcode
  // would overwrite the earlier product. Keep the first product's barcode,
  // leave the later ones without a barcode, and drop exact duplicate rows.
  const seenBarcodes = new Map();
  const seenNames = new Map();
  for (const row of rows.slice(1)) {
    if (row.every((c) => /^[-:\s]*$/.test(String(c)))) continue; // skip markdown separator rows
    const value = (index) => (index >= 0 ? String(row[index] ?? '').trim() : '');
    const name = cut(value(i.name), 120);
    const nameEn = cut(value(i.nameEn), 120);
    if (!name && !nameEn) { skipped++; continue; }
    const ltr = !name || /^[\x00-\x7F]+$/.test(name);
    const nameAr = name || nameEn;
    const nameLatin = nameEn || (ltr ? name : '');
    const isService = flag(value(i.service));
    const taxRaw = value(i.tax);
    const tax = taxRaw === '' ? 15 : clamp(Math.round(num(taxRaw)), 0, 100);
    const incRaw = value(i.taxInclusive);
    const taxIncluded = incRaw === '' ? true : flag(incRaw);
    let price = halalas(value(i.price));
    if (!taxIncluded && vatIncluded && tax > 0 && price > 0) price = Math.round((price * (100 + tax)) / 100);
    const cost = halalas(value(i.cost));
    const activeRaw = value(i.active);
    const active = activeRaw === '' ? true : flag(activeRaw);
    const stopRaw = value(i.stop);
    const stockRaw = value(i.stock);
    const stock = isService ? 0 : clamp(Math.round(num(stockRaw)), 0, 1_000_000);
    const lowRaw = value(i.low);
    const low = lowRaw === '' ? 5 : clamp(Math.round(num(lowRaw)), 0, 1_000_000);
    const rowKey = `${nameAr.trim().toLowerCase()}|${nameEn.trim().toLowerCase()}|${price}`;
    let barcode = cut(value(i.barcode), 64);
    const priorBarcode = seenNames.get(rowKey);
    if (priorBarcode !== undefined && (priorBarcode === '' || !barcode || priorBarcode === barcode)) { duplicates++; continue; }
    if (barcode) {
      if (seenBarcodes.has(barcode)) { barcode = ''; clearedBarcodes++; }
      else seenBarcodes.set(barcode, rowKey);
    }
    if (!barcode && priorBarcode !== undefined) { duplicates++; continue; }
    seenNames.set(rowKey, barcode);
    products.push({
      name_ar: nameAr,
      name_en: nameLatin || nameAr,
      category: cut(value(i.category), 60),
      sku: cut(value(i.sku), 60),
      barcode,
      unit: isService ? (cut(value(i.unit), 30) || 'service') : cut(value(i.unit), 30),
      price: clamp(price, 0, 100_000_000),
      cost: clamp(cost, 0, 100_000_000),
      stock,
      low_stock: low,
      expiry: cut(value(i.expiry), 20),
      stop_sale: flag(stopRaw),
      note: cut(value(i.description) || value(i.note), 200),
      description: cut(value(i.description), 400),
      discount: clamp(Math.round(num(value(i.discount))), 0, 100),
      tax,
      active,
    });
  }
  return { products, skipped, duplicates, clearedBarcodes, headers: rows[0] };
}
