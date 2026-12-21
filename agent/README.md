# SnS Pos - Windows Printer Helper

The helper lets SnS Pos print receipts to Wi-Fi / Ethernet receipt printers from a Windows computer.

## For business owners

1. In SnS Pos, open **Settings > Devices & Printers > Connect network printer**.
2. Press **Download helper** and run the downloaded file.
3. Return to SnS Pos and press **Connect**. The helper pairs itself.

The setup keeps the helper running in the background and starts it with Windows.
It does not ask you to install Node.js or change any settings by hand.

## What the helper does

- Listens only on `127.0.0.1:17890`.
- Accepts print jobs only from the SnS Pos address and only with a random pairing token.
- Sends receipt bytes from the browser to the printer over raw TCP (port 9100 by default).
- Remembers printed job IDs, so a retry never prints the same receipt twice.

## For developers

- `install-windows.ps1` downloads a private copy of the Node runtime and the helper into `%LOCALAPPDATA%\SnSPrintHelper`, registers the logon task, and starts it.
- The deployed copy of the helper is `public/downloads/sns-print-agent.mjs`; the setup file is `public/downloads/SnS-Print-Agent-Setup.ps1`.
- Run the helper directly with `node agent/sns-print-agent.mjs --config agent/config.json`.
- The browser builds ESC/POS bytes with `public/js/escpos.js` and posts `{ job_id, printer: { host, port }, bytes_base64 }` to `/print`.
