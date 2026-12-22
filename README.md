# WireScope

**A local-first HTTP traffic monitor and debugging workspace for browser and backend applications.**

WireScope brings HTTP request and response inspection into one local dashboard. It captures browser traffic through a Chrome extension and backend traffic through an opt-in Express middleware, sends both streams to a local ingestion API, stores events in SQLite, and pushes updates to the dashboard over WebSockets.

> **Project status:** MVP / development prototype. The source code and setup are provided for local development. The current implementation has not been represented as production-ready or security-audited.

---

## Why WireScope?

When debugging an application, developers often switch between browser DevTools, backend terminal output, API clients, and logs. This makes it difficult to see a request as one observable event and quickly compare its method, URL, status, headers, payload, and latency.

WireScope aims to provide one local workspace where developers can:

- Inspect browser requests from a tab they explicitly choose to monitor.
- Observe requests handled by an Express backend after adding the WireScope middleware.
- View request method, URL/path, status, source, timing, headers, and captured body previews.
- Search and filter captured traffic by URL/path, method, source, and status category in the dashboard.
- Inspect an individual event's request and response details.
- View high-level request/error/latency metrics and endpoint aggregates.
- Keep captured event data on the local machine in SQLite.

WireScope is a debugging and observability aid. It does not replace a full distributed tracing platform, a production APM service, or a security testing tool.

## Architecture at a glance

WireScope has two independent collectors and one shared local monitoring pipeline.

```mermaid
flowchart LR
    B["Browser tab"] --> CDP["Chrome DevTools Protocol"]
    CDP --> EXT["Chrome extension"]
    E["Express application"] --> SDK["@wirescope/express middleware"]
    EXT --> INGEST["Local ingestion API"]
    SDK --> INGEST
    INGEST --> REDACT["Normalize + redact common secrets"]
    REDACT --> DB[("SQLite database")]
    INGEST --> WS["WebSocket event broadcaster"]
    WS --> UI["React dashboard"]
    DB --> API["Traffic / project / analytics API"]
    API --> UI
```

### Main components

| Component | Location | Responsibility |
|---|---|---|
| Dashboard | `apps/dashboard` | React + Vite UI for traffic, filters, request inspector, endpoint aggregates, and settings |
| Local API/server | `apps/server` | Express REST API, ingestion, event normalization, redaction, SQLite persistence, and WebSocket broadcasting |
| Browser collector | `apps/extension` | Chrome Manifest V3 extension; attaches to a user-selected tab with `chrome.debugger` and listens for CDP Network events |
| Express collector SDK | `packages/express-sdk` | `wireScope()` middleware for observing requests and bounded response previews in an Express app |
| Shared event types | `packages/shared-types` | TypeScript interfaces for normalized traffic events |
| Example backend | `examples/express-api` | Small Express app for trying backend capture |
| Architecture notes | `docs/architecture.md` | Short description of the main data flow and security boundaries |

## How the system works

### 1. Browser traffic collection

The Chrome extension uses Manifest V3 and the Chrome DevTools Protocol (CDP).

1. Load the extension into Chrome as an unpacked extension.
2. Open the application you are authorized to debug.
3. Click the WireScope extension icon and choose **Start monitoring this tab**.
4. The extension attaches to that tab with `chrome.debugger` and enables the CDP `Network` domain.
5. It observes request-start, response-received, loading-finished, and loading-failed events.
6. It builds a normalized event containing request metadata and, when available, a bounded response-body preview.
7. It sends the event to the local ingestion endpoint at `http://127.0.0.1:7400/api/v1/ingest/events`.
8. Select **Stop monitoring** in the extension popup to detach from the tab.

The extension uses an explicit start/stop action. Chrome displays its debugger attachment warning because the extension requests debugger access. The extension currently uses the `default` project ID for browser events.

**Browser capture caveats:** CDP body retrieval is best-effort. Some response bodies cannot be retrieved, and binary/base64 responses are omitted rather than decoded into the dashboard. Browser cache behavior, service workers, streaming responses, browser restrictions, and navigation can affect what is observable. This MVP is not intended to capture every possible browser network payload.

### 2. Backend traffic collection

The backend collector is an Express middleware exported from `@wirescope/express`.

Add it to an Express application. Register body parsers before the middleware when you want parsed request bodies to be available.

