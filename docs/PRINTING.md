# SnS PoS - Network Receipt Printing

This document describes the printer management and printing system added to
SnS PoS. It covers the architecture, the Windows print agent, iPad support, the
security model, the database changes, what was tested, and what still needs
real hardware validation.

## 1. Overview

SnS PoS stays a Cloudflare Worker web app. No part of the checkout, sales,
inventory, VAT, invoice, database or permission design was replaced.

Printing is split into four layers:

| Layer | File | Responsibility |
| --- | --- | --- |
| ESC/POS builder | `public/js/escpos.js` | Turns a structured receipt document into ESC/POS bytes (shared by browser and agent) |
| Printing service | `public/js/printing.js` | Builds structured print jobs from stored sale data and routes them to a transport |
| Printer UI | `public/js/printers-ui.js` | Settings → Devices → Printers: list, add/edit/remove, test, history, agent pairing |
| Worker API + storage | `worker.js` | `printers` and `print_jobs` tables, validation, permissions, status, history, alerts |

Supported transports (a new manufacturer only needs a new transport branch in
`dispatch()` and a UI option; checkout does not change):

| Transport | How it prints | Platform |
| --- | --- | --- |
| `agent` | Browser → SnS Print Agent on `127.0.0.1` → raw TCP ESC/POS to printer IP:9100 | Chrome on Windows (also macOS/Linux) |
| `epson_epos` | Browser → printer HTTP `…/cgi-bin/epos/service.cgi` with ePOS-Print XML | Chrome and Safari on iPadOS (if the printer/model supports ePOS-Print) |
| `star_webprnt` | Browser → printer HTTP `/StarWebPRNT/SendMessage` with WebPRNT XML | Chrome and Safari on iPadOS (if the printer/model supports WebPRNT) |
| `browser` | Existing browser print dialog (AirPrint / system driver) | Any platform; opt-in only |

The existing browser print flow is preserved. It is used when no default
network printer is configured for the branch. It is never used as a silent
fallback when a configured network printer fails: a failed network job shows an
error and is logged.

## 2. Structured print jobs

Every job has: job id, type, printer destination, branch, optional sale id,
and a payload snapshot. Job types: `receipt`, `duplicate`, `refund`,
`register_report`, `label`, `kitchen_ticket`, `test`.

`buildSaleDoc()` builds receipts from the **stored** sale row and stored
`sale_items` (names, quantities, unit prices, line totals, discount, net, VAT,
total, paid, change, payment method, invoice number, ISO time, QR). Nothing is
recalculated from current product prices or current VAT settings. Historical
reprints therefore match the original invoice.

VAT and total values are taken as-is from the transaction. If the ZATCA feature
is active, the signed totals and QR generated at checkout are used.

## 3. Job lifecycle and reliability

Statuses: `pending` → (`dispatch`) → `completed` or `failed`. The browser
creates the job on the worker before sending it, then reports the result:

- `completed` only after the transport confirms: the agent confirms the TCP
  write completed, ePOS must return `success="true"`, Star WebPRNT must reply
  HTTP 200 without an error element.
- `failed` with the error text. Failed jobs appear in print history and raise a
  `printer_failed` alert (if enabled).
- Retrying a failed job resets the same job row and reuses the **same job id**.
  The agent keeps a job log for 7 days and refuses to print a job id twice. If
  a previous attempt has an uncertain state (socket wrote data, then failed), the
  agent returns an error asking the user to check the printer instead of
  printing again.
- A network failure before connect clears the agent's marker, so a true retry
  prints once.

Printer status (`online` / `offline`, last OK time, last error) is stored on
the printer and shown in the list.

## 4. Windows print agent

Folder: `agent/`

In the Windows desktop app, `desktop/main.js` imports `startPrintAgent()` from
`sns-print-agent.mjs` and starts the agent inside Electron when the app opens.
The agent uses `127.0.0.1:17890` (or a free local port if it is busy), creates
its token once in `<dataDir>/config/print-agent.json`, and the POS page reads
the address and token through `window.snsDesktop.printAgent`. No separate
install, scheduled task or token entry is needed on desktop. The installed
exe includes `desktop/agent/sns-print-agent.mjs`. Desktop network printer jobs
(`agent` transport) are sent to this built-in agent `/print` route, so desktop
uses the same job de-duplication and error messages as the standalone agent.
The local server `/local-print` route is only a fallback when the agent cannot
start, and for Android.

