import type { Request, Response, NextFunction, RequestHandler } from 'express';
import { randomUUID } from 'node:crypto';

export interface WireScopeOptions {
  endpoint?: string;
  projectId: string;
  sessionId?: string;
  enabled?: boolean;
  maxBodyBytes?: number;
  headersAllowlist?: string[];
}

const SECRET = /^(authorization|cookie|set-cookie|proxy-authorization|password|passwd|token|access_token|refresh_token|secret|apikey|api_key|cvv)$/i;

function redact(value: any): any {
  if (Array.isArray(value)) return value.map(redact);
  if (value && typeof value === 'object') {
    const output: any = {};
    for (const [key, entry] of Object.entries(value)) {
      output[key] = SECRET.test(key) ? '[REDACTED]' : redact(entry);
    }
    return output;
  }
  return value;
}

function safeBody(value: any, maxBytes: number): string | undefined {
  if (value == null) return undefined;
  let text = Buffer.isBuffer(value)
    ? value.toString('utf8')
    : typeof value === 'string' ? value : JSON.stringify(redact(value));
  try { text = JSON.stringify(redact(JSON.parse(text))); } catch {}
  return text.length > maxBytes ? text.slice(0, maxBytes) + '…[truncated]' : text;
}

export function wireScope(options: WireScopeOptions): RequestHandler {
  const endpoint = (options.endpoint || 'http://127.0.0.1:7400').replace(/\/$/, '');
  const maxBytes = options.maxBodyBytes ?? 65536;

  return (req: Request, res: Response, next: NextFunction) => {
    if (options.enabled === false) return next();

    const id = `backend_${randomUUID()}`;
    const start = process.hrtime.bigint();
    const startedAt = new Date().toISOString();
    const headers: Record<string, string> = {};

    for (const [key, value] of Object.entries(req.headers)) {
      if (options.headersAllowlist && !options.headersAllowlist.includes(key.toLowerCase())) continue;
      headers[key] = Array.isArray(value) ? value.join(', ') : String(value ?? '');
    }

    const url = `${req.protocol}://${req.get('host') || 'localhost'}${req.originalUrl}`;
    const requestBody = safeBody(req.body, maxBytes);
    const base: any = {
      id, projectId: options.projectId, sessionId: options.sessionId,
      source: 'backend', type: 'request.started', state: 'pending',
      request: {
        method: req.method, url, path: req.path, headers,
        query: req.query,
        body: requestBody ? { content: requestBody } : undefined
      },
      timing: { startedAt }
    };

    const chunks: Buffer[] = [];
    let captured = 0;
    const originalWrite = res.write.bind(res);
    const originalEnd = res.end.bind(res);

    (res as any).write = function (chunk: any, ...args: any[]) {
      if (chunk && captured < maxBytes) {
        const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
        const length = Math.min(buffer.length, maxBytes - captured);
        chunks.push(buffer.subarray(0, length));
        captured += length;
      }
      return (originalWrite as any)(chunk, ...args);
    };

    (res as any).end = function (chunk: any, ...args: any[]) {
      if (chunk && captured < maxBytes) {
        const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
        const length = Math.min(buffer.length, maxBytes - captured);
        chunks.push(buffer.subarray(0, length));
        captured += length;
      }
      return (originalEnd as any)(chunk, ...args);
    };

    const emit = async () => {
      const completedAt = new Date().toISOString();
      const durationMs = Number(process.hrtime.bigint() - start) / 1e6;
      const responseBody = safeBody(Buffer.concat(chunks), maxBytes);
      const responseHeaders: Record<string, string> = {};
      for (const [key, value] of Object.entries(res.getHeaders())) {
        responseHeaders[key] = Array.isArray(value) ? value.join(', ') : String(value);
      }
      const event = {
        ...base, type: 'request.completed', state: 'completed',
        response: {
          status: res.statusCode, headers: responseHeaders,
          body: responseBody ? { content: responseBody } : undefined
        },
        timing: { startedAt, completedAt, durationMs }
      };
      try {
        await fetch(`${endpoint}/api/v1/ingest/events`, {
          method: 'POST', headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ events: [event] })
        });
      } catch { /* monitoring must never break the application */ }
    };

    res.once('finish', () => { void emit(); });
    res.once('close', () => {
      if (!res.writableFinished) {
        const event = {
          ...base, type: 'request.failed', state: 'failed',
          error: { message: 'Response connection closed before finish' },
          timing: {
            startedAt, completedAt: new Date().toISOString(),
            durationMs: Number(process.hrtime.bigint() - start) / 1e6
          }
        };
        void fetch(`${endpoint}/api/v1/ingest/events`, {
          method: 'POST', headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ events: [event] })
        }).catch(() => {});
      }
    });

    next();
  };
}
