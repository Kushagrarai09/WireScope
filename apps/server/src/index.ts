import express from 'express';
import cors from 'cors';
import Database from 'better-sqlite3';
import { WebSocketServer, WebSocket } from 'ws';
import { createServer } from 'node:http';
import { randomUUID } from 'node:crypto';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';

const HOST = '127.0.0.1';
const PORT = Number(process.env.WIRESCOPE_PORT || 7400);
const dataDir = join(process.cwd(), 'data');
mkdirSync(dataDir, { recursive: true });
const db = new Database(join(dataDir, 'wirescope.sqlite'));
db.pragma('journal_mode = WAL');
db.exec(`
CREATE TABLE IF NOT EXISTS projects (id TEXT PRIMARY KEY, name TEXT NOT NULL, description TEXT DEFAULT '', created_at TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS traffic_events (
 id TEXT PRIMARY KEY, project_id TEXT NOT NULL, session_id TEXT, source TEXT NOT NULL, method TEXT NOT NULL,
 url TEXT NOT NULL, path TEXT NOT NULL, status_code INTEGER, request_headers TEXT DEFAULT '{}', request_body TEXT,
 response_headers TEXT DEFAULT '{}', response_body TEXT, duration_ms REAL, state TEXT NOT NULL, error_message TEXT,
 started_at TEXT NOT NULL, completed_at TEXT, created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_traffic_project_time ON traffic_events(project_id, started_at DESC);
CREATE INDEX IF NOT EXISTS idx_traffic_status ON traffic_events(status_code);
CREATE INDEX IF NOT EXISTS idx_traffic_path ON traffic_events(path);
`);

