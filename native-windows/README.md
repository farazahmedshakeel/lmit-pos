# SnS PoS Native (Windows, no Electron, no Chromium)

This is a separate fully native Windows desktop app built with WPF on .NET 8.
The existing Electron app under `desktop/` is kept unchanged as a fallback.

## What it uses

- Native Windows window and controls (WPF). No browser engine, no Chromium, no Electron.
- The existing local POS server (`desktop/local/server.js`) runs as a hidden Node
  background service. It keeps the same SQLite database, accounts, sync, licensing
  and online-store behaviour as the current Windows app.
- Receipts, labels and reports print with native WPF printing: silently to the chosen
  Windows printer (or the Windows default printer), with the Windows print dialog as
  fallback. Receipts use the same data and ZATCA QR code as the Electron app.
- Network printers (print agent, ePOS/Star, direct) and printer history use the same
  local server APIs as the Electron app. The print agent stays a separate Node tool.
- Native Windows save/open dialogs for JSON backups, CSV exports and restores.
- Verified SQLite database backups through the existing local server.
- The same data folder as the current app (`%ProgramData%\SnS PoS`, fallback
  `%LOCALAPPDATA%\SnS PoS\data`). Test edition uses `SnS PoS Test`.

## Build

Needs .NET 8 SDK and Node 24 on Windows:

```powershell
node desktop/sync-assets.mjs
dotnet publish native-windows/src/SnSPos.Native/SnSPos.Native.csproj -c Release -r win-x64 --self-contained true -p:PublishSingleFile=true -p:IncludeNativeLibrariesForSelfExtract=true -p:EnableCompressionInSingleFile=true -o native-windows/publish
Copy-Item (Get-Command node).Source native-windows/publish/node.exe
makensis native-windows/packaging/installer.nsi
```

The workflow `.github/workflows/native-windows.yml` runs on `windows-latest`:
existing backend tests, publish of the self-contained app, runtime smoke test of the
published app (`--test --selftest`, which exercises the API flows and opens every
screen), NSIS installer build, silent install, runtime smoke test of the installed
app, silent uninstall, and upload of
`SnS-PoS-Native-Setup.exe` as an artifact.

## Screens and functions

- First-run sign-in with online store activation, regular sign-in, 3-day offline
  unlock screen, machine-linked block screen.
- Store onboarding.
- Dashboard with sales totals, recent sales, top products, low stock and a
  "Needs your attention" card from the Smart Center notifications.
- Header alerts button: operational alert list, mark read / mark all read, open the
  related screen.
- Sales screen (POS): search/barcode, cart, discount, payment (cash/card/mada/
  transfer/credit/split with per-method amounts, fill remainder and change),
  cash change, add customer, invoice note, line edit (quantity, unit price with
  the sales.discount permission, line note) by double-click or the Edit button,
  hold invoice (keeps split amounts, notes and custom prices), held invoices
  (resume/replace/delete), automatic receipt print or print preview (setting in
  Settings). Keyboard: F1 clear, F2 hold, F3 discount, F4 held invoices, F5 print
  last receipt, F6 customer, F7 payment, F8 search, F9 / Ctrl+Enter complete sale.
- Products: list, add/edit, product card (price, cost, margin, stock, details;
  edit and adjust stock from the card), stock adjust, delete, export CSV, import
  CSV/TSV (same column names and rules as the web app), price list print, A4
  inventory print, sample catalog load, and barcode label designer (sizes 50x30,
  40x30, 38x25, 58x40, 70x40; roll printer or A4 sheet; Code128).
- Sales history: date range, details, receipt print, refund with item/quantity
  selection and paid-price ratio, void.
- Customers and suppliers: list, search, add/edit, archive/restore, statement,
  payment.
- Purchases: list, add with supplier/lines/discount/paid, detail, pay.
- Expenses: date range, list, add, delete.
- Cash register: open, withdraw, deposit, handover to another employee, close with
  cash count, moves list, closed sessions with printed closing report, handover log.
- Employees and permissions: list, add/edit, role, branch, PIN, permission toggles,
  active flag.
- Branches: list, add/edit, stock transfer between branches.
- Detailed reports suite (16 kinds): daily sales, products, categories, employees,
  branches, payments, profit, expenses, VAT, inventory valuation, stock movements,
  customers, suppliers, returns, cash sessions, daily closing. Dynamic columns,
  totals row, CSV export and native print.
- Smart Center with five tabs: overview (daily/weekly, top items, alerts,
  notifications, print closing report), stock (reorder suggestions with copy/print
  purchase order, forecast, expiring items), monitor (cashiers and activity),
  reconcile (daily payment totals with editable bank settlement) and ask (assistant
  chat).
- Printers and devices window: list of Windows printers with recommended receipt
  printers, chosen printer, print mode (silent or preview), network printer
  add/edit/delete (agent, ePOS/Star, direct), agent address and token, test
  connection and test receipt, print history with retry.
- Automation Center: eight automation rules and seven alert thresholds.
- Receipt designer preview: live preview of the receipt layout with the current
  Settings options, then print or open Settings.
- Settings: seller and store details (CRN, branch, website, address parts, logo
  image), store behavior toggles, decimals, receipt designer keys with preview and
  test print, printing card (chosen printer, print mode, printers, alerts), VAT
  return calculator with print/CSV, ZATCA onboarding card (shown when the store has
  the ZATCA feature; prepare/OTP/checks/production/pending retry), JSON backup and
  restore, verified database backup, data/backup folders, online store connection,
  change password.
- Advanced Settings: system status, diagnostics text, data and backup folder links.
- Arabic and English with RTL/LTR layout switching.
- Quick actions palette (Ctrl+K or the header button): search a screen or action
  (screens, alerts, printers, language, sign out), then press Enter.

## Offline behaviour

The desktop app sells through its local POS service on the same PC. Loss of
internet does not block sales, receipts or reports. Pending sales sync to the
online store when the link returns. The browser PWA has its own offline queue in
the browser; the native desktop app does not need or use it.
