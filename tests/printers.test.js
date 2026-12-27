import { test } from 'node:test';
import assert from 'node:assert/strict';
import { rankPrinters, routePrintJob } from '../desktop/printer-rules.js';
import { labelPrinterChoices, resolveLabelConfig } from '../public/js/labels.js';

const active = { 'printer-is-accepting-jobs': 'true', 'printer-state': '3' };
const inactive = { 'printer-is-accepting-jobs': 'false', 'printer-state': '5' };
const rank = (name, options = active) => rankPrinters([{ name, options }])[0];
const mk = (name, kind, extra = {}) => ({ name, kind, active: extra.active !== false, isDefault: !!extra.isDefault });

test('many label printer brands and generic drivers are detected as label printers', () => {
  const names = [
    'Zebra ZD220', 'Zebra ZD421', 'Zebra ZT411', 'Bixolon SLP-DX420', 'Bixolon XD5-40d',
    'TSC TTP-244 Pro', 'TSC TE200', 'Godex G500', 'Argox OS-214plus', 'Datamax E-4205A',
    'Dymo LabelWriter 450', 'Brother QL-820NWB', 'Brother TD-4550DNWB', 'SATO CL4NX Plus',
    'Honeywell PC42t', 'Intermec PC43d', 'Toshiba B-EX4T1', 'Citizen CL-S700',
    'Epson TM-L100', 'Epson TM-C3500', 'Epson Labelworks LW-600P',
    'Xprinter XP-420B', 'Xprinter XP-365B', 'Xprinter XP-DT427B', 'Xprinter XP-TT426B',
    'Xprinter XP-4100', 'Xprinter XP-4200B',
    'Gprinter GP-3120TL', 'Gprinter GP-1324D', 'Rongta RP410', 'HPRT SL42', 'HPRT N41',
    'iDPRT SP410', 'Munbyn ITPP941', 'Rollo X1040', 'Phomemo PM-241-BT', 'NIIMBOT B21',
    'Gainscha GS-2408T', 'Generic Label Printer', 'Generic 4x6 Shipping Label Printer',
    'USB Thermal Label Printer', '100x150 Direct Thermal Printer',
  ];
  for (const name of names) assert.equal(rank(name).kind, 'label', `${name} must be a label printer`);
});

test('receipt, A4 and unknown printers keep their own kinds', () => {
  const cases = {
    'Epson TM-T88VI': '80', 'Epson TM-m30': '80', 'Epson TM-m10': '58', 'Epson TM-P20': '58',
    'Xprinter XP-58IIH': '58', 'Xprinter XP-80C': '80', 'Xprinter XP-N160II': '80', 'Xprinter XP-Q200': '80',
    'Gprinter GP-80': '80', 'Gprinter GP-U80300': '80', 'Rongta RP80': '80', 'Rongta RP326': '80',
    'Bixolon SRP-350plusIII': '80', 'HPRT TP80': '80', 'Star TSP143III': '80',
    'Generic ESC/POS 80mm': '80', 'Receipt Printer': '80',
    'HP LaserJet Pro': 'a4', 'Microsoft Print to PDF': 'a4', 'HP DeskJet 2700': 'a4',
    'Front Counter': 'other', 'Shop Printer': 'other', 'Generic ESC/POS': 'other',
    'Thermal Printer': 'other', 'POS Printer': 'other', 'Portable Printer': 'other',
    'Deli DL-888B': 'other', 'Unknown Maker 300': 'other',
  };
  for (const [name, kind] of Object.entries(cases)) assert.equal(rank(name).kind, kind, `${name} must be ${kind}`);
});

test('inactive printers are marked inactive', () => {
  assert.equal(rank('Zebra ZD220', active).active, true);
  assert.equal(rank('Zebra ZD220', inactive).active, false);
});

