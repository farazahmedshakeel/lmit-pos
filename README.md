# SnS POS

SnS POS is a Saudi point-of-sale that runs on Cloudflare Workers with a Durable
Object SQLite database. It has an Arabic and English interface and a local
product catalog, so it does not depend on any external menu service.

## What it does

- Selling screen with product grid, category filter, search, cart, discount,
  payment method (cash, card, mada, other) and cashier name.
- Local product catalog with Arabic and English names, categories, prices,
  stock, low stock warnings, quick stock adjust and archive on delete when a
  product has sales history.
- ZATCA phase 2 style simplified tax invoices:
  - Sequential invoice numbers with a configurable prefix.
  - UUID per invoice.
  - 15% inclusive VAT breakdown per item and per invoice.
  - QR code with the ZATCA TLV fields (seller name, VAT number, ISO 8601
    timestamp, invoice total with VAT, VAT total) encoded in base64.
  - Invoice hash chain (SHA-256 of the previous invoice hash and the current
    invoice content), shown shortened on the receipt.
  - Gregorian and Hijri dates.
- Receipt designer: header and footer text in both languages, 80mm or A4 paper,
  three font sizes, shop name, Hijri date and per item VAT detail toggles, with
  a live preview.
- Sales history with a date range, receipt view and invoice voiding that
  restores stock.
- Reports: invoice count, gross, net, VAT, average ticket, split by payment
  method and top products.
- Sessions with HttpOnly cookies, CSRF checks on every change, login rate
  limiting and PBKDF2 password hashing.

## Receipts and printing

The default receipt is 80mm and browser printing uses an 80mm page by default,
which suits thermal receipt printers. Choose A4 in Settings for a full-page
invoice; the print page size switches to A4 for that receipt.

The receipt preview and every reprint use the saved paper setting. The invoice
number, seller details, VAT number and ZATCA QR come from the sale and the
store settings, not from the browser.

## First use and access

The first visit opens a one-time screen to create the manager password. After
that, sign in with that password. Everything is stored in the Worker's Durable
Object SQLite database.

If the password is lost, set a `RESET_KEY` secret of at least 32 characters on
the Worker, then send a `POST /api/reset` request with the header
`x-reset-key: <key>` and a JSON body `{ "password": "<new password>" }`. Remove
the secret after the reset. The endpoint is unavailable while `RESET_KEY` is
unset.

## Development

```sh
npm ci
npm test          # money, VAT, TLV QR, hash chain and QR encoder tests
npm run dev       # local Worker on port 8787
npx wrangler deploy --dry-run
```

The QR encoder in `public/js/qr.js` is dependency free and was verified matrix
for matrix against a reference implementation. No third-party application
libraries, CDNs or remotely loaded fonts are used.

## ZATCA note

The invoices and QR follow the simplified tax invoice data requirements. Full
phase 2 certification also needs onboarding in the ZATCA portal (CSID
certificate), cryptographic stamping with that certificate and reporting through
the EAS API. Those steps need ZATCA credentials and are not part of this
project. The invoice data is structured so that integration can be added later.
