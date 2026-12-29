# SnS Print Agent

The SnS Print Agent is a small background service for Windows (also runs on
macOS and Linux). SnS PoS in Chrome sends structured receipt jobs to the agent
on `127.0.0.1`, and the agent sends ESC/POS bytes to network thermal printers
over raw TCP (usually port 9100).

The Windows desktop app starts this agent inside itself and creates its token
automatically. Desktop users do not need Node.js, a script, or token entry.
The standalone install below is only for the browser edition. The agent needs
Node.js 18 or newer and no npm packages.

## Install on Windows

1. Install Node.js 18+ from <https://nodejs.org>.
2. Open PowerShell in this `agent` folder.
3. Run:

   ```powershell
   powershell -ExecutionPolicy Bypass -File install-windows.ps1
   ```

   The script copies the agent to `%LOCALAPPDATA%\SnSPrintAgent`, creates a
   random token in `config.json`, registers a scheduled task that starts the
   agent at sign-in, and prints the token once.
4. In SnS PoS open **Settings → Devices → Printers → Print agent**. Enter
   `http://127.0.0.1:17890` and the token. Click **Test connection**.

## Run manually

```bat
node agent\sns-print-agent.mjs --config agent\config.json
```

Copy `config.example.json` to `config.json` and set a random token (32+ chars)
and your POS origin in `allowedOrigins`.

## What it exposes

The agent listens on `127.0.0.1` only. It never listens on the local network.

| Method | Route     | Auth | Purpose |
| --- | --- | --- | --- |
| GET  | `/health` | Origin allowlist | Check that the agent is running |
| POST | `/probe`  | Token (`X-Print-Token`) | Test a TCP connection to a printer IP and port |
| POST | `/print`  | Token (`X-Print-Token`) | Print a structured job as ESC/POS bytes |

Security rules:

- The pairing token is required on every action except `/health`.
- Requests from a browser must come from an origin in `allowedOrigins`.
  Other websites are rejected with 403, so they cannot submit local print jobs.
- Printer addresses are validated (IP/hostname and port 1-65535).
- Each job has a job id. A completed job id is remembered for 7 days and is
  never printed twice. If a job was sent again after a connection error, the
  agent answers `duplicate` or asks the user to check the printer first.
- The agent reports success only after the TCP write to the printer completed.

## Supported printers

Any ESC/POS network printer that accepts raw TCP printing (JetDirect style)
should work: Epson TM series, Star TSP series, Xprinter, Bixolon, Rongta,
Sunmi, Gprinter and generic 58mm/80mm printers. Capabilities such as auto cut,
cash drawer pulse and QR printing are sent as standard ESC/POS commands; a
printer that does not support a command ignores it. Test each model before use.

## Config file

```json
{
  "host": "127.0.0.1",
  "port": 17890,
  "token": "random-token-at-least-32-characters",
  "allowedOrigins": ["https://sns-pos.obiz.workers.dev"],
  "printerTimeoutMs": 8000
}
```

`stateFile` (default `printed-jobs.json` next to the agent) keeps the job log
for duplicate protection.