test('label routing chooses one detected label printer, and never a receipt printer', () => {
  const ranked = rankPrinters([
    { name: 'Zebra ZD220', options: active },
    { name: 'Front Counter', options: active },
    { name: 'HP LaserJet', options: active },
    { name: 'Epson TM-T20', options: active },
  ]);
  assert.deepEqual(routePrintJob('label', ranked, ''), { ok: true, deviceName: 'Zebra ZD220' });
  assert.deepEqual(routePrintJob('label', ranked, 'Front Counter'), { ok: true, deviceName: 'Front Counter' });
  assert.deepEqual(routePrintJob('label', ranked, 'HP LaserJet'), { ok: true, deviceName: 'HP LaserJet' });
  const blocked = routePrintJob('label', ranked, 'Epson TM-T20');
  assert.equal(blocked.ok, false);
  assert.equal(blocked.code, 'label_needs_label_printer');
});

test('label auto detection fails clearly so the user can choose a printer', () => {
  const generic = rankPrinters([
    { name: 'Front Counter', options: active },
    { name: 'HP LaserJet', options: active },
  ]);
  assert.equal(routePrintJob('label', generic, '').code, 'no_label_printer');

  const twoLabels = [
    mk('Zebra ZD220', 'label'), mk('TSC TTP-244', 'label'), mk('Front Counter', 'other'),
  ];
  assert.equal(routePrintJob('label', twoLabels, '').code, 'choose_label_printer');

  const offline = [mk('Zebra ZD220', 'label', { active: false }), mk('Front Counter', 'other')];
  assert.equal(routePrintJob('label', offline, '').code, 'label_printer_offline');

  const twoWithOneOff = [
    mk('Zebra ZD220', 'label', { active: false }), mk('TSC TTP-244', 'label'), mk('Front Counter', 'other'),
  ];
  assert.deepEqual(routePrintJob('label', twoWithOneOff, ''), { ok: true, deviceName: 'TSC TTP-244' });
});

test('receipt and report routing avoids label printers and keeps the manual choice', () => {
  const ranked = rankPrinters([
    { name: 'Zebra ZD220', options: active },
    { name: 'Front Counter', options: active },
    { name: 'HP LaserJet', options: active },
    { name: 'Epson TM-T20', options: active },
  ]);
  assert.deepEqual(routePrintJob('receipt', ranked, ''), { ok: true, deviceName: 'Epson TM-T20' });
  assert.deepEqual(routePrintJob('report', ranked, 'Epson TM-T20'), { ok: true, deviceName: 'Epson TM-T20' });
  assert.deepEqual(routePrintJob('receipt', ranked, 'Front Counter'), { ok: true, deviceName: 'Front Counter' });
  assert.equal(routePrintJob('receipt', ranked, 'Zebra ZD220').code, 'receipt_needs_receipt_printer');

  // If the Windows default is a label printer and no receipt printer was found,
  // receipts must not print on the label roll silently.
  const labelDefault = [mk('Zebra ZD220', 'label', { isDefault: true }), mk('Front Counter', 'other')];
  assert.equal(routePrintJob('receipt', labelDefault, '').code, 'choose_receipt_printer');

  // A generic printer chosen in the Label designer is also protected.
  const genericDefault = [mk('Front Counter', 'other', { isDefault: true }), mk('HP LaserJet', 'a4')];
  assert.equal(routePrintJob('receipt', genericDefault, '', 'Front Counter').code, 'choose_receipt_printer');
  assert.equal(routePrintJob('report', genericDefault, '', 'Front Counter').code, 'choose_receipt_printer');
  assert.equal(routePrintJob('receipt', genericDefault, 'Front Counter', 'Front Counter').code, 'receipt_needs_receipt_printer');
  assert.equal(routePrintJob('receipt', genericDefault, 'HP LaserJet', 'Front Counter').ok, true);
});

