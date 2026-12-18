# SnS POS expansion — implementation record

Last updated: 18 December 2026

This document is the working record for the SaaS POS expansion. It lists what is
implemented, what changed in the database and API, what infrastructure it needs,
how it was tested, and what remains.

## Architecture preserved

The work extends the existing single Worker application. Tenant routing stays on
`/api/s/:slug/*` through the platform directory Durable Object, and every tenant
continues to use its own `Pos` Durable Object with `ctx.storage.sql`. No second
application, database, authentication system, or management interface was added.
Existing tables, sales history, subscription checks, and tenant permissions were
kept and extended.

Money remains integer halalas. VAT stays 15% inclusive. Sale numbering, hash
chaining, and the ZATCA QR payload continue to be produced by the original
checkout path.

## Completed features

### Point of sale and sales
- Product search, category chips, and a touch-friendly catalog.
- Cart with quantity controls, per-line discount percentage, and cart-level discount.
- Customer selection with quick customer creation, plus walk-in default.
- Cashier field defaulted to the signed-in user.
- Payment methods: cash, card, mada, credit (on account), and split tender.
- Tendered cash with automatic change calculation and underpayment rejection.
- Hold and resume parked carts, stored per branch.
- Sales list with detail view, receipt reprint, and return creation.
- Returns with per-line quantities, refund method, and reason; stock and balances are reversed.
- Receipt printing honours merchant receipt settings, with 80mm and A4 page sizes.
- Barcode mode rings an audible beep as soon as a scanner submits a code, adds the
  matching product to the cart, and increments quantity on repeated scans.
- The redesigned 80mm receipt uses an invoice-number pill, structured date, time,
  Hijri, branch, VAT and CRN metadata, a four-column items table, clear totals,
  payment and QR sections. Long baskets stay on one continuous receipt.

### Inventory and products
- Simplified product form that leads with barcode (or generated barcode), names,
  price, cost and stock, with secondary fields behind an optional details section.
- Product create/edit with Arabic and English names, price, cost, barcode, category,
  wholesale price, SKU, variant, supplier, description, tax, and low-stock threshold.
- Store-level VAT pricing mode: merchants choose whether entered prices include VAT,
  can turn VAT off globally for the store, and can disable it for a single product.
  Sales honour all three levels consistently.
- Per-branch stock levels backed by `stock_levels`.
- Stock adjustments with reason and note, recorded in `stock_moves`.
- Stock transfer between branches.
- Low-stock list on the dashboard and a low-stock report.
- CSV product import retained.

### Customers and suppliers
- Customer and supplier directories with search, create, edit, and archive.
- Balances, credit limits, and statements.
- Customer and supplier payments recorded against balances.
- Credit sales require a customer and update the customer balance.

### Purchases and expenses
- Purchase orders with multiple lines, cost per line, discount, paid amount, and notes.
- Server-side VAT calculation on purchases.
- Purchase detail view with payment recording and supplier balance updates.
- Expense recording and deletion by category and branch.

### Cash management and daily closing
- Register open with opening float, per branch.
- Cash withdrawals and deposits with reasons.
- Live expected cash, counted cash, and difference on closing.
- Closing report that can be printed.
- Reopen support for a closed session through the existing cash route.

### Employees, permissions, and branches
- Employee records with role, branch, active flag, and per-employee permissions.
- Employee PIN login alongside owner password login.
- Role presets for owner, admin, manager, cashier, inventory, and accountant.
- Branch management and a branch picker in the header when more than one branch exists.
- Permission-aware navigation and server-side permission checks on every route.

### Reports
- Report suite covering sales, items, payments, customers, suppliers, purchases,
  expenses, stock, low stock, cash movements, closing sessions, returns, profit,
  VAT, employee activity, and audit history.
- Date range and branch filters.
- CSV export and A4 print layout.
- Localized column headers and payment labels.

### Receipt designer
- Merchant receipt settings inside the existing Settings page, not a separate screen.
- 80mm and A4 width, font size, language, layout, logo position, alignment, and spacing.
- Toggles for logo, cashier, customer, branch, VAT number, CRN, address, phone, email,
  payment method, VAT lines, Hijri date, and QR.
- Separate Arabic and English thank-you text.
- Arabic 80mm and English 80mm preview tabs in the designer.
- Live preview, test print, and save through the existing settings endpoint.
- Saudi Riyal symbol rendered from the inline SVG symbol.

### Dashboard
- KPI cards for sales, net sales, gross profit, returns, expenses, cash, cards,
  customer balances, and register status.
- Seven-day sales bar chart.
- Recent sales, top products, and low-stock tables.
- Date range filter.