```ts
import express from 'express';
import { wireScope } from '@wirescope/express';

const app = express();

app.use(express.json());

app.use(
  wireScope({
    endpoint: 'http://127.0.0.1:7400',
    projectId: 'my-api',
    enabled: true,
  })
);

app.get('/api/health', (_req, res) => {
  res.json({ ok: true });
});

app.listen(3000);
```

The middleware:

1. Creates a request ID and records the request start time.
2. Reads the method, URL, path, selected headers, query information, and parsed request body when available.
3. Wraps the Express response write/end methods to collect a bounded response preview.
4. Measures elapsed time and observes the response status and headers.
5. Sends a completed event to the local ingestion API when the response finishes.
6. Sends a failed event when a response connection closes before completion.
7. Treats collector delivery as best-effort; a failed local monitoring request should not intentionally fail the application request.

Configuration options:

| Option | Meaning |
|---|---|
| `endpoint` | WireScope server base URL. Defaults to `http://127.0.0.1:7400`. |
| `projectId` | Project identifier used to group backend events. |
| `sessionId` | Optional session identifier attached to events. |
| `enabled` | Set to `false` to bypass capture. Defaults to enabled. |
| `maxBodyBytes` | Maximum response/request body preview size. Defaults to 65,536 bytes. |
| `headersAllowlist` | Optional list of request header names to include. |

The middleware monitors only Express applications where it has been installed. It does not automatically discover or instrument arbitrary backend services.

### 3. Local ingestion and normalization

The local server runs on `127.0.0.1:7400`.

Both collectors send events to the same ingestion route. The API:

- Accepts a batch of events (up to 100 in one request).
- Resolves a project ID, defaulting to `default` when one is not provided.
- Normalizes method, URL/path, source, status, headers, body previews, state, error, and timing fields.
- Redacts a set of common sensitive header names and JSON object keys.
- Inserts new events or updates an existing event with the same ID.
- Publishes `traffic.created` or `traffic.updated` messages to connected dashboard clients.

The event lifecycle is represented by `pending`, `completed`, or `failed`. Browser events can be sent first as pending and then updated when the response finishes. The Express middleware sends its completed event after the response finishes.

### 4. SQLite persistence

The server uses `better-sqlite3` and creates the data directory/database automatically when it starts.

Default database location:

```text
apps/server/data/wirescope.sqlite
```

The schema contains:

- `projects` — project ID, name, description, and creation time.
- `traffic_events` — request/response metadata, status, duration, state, errors, timestamps, and serialized header/body previews.

Indexes are created for project/time, status code, and path queries. A retention cleanup task keeps the most recent 10,000 traffic records. The SQLite database is local application data and is excluded from Git.

### 5. Live dashboard updates

The React dashboard runs at `http://127.0.0.1:5173`.

It uses the local REST API to load projects, traffic, and overview metrics. It also opens a WebSocket connection at:

```text
ws://127.0.0.1:7400/ws
```

When the server broadcasts a new or updated event, the dashboard updates its in-memory traffic list. It also polls for traffic and metrics periodically as a fallback.

The dashboard currently provides:

- Overview metrics: total requests, error responses, average latency, and configured collector count.
- Live traffic table with method/status/source/time/duration.
- Client-side search and filters.
- Request inspector with general information, request/response headers, and body previews.
- Endpoint aggregates derived from the currently loaded traffic.
- Project selector and project creation.
- Clear traffic action and local collector connection status.

## Repository structure

```text
WireScope/
├── apps/
│   ├── dashboard/
│   │   ├── src/
│   │   │   ├── App.tsx
│   │   │   ├── main.tsx
│   │   │   └── style.css
│   │   ├── index.html
│   │   ├── package.json
│   │   ├── tsconfig.json
│   │   └── vite.config.ts
│   ├── extension/
│   │   ├── background.js
│   │   ├── manifest.json
│   │   ├── popup.html
│   │   └── popup.js
│   └── server/
│       ├── src/
│       │   └── index.ts
│       ├── package.json
│       └── tsconfig.json
├── docs/
│   └── architecture.md
├── examples/
│   └── express-api/
│       ├── README.md
│       └── server.mjs
├── packages/
│   ├── express-sdk/
│   │   ├── src/index.ts
│   │   ├── package.json
│   │   └── tsconfig.json
│   └── shared-types/
│       ├── src/index.ts
│       └── package.json
├── .gitignore
├── package.json
└── README.md
```