- `sns-print-agent.mjs` - Node.js 18+, zero dependencies, HTTP server bound to
  `127.0.0.1:17890` only.
- `install-windows.ps1` - copies files to `%LOCALAPPDATA%\SnSPrintAgent`,
  generates a random token in `config.json`, registers a logon Scheduled Task,
  starts the agent, and prints the token once.
- `config.example.json`, `README.md`.

Endpoints:

| Method | Route | Auth | Purpose |
| --- | --- | --- | --- |
| GET | `/health` | Origin allowlist | Agent presence for the UI |
| POST | `/probe` | `X-Print-Token` | TCP connect test to printer IP/port |
| POST | `/print` | `X-Print-Token` | Build ESC/POS with `public/js/escpos.js` and send over TCP |

Security:

- Listens on loopback only.
- Token required for `/print` and `/probe`; token compare uses timing-safe hash
  comparison.
- `Origin` header must match `allowedOrigins` (default:
  `https://sns-pos.obiz.workers.dev`). Other websites get HTTP 403, so they
  cannot submit print jobs to the local agent.
- Printer host and port are validated. No printer IP is hardcoded in the app;
  each printer row is stored per store and branch.
- Agent token and address are stored in the browser's localStorage on the
  paired device; the token is not stored on the server.

Pairing: Settings → Devices → Printers → **Print agent**, enter
`http://127.0.0.1:17890` and the token, click **Test connection**.

## 5. ESC/POS support

`public/js/escpos.js` builds:

- 58 mm (32 columns) and 80 mm (48 columns) layouts
- store header (name, branch, address, phone, VAT, CRN), title, invoice number
  and time, cashier/branch meta, item lines, totals, payment, note, footer, QR
- init, bold, double size, alignment, feed
- partial cut (`GS V B 0`) when the printer has auto-cut enabled
- cash drawer pulse (`ESC p`) when the printer has "open drawer" enabled and
  the sale was paid in cash (or split with cash)
- QR code via the standard `GS ( k` store/print sequence
- encoding: Windows-1256 (Arabic code page), Windows-1252, UTF-8
- Arabic: for UTF-8 output, letters are shaped to presentation forms and
  arranged in visual order. For CP1256 the base Arabic letters are sent and the
  printer firmware is expected to shape them.

Capabilities differ per model. Unsupported commands are normally ignored by
printers. Nothing is marked successful unless the printer/agent confirms it.

## 6. iPad and iPadOS

Safari cannot open raw TCP sockets, so the `agent` transport is not offered on
iPad. Supported options are:

1. **Epson ePOS-Print** (`epson_epos`): Epson network printers that support
   ePOS-Print receive XML over HTTP directly from Safari. Default port 80.
2. **Star WebPRNT** (`star_webprnt`): Star printers with WebPRNT receive XML
   over HTTP directly from Safari. Default port 80.
3. **AirPrint / browser** (`browser`): offered as an additional option only.
   It opens the system print dialog and does not support paper cut, cash drawer
   or ESC/POS formatting.

Browser CORS behavior differs between models and firmware. If Safari blocks
cross-origin reads, connection tests report that they cannot verify the device
and a test receipt must be used to confirm printing. The UI states this
clearly.

## 7. Printer management UI

Settings → Devices → Printers:

- Printer list with name, transport, address, branch/terminal, paper, online /
  offline / not-tested status, last successful test time, last error.
- Add/edit/remove printer: name, transport, IP + port, branch, terminal,
  manufacturer, model, paper width 58/80, copies 1-5, auto cut, encoding,
  Arabic support, cash drawer, default receipt printer, enabled.
- Test connectivity: TCP probe through the agent; HTTP reachability check for
  ePOS/WebPRNT with a clear note when the browser cannot confirm the device.