test('label printer list keeps generic printers selectable and clears receipt printers', () => {
  const printers = [
    { name: 'Zebra ZD220', displayName: 'Zebra ZD220', kind: 'label', active: true },
    { name: 'Front Counter', displayName: 'Front Counter', kind: 'other', active: true },
    { name: 'HP LaserJet', displayName: 'HP LaserJet', kind: 'a4', active: true },
    { name: 'Epson TM-T20', displayName: 'Epson TM-T20', kind: '80', active: true },
  ];
  const auto = labelPrinterChoices(printers, '');
  assert.equal(auto.chosen, 'Zebra ZD220');
  assert.equal(auto.reason, 'auto-single');
  assert.deepEqual(auto.label.map((p) => p.name), ['Zebra ZD220']);
  assert.deepEqual(auto.other.map((p) => p.name), ['Front Counter', 'HP LaserJet']);

  const manual = labelPrinterChoices(printers, 'Front Counter');
  assert.equal(manual.chosen, 'Front Counter');
  assert.equal(manual.reason, 'saved-other');

  const receipt = labelPrinterChoices(printers, 'Epson TM-T20');
  assert.equal(receipt.chosen, '');
  assert.equal(receipt.savedWasReceipt, true);

  const noLabel = labelPrinterChoices(printers.filter((p) => p.name !== 'Zebra ZD220'), '');
  assert.equal(noLabel.chosen, '');
  assert.equal(noLabel.reason, 'no-label-found');
  assert.equal(noLabel.other.length, 2);

  const twoLabels = [...printers, { name: 'TSC TTP-244', displayName: 'TSC TTP-244', kind: 'label', active: true }];
  const multiple = labelPrinterChoices(twoLabels, '');
  assert.equal(multiple.chosen, '');
  assert.equal(multiple.reason, 'multiple-labels');

  const offline = [
    { name: 'Zebra ZD220', displayName: 'Zebra ZD220', kind: 'label', active: false },
    { name: 'Front Counter', displayName: 'Front Counter', kind: 'other', active: true },
  ];
  const off = labelPrinterChoices(offline, '');
  assert.equal(off.chosen, '');
  assert.equal(off.reason, 'offline-label');

  const removed = labelPrinterChoices(printers, 'Old Printer');
  assert.equal(removed.chosen, '');
  assert.equal(removed.savedMissing, true);

  const none = labelPrinterChoices([], '');
  assert.equal(none.chosen, '');
  assert.equal(none.reason, 'no-printers');

  // A temporary empty printer list must not erase a saved manual printer.
  const keptWhenEmpty = labelPrinterChoices([], 'Front Counter');
  assert.equal(keptWhenEmpty.chosen, 'Front Counter');
  assert.equal(keptWhenEmpty.reason, 'no-printers');

  // Generic and A4 printers stay available for labels. Known receipt printers do not.
  const noLabelYet = labelPrinterChoices(printers.filter((p) => p.name !== 'Zebra ZD220'), '', 'Front Counter');
  assert.deepEqual(noLabelYet.other.map((p) => p.name), ['Front Counter', 'HP LaserJet']);
  assert.equal(noLabelYet.chosen, '');
  assert.equal(noLabelYet.other.some((p) => p.name === 'Epson TM-T20'), false);
  const savedGeneric = labelPrinterChoices(printers, 'Front Counter', 'Front Counter');
  assert.equal(savedGeneric.chosen, 'Front Counter');
  assert.equal(savedGeneric.reason, 'saved-other');

  assert.equal(resolveLabelConfig({ printer: '  Zebra ZD220  ' }).printer, 'Zebra ZD220');
});

test('an unknown-brand installed label printer is listed and can be chosen by hand', () => {
  const ranked = rankPrinters([
    { name: 'Thermal Printer', options: active },
    { name: 'Deli DL-888B', options: active },
    { name: 'Generic ESC/POS', options: active },
    { name: 'HP LaserJet Pro', options: active },
    { name: 'Epson TM-T20', options: active },
  ]);
  const choices = labelPrinterChoices(ranked, '');
  assert.equal(choices.label.length, 0);
  assert.equal(choices.reason, 'no-label-found');
  const names = choices.other.map((p) => p.name).sort();
  assert.deepEqual(names, ['Deli DL-888B', 'Generic ESC/POS', 'HP LaserJet Pro', 'Thermal Printer'].sort());
  for (const name of ['Thermal Printer', 'Deli DL-888B', 'Generic ESC/POS']) {
    assert.equal(labelPrinterChoices(ranked, name).chosen, name, `saved ${name} is kept`);
    assert.deepEqual(routePrintJob('label', ranked, name), { ok: true, deviceName: name });
  }
});