### Platform and UX
- Arabic-first RTL interface with an English LTR switch.
- Grouped sidebar navigation for sales, inventory, finance, and administration,
  with a slide-out drawer on narrow screens.
- Toasts, modal dialogs, empty states, and responsive layouts for narrow screens.

## Database changes

New tables added to the tenant schema:

- `branches`
- `stock_levels`
- `stock_moves`
- `customers`
- `suppliers`
- `purchases`, `purchase_items`, `purchase_payments`
- `expenses`
- `cash_sessions`, `cash_moves`
- `payments`
- `returns`, `return_items`
- `employees`
- `audit_log`
- `held_carts`

Existing tables were extended in place, including product fields, sale fields for
customer and branch, and settings keys for receipts. Store settings gained a
`vat_included` pricing flag and a `vat_enabled` master switch. All schema creation uses `CREATE TABLE IF NOT EXISTS`
and additive `ALTER TABLE` guards, so existing tenant data is preserved on deploy.

## API changes

New or extended tenant routes under `/api/s/:slug`:

- `GET/POST/PUT/DELETE /api/products`, `POST /api/products/:id/stock`,
  `POST /api/products/import`
- `GET /api/stock/moves`, `POST /api/stock/transfer`
- `GET/POST/PUT/DELETE /api/customers`, `POST /api/customers/:id/payment`,
  `GET /api/customers/:id/statement`
- `GET/POST/PUT/DELETE /api/suppliers`, `POST /api/suppliers/:id/payment`
- `GET/POST /api/purchases`, `GET /api/purchases/:id`, `POST /api/purchases/:id/payment`
- `GET/POST/DELETE /api/expenses`
- `GET /api/cash`, `POST /api/cash/open`, `POST /api/cash/move`,
  `POST /api/cash/close`, `POST /api/cash/reopen`
- `GET/POST /api/returns`
- `GET/POST/DELETE /api/held`
- `GET/POST/PUT/DELETE /api/employees`
- `GET/POST/PUT/DELETE /api/branches`
- `GET /api/audit`
- `GET /api/reports?kind&from&to&branch`
- `GET /api/dashboard?from&to&branch`
- `POST /api/login` now accepts either `{ password }` for the owner or
  `{ employee, pin }` for an employee.
- `POST /api/sales` accepts customer, branch, note, tendered amount, and split payments.
- `PUT /api/settings` accepts the receipt designer whitelist, `store.vat_included`
  and `store.vat_enabled`.
- `POST /api/sales` prices VAT per line using each product's tax flag, including
  proportional allocation of cart discounts and ZATCA line tax categories.

## Infrastructure requirements

- No new Cloudflare products, bindings, or paid subscriptions are required.
- The application runs on the existing Worker and Durable Object configuration in
  `wrangler.toml`, including the existing free-tier limits.
- No external database, queue, or object storage was introduced.
- Printing uses the browser print dialog, so no server-side print service is needed.

## Testing results

- `node --check worker.js` passes.
- `node --check public/js/app.js` passes.
- `node --test tests/` passes 15 of 15 tests.
- Browser QA with a mocked API covered the dashboard, POS, sales, inventory,
  customers, suppliers, purchases, expenses, cash, employees, branches, reports,
  and settings screens with no console errors.
- Checkout was exercised end to end in the browser harness, including tendered cash,
  change due, and the printed receipt layout.
- Arabic RTL and English LTR layouts were both reviewed on desktop and mobile.
- Barcode mode was exercised twice with the same code and produced one cart line at
  quantity two, with the correct total and VAT.
- The Arabic and English receipt previews were rendered at 80mm and inspected for
  metadata alignment, invoice numbering, totals, and payment rows.

## Known limitations

- ZATCA Phase 2 onboarding still requires the merchant's own CSID credentials and
  OTP from the ZATCA portal. The queue and onboarding routes exist, but no live
  clearance can be claimed without those credentials. See `docs/ZATCA-HANDOFF.md`.
- Receipt output depends on the browser and printer driver honouring the injected
  `@page` size. A physical 80mm printer was not available in this environment.
- Long receipts rely on the printer driver's continuous-roll behaviour; the app
  sends one document and never splits a sale into multiple receipts.
- Category names are merchant-entered data, so they are not translated by the
  language switch.
- No offline mode; the POS requires connectivity to the Worker.
- Barcode entry works through keyboard-wedge scanners; camera scanning is not included.
- Per-product VAT removal uses a zero-rated tax category when ZATCA signing is active;
  merchants should confirm the correct category for their goods with their tax adviser.

## Remaining work

- Real ZATCA production onboarding once merchant credentials are supplied.
- Optional hardware validation on the merchant's actual receipt printer.