- Test receipt.
- Print history with pending/completed/failed jobs, error text and Retry.
- Agent installation status and pairing dialog.
- iPad compatibility note.
- Printers are stored per branch. Non-manager employees with a branch only see
  and use printers of their branch. Printer management needs `settings.manage`;
  printing needs `pos.use`.

Duplicate copies: the receipt modal has a **Duplicate** button that sends a
`duplicate` job with a "DUPLICATE / نسخة مكررة" label and still uses the stored
sale data.

Register closing report: if a network printer is the branch default, the
closing report is sent as a structured `register_report` job; otherwise the
existing paper/A4 report print is unchanged.

## 8. Database changes (Worker Durable Object)

Created automatically by `CREATE TABLE IF NOT EXISTS` in the existing schema;
no manual migration is needed:

- `printers` - printer configuration, defaults, status and last error.
- `print_jobs` - job id, type, printer, sale, status, attempts, payload,
  error, user, branch, timestamps.
- `alerts` - operational alert records.
- `cash_handovers` - documented cash handovers between employees.
- Unique partial index `idx_sales_client_ref` on `sales.client_ref` for offline
  duplicate protection.

Existing tables and columns are untouched except the additive import fields
already supported (`sku`, `description`).

## 9. Related additions in this change

- **Product import**: accepts Foodics-style TSV/CSV headers (`Product`,
  `ProductGroup`, `SKU`, `Barcode`, `Measurement`, `Cost`, `Markup`, `Price`,
  `Tax`, `IsTaxInclusive`, `IsService`, `IsEnabled`, `Description`, `Quantity`,
  `Supplier`, `ReorderPoint`), empty SKU, quoted TSV, Arabic headers, and
  catalogues up to 25,000 products (uploaded in batches of 1,500). Prices
  marked tax-exclusive are converted when the store displays tax-inclusive
  prices.
- **Cashier handover**: `POST /api/cash/handover`, UI in Cash Register and the
  POS cash panel. Transfers the open register session to another active
  employee with counted cash, expected cash, difference and note recorded in
  `cash_handovers`. A difference above the threshold raises an alert.
- **Transaction recovery**: the open cart is saved to localStorage after every
  change. After a crash or refresh, a dialog offers to resume or discard the
  unfinished sale. Stock, products and totals are revalidated on resume.
- **Offline operation**: configurable per store (Sales → Offline operation).
  Offline sales are idempotent via `client_ref`; only eligible sales (cash only
  when configured, no credit sales, local stock check) are queued. Failed
  queued sales can be retried or dismissed in the offline panel.
- **Operational alerts**: manager alerts for low stock, failed payments,
  printer failures, unusual discounts, excessive refunds and register
  discrepancies; thresholds in Settings → Automation. Sidebar bell opens the
  alert list.

## 10. Testing status

Automated tests (run with `node --test tests/*.test.js`):

- `tests/import.test.js`: delimiter detection, quoted TSV, Foodics headers,
  empty SKU, tax-exclusive conversion, IsEnabled/IsService/ReorderPoint, Arabic
  headers, skip rows without name, 8,500-row catalogue parse.
- `tests/printing.test.js`: ESC/POS init, totals/strings in bytes, 58/80 mm
  divider widths, cut command, auto-cut off, drawer pulse on/off, copies, QR
  command present, Arabic shaping and UTF-8/CP1256/CP1252 encoding, structured
  document text.
- Existing POS core and ZATCA tests continue to pass.

Verified in code and unit tests:

- ESC/POS byte generation, document content, totals not recalculated.
- Import parsing for large Foodics-style files.
- Worker routes and schema assemble (`wrangler deploy --dry-run`).
- Agent module syntax and build path.

**Not yet validated on real hardware** (requires a printer / Windows PC / iPad):

- Actual TCP print, paper feed, physical cut and cash drawer pulse on a
  specific printer model.
- Epson ePOS-Print XML acceptance by specific Epson models and Safari CORS
  behavior on iPadOS.
- Star WebPRNT XML acceptance by specific Star models and iPadOS Safari.
- Arabic glyph joining/order on specific printer firmware.
- Agent scheduled task under a real Windows account.
- Full end-to-end checkout printing with ZATCA-signed QR on hardware.

These items must be tested with the target hardware before production use.