## Tech stack

| Layer | Technology |
|---|---|
| Dashboard | React, TypeScript, Vite, Lucide |
| Local API | Node.js, TypeScript, Express |
| Browser instrumentation | Chrome Extension Manifest V3, `chrome.debugger`, CDP Network domain |
| Backend instrumentation | Express middleware SDK |
| Persistence | SQLite via `better-sqlite3` |
| Live updates | WebSocket via `ws` |
| Workspace | npm workspaces |
| Development | TypeScript, tsx, concurrently |

## Getting started

### Prerequisites

- Node.js 20 or newer recommended.
- npm.
- Google Chrome or a Chromium-based browser for extension capture.
- Git.

Check your installed versions:

```bash
node --version
npm --version
git --version
```

### 1. Clone the repository

```bash
git clone https://github.com/Kushagrarai09/WireScope.git
cd WireScope
```

### 2. Install dependencies

Run this from the repository root:

```bash
npm install
```

This repository uses npm workspaces. A root install installs dependencies for the dashboard, server, and Express SDK workspaces.

> **Native dependency note:** `better-sqlite3` includes a native component. If installation fails on your machine, check that your Node.js version is supported and that your operating system has the required native build tools.

### 3. Start the local server and dashboard

```bash
npm run dev
```

This starts both development processes:

| Service | Address |
|---|---|
| Dashboard | http://127.0.0.1:5173 |
| Local REST API | http://127.0.0.1:7400 |
| WebSocket | ws://127.0.0.1:7400/ws |
| Health check | http://127.0.0.1:7400/api/v1/health |

Keep the terminal running while using WireScope.

### 4. Enable browser capture

1. Open `chrome://extensions`.
2. Enable **Developer mode**.
3. Click **Load unpacked**.
4. Select the repository's `apps/extension` folder.
5. Open a website or local frontend you are authorized to debug.
6. Click the WireScope extension icon.
7. Click **Start monitoring this tab**.
8. Generate activity in that tab and view the captured requests in the dashboard.
9. Click **Stop monitoring** when you are done.

If Chrome reports that the extension is debugging the tab, that is expected for the `chrome.debugger` permission used by this collector.

### 5. Enable backend capture (optional)

The example Express API is included to demonstrate backend monitoring.

First build the Express SDK:

```bash
npm run build --workspace @wirescope/express
```

Then, in a separate terminal from the repository root:

```bash
node examples/express-api/server.mjs
```

The example API listens at `http://127.0.0.1:3000`. Try these routes:

```text
GET  http://127.0.0.1:3000/api/health
GET  http://127.0.0.1:3000/api/users
POST http://127.0.0.1:3000/api/echo
```

For a POST request, send JSON such as:

```json
{
  "message": "Hello from WireScope"
}
```

The example middleware uses the project ID `demo-express-api`. Select/create the corresponding project in the dashboard to see those backend events. Browser extension events currently use the `default` project.

### 6. Build the workspaces

```bash
npm run build
```

The root build script builds the Express SDK, dashboard, and server in sequence.

## Local API reference

All REST paths are prefixed with `/api/v1`.

| Method | Endpoint | Description |
|---|---|---|
| GET | `/health` | Local server/database health |
| GET | `/projects` | List projects |
| POST | `/projects` | Create a project |
| POST | `/ingest/events` | Ingest a batch of normalized traffic events |
| GET | `/traffic` | List traffic; supports `projectId`, `method`, `status`, `source`, `search`, and `limit` query parameters |
| GET | `/traffic/:id` | Get one event by ID |
| DELETE | `/traffic` | Clear all traffic, or only a project when `projectId` is supplied |
| GET | `/analytics/overview` | Total count, error count, and average latency |
| GET | `/analytics/endpoints` | Aggregate endpoint request counts, latency, and errors |
| WebSocket | `/ws` | Live event notifications |

Example health request:

```bash
curl http://127.0.0.1:7400/api/v1/health
```

Example event ingestion shape:

```json
{
  "events": [
    {
      "id": "example-request-001",
      "projectId": "default",
      "source": "backend",
      "type": "request.completed",
      "state": "completed",
      "request": {
        "method": "GET",
        "url": "http://127.0.0.1:3000/api/health",
        "path": "/api/health",
        "headers": {}
      },
      "response": {
        "status": 200,
        "headers": {},
        "body": {
          "content": "{\\"ok\\":true}"
        }
      },
      "timing": {
        "startedAt": "2026-01-01T10:00:00.000Z",
        "completedAt": "2026-01-01T10:00:00.025Z",
        "durationMs": 25
      }
    }
  ]
}
```

The server accepts up to 100 events per ingestion request.

## Security and privacy

WireScope is designed for local development, but captured traffic can contain credentials, personal data, tokens, and other sensitive values. Treat it accordingly.

- The API binds to `127.0.0.1` by default rather than listening on every network interface.
- The browser collector is started and stopped by the user for a selected tab.
- The backend collector is opt-in and must be added to an Express service.
- The server and SDK redact common secret-like header names and JSON object keys, including authorization, cookie, password, token, and API-key fields.
- Body capture is bounded to a configurable preview size in the Express SDK; the browser collector also limits retrieved response previews.
- Non-JSON/plain-text content cannot be reliably inspected for secrets by key-based redaction.
- Redaction is best-effort and is not a guarantee that all sensitive information is removed.
- Do not use WireScope to monitor systems or traffic without permission.
- Do not expose the local API to a public network without adding authentication, authorization, transport security, and appropriate access controls.

The current local API does not implement user authentication or multi-user access control. It should not be deployed as an internet-facing service in its current form.

## Current MVP boundaries

The following are important limitations of the code as it exists today:

- Browser capture is based on CDP events for one explicitly attached tab; it is not a system-wide packet capture tool.
- Some browser requests, response bodies, binary payloads, streaming responses, and service-worker/cache behaviors may not be fully represented.
- Browser capture currently sends events to the `default` project. Backend capture uses the `projectId` configured in the Express middleware.
- Backend capture supports Express only and requires middleware integration in each backend application.
- Request-body capture in the SDK depends on body parsing middleware being registered before `wireScope()`.
- The dashboard filters the events it has loaded in the browser; it is not a full server-side query builder.
- Endpoint aggregates in the dashboard are calculated from the currently loaded traffic list.
- There is no authentication, role management, distributed tracing correlation, alerting engine, export workflow, or remote collector in this MVP.
- The source should be reviewed and tested in the target environment before relying on it for important debugging or operational decisions.

## Troubleshooting

**Dashboard says the collector is offline**

- Make sure `npm run dev` is running.
- Open http://127.0.0.1:7400/api/v1/health.
- Check whether port `7400` is already in use.
- Check the server terminal for SQLite or startup errors.

**No browser requests appear**

- Confirm the unpacked extension is enabled in `chrome://extensions`.
- Start capture from the extension popup after opening the target tab.
- Confirm the dashboard is using the `Default project`.
- Check the extension service worker console for local API errors.
- Verify that the target page generates new network activity after capture starts.

**No backend requests appear**

- Confirm the Express middleware is installed in the backend you are testing.
- Register `express.json()` before the WireScope middleware if parsed JSON request data is needed.
- Confirm the `endpoint` points to `http://127.0.0.1:7400`.
- Select a dashboard project matching the middleware's `projectId`.

**Native SQLite dependency installation fails**

- Use a supported Node.js LTS release.
- Review the `better-sqlite3` installation output.
- Install the native build tools required by your operating system, then run `npm install` again.

## Development roadmap

Potential next steps for the project (not all implemented yet):

- Add configurable project selection and session management to the browser extension.
- Improve request correlation and lifecycle handling across redirects and repeated CDP request IDs.
- Add richer payload viewers, export, and server-side pagination.
- Add configurable redaction rules and explicit capture policies.
- Add additional backend adapters beyond Express.
- Add automated unit, integration, and end-to-end tests.
- Add a hardened authentication and authorization layer before considering remote access.

## Contributing

1. Fork the repository.
2. Create a feature branch.
3. Keep changes focused and document behavioral changes.
4. Run the relevant build and tests available for the changed workspace.
5. Open a pull request describing the change and how it was verified.

Please do not commit `.env` files, credentials, local databases, `node_modules`, or build output.

## License

No license has been declared in this repository yet. Until a license is added, standard copyright restrictions apply to reuse and redistribution.

---

**WireScope — inspect the HTTP layer without leaving your development workflow.**