const app = express();
app.use(cors({
  origin: [/^http:\/\/127\.0\.0\.1:5173$/, /^http:\/\/localhost:5173$/, /^chrome-extension:\/\//],
  credentials: false
}));
app.use(express.json({ limit: '1mb' }));
const httpServer = createServer(app);
const wss = new WebSocketServer({ server: httpServer, path: '/ws' });
const clients = new Set<WebSocket>();

wss.on('connection', socket => {
  clients.add(socket);
  socket.on('close', () => clients.delete(socket));
  socket.on('error', () => clients.delete(socket));
});

function broadcast(type: string, payload: unknown) {
  const message = JSON.stringify({ type, payload });
  for (const client of clients) {
    if (client.readyState === WebSocket.OPEN) client.send(message);
  }
}

function redact(value: unknown): unknown {
  const secret = /^(authorization|cookie|set-cookie|proxy-authorization|password|passwd|token|access_token|refresh_token|secret|apikey|api_key|cvv)$/i;
  if (Array.isArray(value)) return value.map(redact);
  if (value && typeof value === 'object') {
    const output: Record<string, unknown> = {};
    for (const [key, entry] of Object.entries(value as Record<string, unknown>)) {
      output[key] = secret.test(key) ? '[REDACTED]' : redact(entry);
    }
    return output;
  }
  return value;
}

function safeText(value: unknown, max = 65536): string | null {
  if (value === undefined || value === null) return null;
  let text = typeof value === 'string' ? value : JSON.stringify(redact(value));
  if (!text) return null;
  try { text = JSON.stringify(redact(JSON.parse(text))); } catch { /* plain text is not reliably redactable */ }
  return text.length > max ? text.slice(0, max) + '…[truncated]' : text;
}

const insert = db.prepare(`INSERT INTO traffic_events
(id,project_id,session_id,source,method,url,path,status_code,request_headers,request_body,response_headers,response_body,duration_ms,state,error_message,started_at,completed_at,created_at)
VALUES (@id,@projectId,@sessionId,@source,@method,@url,@path,@statusCode,@requestHeaders,@requestBody,@responseHeaders,@responseBody,@durationMs,@state,@errorMessage,@startedAt,@completedAt,@createdAt)
ON CONFLICT(id) DO UPDATE SET
status_code=excluded.status_code,response_headers=excluded.response_headers,response_body=excluded.response_body,
duration_ms=excluded.duration_ms,state=excluded.state,error_message=excluded.error_message,completed_at=excluded.completed_at`);

const update = db.prepare(`UPDATE traffic_events SET
status_code=@statusCode,response_headers=@responseHeaders,response_body=@responseBody,
duration_ms=@durationMs,state=@state,error_message=@errorMessage,completed_at=@completedAt
WHERE id=@id`);

function ensureProject(id: string, name?: string) {
  db.prepare('INSERT OR IGNORE INTO projects(id,name,description,created_at) VALUES(?,?,?,?)')
    .run(id, name || id, '', new Date().toISOString());
}

app.get('/api/v1/health', (_req, res) =>
  res.json({ status: 'ok', service: 'wirescope', database: 'connected' })
);

app.get('/api/v1/projects', (_req, res) =>
  res.json(db.prepare('SELECT * FROM projects ORDER BY created_at DESC').all())
);

app.post('/api/v1/projects', (req, res) => {
  const id = String(req.body.id || `project_${randomUUID()}`);
  const name = String(req.body.name || 'Untitled project').slice(0, 120);
  ensureProject(id, name);
  res.status(201).json(db.prepare('SELECT * FROM projects WHERE id=?').get(id));
});

app.post('/api/v1/ingest/events', (req, res) => {
  const events = Array.isArray(req.body.events) ? req.body.events.slice(0, 100) : [];
  let accepted = 0;

  for (const raw of events) {
    if (!raw || typeof raw !== 'object') continue;
    const event = raw as any;
    const request = event.request || {};
    const response = event.response || {};
    const id = String(event.id || `req_${randomUUID()}`);
    const projectId = String(event.projectId || 'default');
    ensureProject(projectId);

    const url = String(request.url || event.url || '');
    let path = String(request.path || '');
    try { if (!path) path = new URL(url).pathname; } catch { path = url; }

    const state = event.state || (event.type === 'request.failed' ? 'failed' :
      event.type === 'request.started' ? 'pending' : 'completed');
    const values = {
      id, projectId, sessionId: event.sessionId || null,
      source: event.source === 'backend' ? 'backend' : 'browser',
      method: String(request.method || event.method || 'GET').toUpperCase(),
      url, path,
      statusCode: response.status ?? event.statusCode ?? null,
      requestHeaders: JSON.stringify(redact(request.headers || {})),
      requestBody: safeText(request.body?.content ?? request.body),
      responseHeaders: JSON.stringify(redact(response.headers || {})),
      responseBody: safeText(response.body?.content ?? response.body),
      durationMs: event.timing?.durationMs ?? event.durationMs ?? null,
      state, errorMessage: event.error?.message || event.errorMessage || null,
      startedAt: event.timing?.startedAt || event.timestamp || new Date().toISOString(),
      completedAt: event.timing?.completedAt || null,
      createdAt: new Date().toISOString()
    };

    const existing = db.prepare('SELECT id FROM traffic_events WHERE id=?').get(id);
    if (existing) update.run(values);
    else insert.run(values);

    const row = db.prepare('SELECT * FROM traffic_events WHERE id=?').get(id);
    broadcast(existing ? 'traffic.updated' : 'traffic.created', row);
    accepted++;
  }
  res.json({ accepted });
});

app.get('/api/v1/traffic', (req, res) => {
  const projectId = String(req.query.projectId || '');
  const method = String(req.query.method || '').toUpperCase();
  const status = String(req.query.status || '');
  const source = String(req.query.source || '');
  const search = String(req.query.search || '');
  const limit = Math.min(500, Math.max(1, Number(req.query.limit || 100)));
  const where: string[] = [];
  const params: any[] = [];

  if (projectId) { where.push('project_id=?'); params.push(projectId); }
  if (method) { where.push('method=?'); params.push(method); }
  if (status) { where.push('status_code=?'); params.push(Number(status)); }
  if (source) { where.push('source=?'); params.push(source); }
  if (search) {
    where.push('(url LIKE ? OR path LIKE ?)');
    params.push(`%${search}%`, `%${search}%`);
  }

  const sql = `SELECT * FROM traffic_events ${where.length ? 'WHERE ' + where.join(' AND ') : ''}
    ORDER BY started_at DESC LIMIT ?`;
  const rows = db.prepare(sql).all(...params, limit).map((row: any) => ({
    ...row,
    requestHeaders: JSON.parse(row.request_headers || '{}'),
    responseHeaders: JSON.parse(row.response_headers || '{}')
  }));
  res.json(rows);
});

app.get('/api/v1/traffic/:id', (req, res) => {
  const row: any = db.prepare('SELECT * FROM traffic_events WHERE id=?').get(req.params.id);
  if (!row) return res.status(404).json({ error: 'Not found' });
  res.json({
    ...row,
    requestHeaders: JSON.parse(row.request_headers || '{}'),
    responseHeaders: JSON.parse(row.response_headers || '{}')
  });
});

app.delete('/api/v1/traffic', (req, res) => {
  const projectId = String(req.query.projectId || '');
  const result = projectId
    ? db.prepare('DELETE FROM traffic_events WHERE project_id=?').run(projectId)
    : db.prepare('DELETE FROM traffic_events').run();
  res.json({ deleted: result.changes });
});

app.get('/api/v1/analytics/overview', (_req, res) => {
  res.json(db.prepare(`SELECT COUNT(*) total,
    SUM(CASE WHEN status_code>=400 THEN 1 ELSE 0 END) errors,
    ROUND(AVG(duration_ms),1) avgLatency
    FROM traffic_events`).get());
});

app.get('/api/v1/analytics/endpoints', (_req, res) => {
  res.json(db.prepare(`SELECT method,path,COUNT(*) requests,ROUND(AVG(duration_ms),1) avgLatency,
    MAX(duration_ms) maxLatency,SUM(CASE WHEN status_code>=400 THEN 1 ELSE 0 END) errors
    FROM traffic_events GROUP BY method,path ORDER BY requests DESC LIMIT 30`).all());
});

setInterval(() => {
  db.prepare(`DELETE FROM traffic_events WHERE id IN (
    SELECT id FROM traffic_events ORDER BY started_at DESC LIMIT -1 OFFSET 10000
  )`).run();
}, 60_000).unref();

httpServer.listen(PORT, HOST, () =>
  console.log(`WireScope API running at http://${HOST}:${PORT}`)
);
