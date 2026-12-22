# SnS Pos - Windows Printer Helper

The helper lets SnS Pos print receipts to Wi-Fi / Ethernet receipt printers from a Windows computer.

## For business owners

1. In SnS Pos, open **Settings > Devices & Printers > Connect network printer**.
2. Press **Download helper** and run the downloaded setup file.
3. The setup shows a short guide. Press **Next**, then **Install**.
4. Return to SnS Pos and press **Connect**. The helper pairs itself.

The setup works offline after the download. It does not ask you to install Node.js or any other software.
It keeps the helper running in the background and starts it with Windows.
To remove it, open **Windows Settings > Apps > SnS Pos Printer Helper > Uninstall**.

## What the helper does

- Listens only on `127.0.0.1:17890`.
- Accepts print jobs only from the SnS Pos address and only with a random pairing token.
- Sends receipt bytes from the browser to the printer over raw TCP (port 9100 by default).
- Remembers printed job IDs, so a retry never prints the same receipt twice.

## For developers

- `helper/main.go` - the helper in Go (standard library only). It creates `config.json` with a random token next to the exe on first start.
- `helper/installer.nsi` - NSIS installer. It copies `SnS-Print-Helper.exe` to `%LOCALAPPDATA%\SnSPrintHelper`, adds a logon start entry (`HKCU\...\Run`), registers an entry under **Settings > Apps**, starts the helper, and shows the setup guide page.
- The deployed download is `public/downloads/SnS-Print-Helper-Setup.exe` (the helper and installer in one file, about 3 MB).
- `sns-print-agent.mjs` - the older Node version of the same protocol. `tests/agent.test.js` runs it.

Build steps (Go 1.22+ and NSIS 3):

```
cd agent/helper
CGO_ENABLED=0 GOOS=windows GOARCH=amd64 go build -trimpath -ldflags "-s -w -H=windowsgui" -o SnS-Print-Helper.exe .
makensis installer.nsi
cp SnS-Print-Helper-Setup.exe ../../public/downloads/
```

- Run the helper locally with `go run . --config config.json`.
- The browser builds ESC/POS bytes with `public/js/escpos.js` and posts `{ job_id, printer: { host, port }, bytes_base64 }` to `/print`.
