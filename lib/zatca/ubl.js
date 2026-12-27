// UBL 2.1 simplified invoice / credit note / debit note builder for ZATCA.
//
// The XML is emitted directly in C14N 1.1 canonical form (no declaration,
// namespace declarations only where used, attributes sorted, empty elements
// open+close) because the invoice hash (QR tag 6, ds:DigestValue, PIH chain)
// is computed over the canonical form of the business payload: the invoice
// without UBLExtensions, cac:Signature and the QR AdditionalDocumentReference.
//
// Document subtype codes (ZATCA XML Implementation Standard):
//   name="0100000" standard, name="0200000" simplified
//   388 invoice, 381 credit note, 383 debit note

const NS = {
  inv: 'urn:oasis:names:specification:ubl:schema:xsd:Invoice-2',
  cac: 'urn:oasis:names:specification:ubl:schema:xsd:CommonAggregateComponents-2',
  cbc: 'urn:oasis:names:specification:ubl:schema:xsd:CommonBasicComponents-2',
};

const esc = (s) => String(s)
  .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

const amt = (halalas) => {
  const sign = halalas < 0 ? '-' : '';
  const v = Math.abs(Math.round(halalas));
  return `${sign}${Math.floor(v / 100)}.${String(v % 100).padStart(2, '0')}`;
};

const qtyFmt = (q) => (Number.isInteger(q) ? String(q) : String(Math.round(q * 1000) / 1000));

export const SUBTYPE = { standard: '0100000', simplified: '0200000' };
export const DOC_CODE = { invoice: 388, credit: 381, debit: 383 };

/**
 * Build the canonical business payload of a simplified document.
 * doc = {
 *   uuid, number, issueDate 'YYYY-MM-DD', issueTime 'HH:MM:SS',
 *   docCode 388|381|383, icv, pih,
 *   supplier { vat, name, street, city, country 'SA' },
 *   lines [{ name, qty, unitPriceHal (VAT incl), taxCategory 'S', taxPercent 15 }],
 *   paymentCode '10', deliveryDate 'YYYY-MM-DD',
 *   billingRef { id, uuid }?  (credit/debit notes)
 * }
 * Returns { xml, totals: { net, vat, total }, lines: [{net, vat, gross}] }.
 */
