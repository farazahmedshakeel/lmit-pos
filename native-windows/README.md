# SnS PoS Native (Windows, no Electron, no Chromium)

This is a separate fully native Windows desktop app built with WPF on .NET 8.
The existing Electron app under `desktop/` is kept unchanged as a fallback.

## What it uses

- Native Windows window and controls (WPF). No browser engine, no Chromium, no Electron.
- The existing local POS server (`desktop/local/server.js`) runs as a hidden Node
  background service. It keeps the same SQLite database, accounts, sync, licensing
  and online-store behaviour as the current Windows app.
- Native Windows printing dialog for receipts, closing reports and tabular reports,
  with the same receipt data and ZATCA QR code.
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
- Dashboard with sales totals, recent sales, top products and low stock.
- Sales screen (POS): search/barcode, cart, discount, payment (cash/card/mada/
  transfer/credit), cash change, add customer, hold invoice, held invoices
  (resume/replace/delete), automatic receipt print.
- Products list, add/edit, stock adjust, delete.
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
- Smart Center: daily/weekly overview, alerts and stock forecast/reorder list.
- Settings: seller and store details (CRN, branch, website, address parts, logo
  image), store behavior toggles, decimals, receipt designer keys with test print,
  VAT return calculator with print/CSV, ZATCA onboarding card (shown when the store
  has the ZATCA feature; prepare/OTP/checks/production/pending retry), JSON backup
  and restore, verified database backup, data/backup folders, online store
  connection, change password.
- Advanced Settings: system status, diagnostics text, data and backup folder links.
- Arabic and English with RTL/LTR layout switching.

## Not yet ported from the Electron app

- Offline sale queue for the desktop (sales still require the local service, as in
  every normal local session).
- Printer agent/device manager screen and barcode label designer/printing. Native
  receipts and reports use the Windows print dialog.
- Full Smart Center tabs (stock monitor, cash reconciliation, AI assistant) and
  automation rule editor; the native Smart Center shows overview, alerts and
  forecast/reorder data.
- Receipt designer visual preview (layout options are saved and test-printed).
