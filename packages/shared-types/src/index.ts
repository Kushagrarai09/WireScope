export type TrafficSource = 'browser' | 'backend';
export type TrafficState = 'pending' | 'completed' | 'failed';
export interface TrafficEvent {
  id: string;
  projectId: string;
  sessionId?: string;
  source: TrafficSource;
  type: 'request.started' | 'request.completed' | 'request.failed';
  state: TrafficState;
  request: { method: string; url: string; path?: string; headers?: Record<string, string>; body?: unknown };
  response?: { status?: number; headers?: Record<string, string>; body?: unknown };
  timing?: { startedAt?: string; completedAt?: string; durationMs?: number };
  error?: { message?: string };
}