export function buildPayload(doc) {
  const lines = [];
  let net = 0, vat = 0;
  for (const l of doc.lines) {
    // A cart discount is allocated as exact halalas per line, so use that value
    // when it is present. Rounding the unit price instead can change the total.
    const gross = l.grossHal !== undefined && l.grossHal !== null && Number.isFinite(Number(l.grossHal))
      ? Math.round(Number(l.grossHal))
      : Math.round(l.unitPriceHal * l.qty);
    const lv = Math.round((gross * l.taxPercent) / (100 + l.taxPercent));
    const ln = gross - lv;
    lines.push({ ...l, gross, vat: lv, net: ln });
    net += ln; vat += lv;
  }
  const total = net + vat;

  const p = [];
  p.push(`<Invoice xmlns="${NS.inv}" xmlns:cac="${NS.cac}" xmlns:cbc="${NS.cbc}">`);
  p.push('<cbc:ProfileID>reporting:1.0</cbc:ProfileID>');
  p.push(`<cbc:ID>${esc(doc.number)}</cbc:ID>`);
  p.push(`<cbc:UUID>${esc(doc.uuid)}</cbc:UUID>`);
  p.push(`<cbc:IssueDate>${esc(doc.issueDate)}</cbc:IssueDate>`);
  p.push(`<cbc:IssueTime>${esc(doc.issueTime)}</cbc:IssueTime>`);
  p.push(`<cbc:InvoiceTypeCode name="${doc.subtype}">${doc.docCode}</cbc:InvoiceTypeCode>`);
  p.push('<cbc:DocumentCurrencyCode>SAR</cbc:DocumentCurrencyCode>');
  p.push('<cbc:TaxCurrencyCode>SAR</cbc:TaxCurrencyCode>');
  if (doc.billingRef) {
    p.push('<cac:BillingReference><cac:InvoiceDocumentReference><cbc:ID>' +
      `${esc(doc.billingRef.id)}</cbc:ID><cbc:UUID>${esc(doc.billingRef.uuid)}</cbc:UUID>` +
      '</cac:InvoiceDocumentReference></cac:BillingReference>');
  }
  p.push('<cac:AdditionalDocumentReference><cbc:ID>ICV</cbc:ID><cbc:UUID>' +
    `${esc(doc.icv)}</cbc:UUID></cac:AdditionalDocumentReference>`);
  p.push('<cac:AdditionalDocumentReference><cbc:ID>PIH</cbc:ID>' +
    `<cac:Attachment><cbc:EmbeddedDocumentBinaryObject mimeCode="text/plain">${esc(doc.pih)}` +
    '</cbc:EmbeddedDocumentBinaryObject></cac:Attachment></cac:AdditionalDocumentReference>');
  const s = doc.supplier;
  p.push('<cac:AccountingSupplierParty><cac:Party>');
  p.push(`<cac:PartyIdentification><cbc:ID schemeID="0007">${esc(s.vat)}</cbc:ID></cac:PartyIdentification>`);
  p.push('<cac:PostalAddress>');
  p.push(`<cbc:StreetName>${esc(s.street || '')}</cbc:StreetName>`);
  if (s.building) p.push(`<cbc:BuildingNumber>${esc(s.building)}</cbc:BuildingNumber>`);
  if (s.district) p.push(`<cbc:CitySubdivisionName>${esc(s.district)}</cbc:CitySubdivisionName>`);
  p.push(`<cbc:CityName>${esc(s.city || '')}</cbc:CityName>`);
  if (s.postal) p.push(`<cbc:PostalZone>${esc(s.postal)}</cbc:PostalZone>`);
  p.push(`<cac:Country><cbc:IdentificationCode>${esc(s.country || 'SA')}</cbc:IdentificationCode></cac:Country>`);
  p.push('</cac:PostalAddress>');
  p.push('<cac:PartyTaxScheme>');
  p.push(`<cbc:CompanyID>${esc(s.vat)}</cbc:CompanyID>`);
  p.push('<cac:TaxScheme><cbc:ID>VAT</cbc:ID></cac:TaxScheme>');
  p.push('</cac:PartyTaxScheme>');
  p.push(`<cac:PartyLegalEntity><cbc:RegistrationName>${esc(s.name)}</cbc:RegistrationName></cac:PartyLegalEntity>`);
  p.push('</cac:Party></cac:AccountingSupplierParty>');
  // ZATCA's XSD requires AccountingCustomerParty even for simplified (B2C)
  // invoices, where the official SDK sample emits it empty.
  if (doc.customer) {
    const c = doc.customer;
    p.push('<cac:AccountingCustomerParty><cac:Party>');
    if (c.id) p.push(`<cac:PartyIdentification><cbc:ID>${esc(c.id)}</cbc:ID></cac:PartyIdentification>`);
    if (c.name) p.push(`<cac:PartyLegalEntity><cbc:RegistrationName>${esc(c.name)}</cbc:RegistrationName></cac:PartyLegalEntity>`);
    p.push('</cac:Party></cac:AccountingCustomerParty>');
  } else {
    p.push('<cac:AccountingCustomerParty></cac:AccountingCustomerParty>');
  }
  p.push(`<cac:Delivery><cbc:ActualDeliveryDate>${esc(doc.deliveryDate || doc.issueDate)}</cbc:ActualDeliveryDate></cac:Delivery>`);
  p.push(`<cac:PaymentMeans><cbc:PaymentMeansCode>${esc(doc.paymentCode || '10')}</cbc:PaymentMeansCode>`);
  // BR-KSA-17: credit/debit notes must carry the reason (KSA-10) in InstructionNote
  if (String(doc.docCode) === '381' || String(doc.docCode) === '383') {
    const reason = doc.noteReason || 'In case of goods or services refund | عند ترجيع السلع أو الخدمات';
    p.push(`<cbc:InstructionNote>${esc(reason)}</cbc:InstructionNote>`);
  }
  p.push('</cac:PaymentMeans>');
  p.push('<cac:TaxTotal>');
  p.push(`<cbc:TaxAmount currencyID="SAR">${amt(vat)}</cbc:TaxAmount>`);
  p.push('<cac:TaxSubtotal>');
  p.push(`<cbc:TaxableAmount currencyID="SAR">${amt(net)}</cbc:TaxableAmount>`);
  p.push(`<cbc:TaxAmount currencyID="SAR">${amt(vat)}</cbc:TaxAmount>`);
  p.push(`<cac:TaxCategory><cbc:ID>S</cbc:ID><cbc:Percent>15</cbc:Percent>` +
    '<cac:TaxScheme><cbc:ID>VAT</cbc:ID></cac:TaxScheme></cac:TaxCategory>');
  p.push('</cac:TaxSubtotal>');
  p.push('</cac:TaxTotal>');
  p.push('<cac:LegalMonetaryTotal>');
  p.push(`<cbc:TaxExclusiveAmount currencyID="SAR">${amt(net)}</cbc:TaxExclusiveAmount>`);
  p.push(`<cbc:TaxInclusiveAmount currencyID="SAR">${amt(total)}</cbc:TaxInclusiveAmount>`);
  p.push(`<cbc:PayableAmount currencyID="SAR">${amt(total)}</cbc:PayableAmount>`);
  p.push('</cac:LegalMonetaryTotal>');
  lines.forEach((l, i) => {
    p.push('<cac:InvoiceLine>');
    p.push(`<cbc:ID>${i + 1}</cbc:ID>`);
    p.push(`<cbc:InvoicedQuantity unitCode="PCE">${qtyFmt(l.qty)}</cbc:InvoicedQuantity>`);
    p.push(`<cbc:LineExtensionAmount currencyID="SAR">${amt(l.net)}</cbc:LineExtensionAmount>`);
    p.push('<cac:TaxTotal>');
    p.push(`<cbc:TaxAmount currencyID="SAR">${amt(l.vat)}</cbc:TaxAmount>`);
    p.push(`<cbc:RoundingAmount currencyID="SAR">${amt(l.gross)}</cbc:RoundingAmount>`);
    p.push('</cac:TaxTotal>');
    p.push('<cac:Item>');
    p.push(`<cbc:Name>${esc(l.name)}</cbc:Name>`);
    p.push('<cac:ClassifiedTaxCategory>');
    p.push(`<cbc:ID>${esc(l.taxCategory || 'S')}</cbc:ID>`);
    p.push(`<cbc:Percent>${esc(l.taxPercent)}</cbc:Percent>`);
    p.push('<cac:TaxScheme><cbc:ID>VAT</cbc:ID></cac:TaxScheme>');
    p.push('</cac:ClassifiedTaxCategory>');
    p.push('</cac:Item>');
    p.push(`<cac:Price><cbc:PriceAmount currencyID="SAR">${amt(Math.round(l.net / l.qty))}</cbc:PriceAmount></cac:Price>`);
    p.push('</cac:InvoiceLine>');
  });
  p.push('</Invoice>');
  return { xml: p.join(''), totals: { net, vat, total }, lines };
}
