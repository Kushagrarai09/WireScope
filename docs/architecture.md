# WireScope Architecture

WireScope is a local-first HTTP monitoring tool made of two independent collectors that send normalized traffic events to one local ingestion service.

## Components

- **Browser collector:** Chrome Manifest V3 extension. It attaches to the explicitly selected active tab using Chrome DevTools Protocol through `chrome.debugger`, observes Network events and forwards completed traffic to the local API.
- **Backend collector:** Express middleware package. Add `wireScope()` to an Express application to observe incoming requests and bounded response previews.
- **Monitoring API:** Node.js + Express server bound to `127.0.0.1:7400`. It normalizes and redacts common secret fields, persists events and broadcasts updates through WebSockets.
- **Storage:** SQLite database stored under `apps/server/data`.
- **Dashboard:** React + Vite interface at `127.0.0.1:5173`.

## Data flow

```text
Chrome tab -> CDP extension ----\
                                 -> Local API -> Redaction -> SQLite
Express app -> Express SDK -----/                         -> WebSocket -> Dashboard
```

## Security boundaries

Capture is explicit and user-initiated. The server listens on loopback only. The tool is intended for authorized local development debugging. Header and JSON-key redaction covers common secret names, but arbitrary text payloads cannot be reliably sanitized. Do not capture sensitive traffic without reviewing the implications.
