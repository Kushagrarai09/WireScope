import { useEffect, useMemo, useState } from 'react';
import {
  Activity, AlertCircle, ArrowDownToLine, ArrowUpRight, Bug, CheckCircle2,
  ChevronDown, Clock3, Code2, Filter, Globe2, HardDrive, Layers3, Play,
  RefreshCw, Search, Settings2, ShieldCheck, Trash2, Wifi, X
} from 'lucide-react';

const API = 'http://127.0.0.1:7400/api/v1';
const WS = 'ws://127.0.0.1:7400/ws';

type Traffic = {
  id: string; project_id: string; source: string; method: string; url: string;
  path: string; status_code: number | null; duration_ms: number | null;
  state: string; request_headers: Record<string, string>; response_headers: Record<string, string>;
  request_body?: string; response_body?: string; error_message?: string;
  started_at: string; completed_at?: string;
};
type Project = { id: string; name: string };

function timeLabel(value?: string) {
  if (!value) return '—';
  return new Date(value).toLocaleTimeString([], { hour12: false });
}
function statusClass(status?: number | null) {
  if (!status) return 'status-pending';
  if (status < 300) return 'status-success';
  if (status < 400) return 'status-redirect';
  if (status < 500) return 'status-client';
  return 'status-server';
}
function pretty(value: unknown) {
  if (value == null || value === '') return 'No payload captured';
  try { return JSON.stringify(typeof value === 'string' ? JSON.parse(value) : value, null, 2); }
  catch { return String(value); }
}

export default function App() {
  const [events, setEvents] = useState<Traffic[]>([]);
  const [projects, setProjects] = useState<Project[]>([{ id: 'default', name: 'Default project' }]);
  const [projectId, setProjectId] = useState('default');
  const [selected, setSelected] = useState<Traffic | null>(null);
  const [search, setSearch] = useState('');
  const [method, setMethod] = useState('ALL');
  const [source, setSource] = useState('ALL');
  const [statusFilter, setStatusFilter] = useState('ALL');
  const [tab, setTab] = useState<'overview' | 'traffic' | 'endpoints' | 'settings'>('traffic');
  const [connected, setConnected] = useState(false);
  const [health, setHealth] = useState('Checking local collector…');
  const [stats, setStats] = useState({ total: 0, errors: 0, avgLatency: 0 });
  const [loading, setLoading] = useState(true);

  async function loadProjects() {
    try {
      const response = await fetch(`${API}/projects`);
      if (!response.ok) throw new Error('Collector unavailable');
      const data = await response.json();
      setProjects([{ id: 'default', name: 'Default project' }, ...data.filter((p: Project) => p.id !== 'default')]);
      setHealth('Local collector online');
    } catch { setHealth('Collector offline'); }
  }

  async function loadEvents() {
    try {
      const query = new URLSearchParams({ projectId, limit: '250' });
      const response = await fetch(`${API}/traffic?${query}`);
      if (!response.ok) throw new Error('Failed to load');
      setEvents(await response.json());
    } catch { setEvents([]); }
    finally { setLoading(false); }
  }

  async function loadStats() {
    try {
      const response = await fetch(`${API}/analytics/overview`);
      if (response.ok) setStats(await response.json());
    } catch { /* collector may be offline */ }
  }

  useEffect(() => {
    void loadProjects();
    void loadEvents();
    void loadStats();
    const socket = new WebSocket(WS);
    socket.onopen = () => setConnected(true);
    socket.onclose = () => setConnected(false);
    socket.onerror = () => setConnected(false);
    socket.onmessage = message => {
      try {
        const data = JSON.parse(message.data);
        if (data.type === 'traffic.created' || data.type === 'traffic.updated') {
          const row = data.payload as Traffic;
          if (row.project_id === projectId) {
            setEvents(previous => [row, ...previous.filter(item => item.id !== row.id)].slice(0, 250));
            void loadStats();
          }
        }
      } catch { /* ignore malformed events */ }
    };
    const timer = window.setInterval(() => { void loadEvents(); void loadStats(); }, 15000);
    return () => { socket.close(); window.clearInterval(timer); };
  }, [projectId]);

  const filtered = useMemo(() => events.filter(event => {
    const matchesSearch = !search || [event.url, event.path, event.id].some(value => value?.toLowerCase().includes(search.toLowerCase()));
    const matchesMethod = method === 'ALL' || event.method === method;
    const matchesSource = source === 'ALL' || event.source === source;
    const matchesStatus = statusFilter === 'ALL' ||
      (statusFilter === 'ERROR' ? (event.status_code || 0) >= 400 :
        statusFilter === 'SUCCESS' ? (event.status_code || 0) < 400 && !!event.status_code : !event.status_code);
    return matchesSearch && matchesMethod && matchesSource && matchesStatus;
  }), [events, search, method, source, statusFilter]);

  async function clearTraffic() {
    if (!window.confirm('Clear all stored traffic for this project?')) return;
    await fetch(`${API}/traffic?projectId=${encodeURIComponent(projectId)}`, { method: 'DELETE' });
    setEvents([]);
    setSelected(null);
    void loadStats();
  }

  async function createProject() {
    const name = window.prompt('Project name');
    if (!name?.trim()) return;
    const response = await fetch(`${API}/projects`, {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ name: name.trim() })
    });
    if (!response.ok) return;
    const project = await response.json();
    setProjects(previous => [...previous, project]);
    setProjectId(project.id);
  }

  const endpoints = useMemo(() => {
    const aggregate = new Map<string, { method: string; path: string; count: number; errors: number; latency: number }>();
    for (const event of events) {
      const key = `${event.method} ${event.path}`;
      const item = aggregate.get(key) || { method: event.method, path: event.path, count: 0, errors: 0, latency: 0 };
      item.count++;
      if ((event.status_code || 0) >= 400) item.errors++;
      item.latency += event.duration_ms || 0;
      aggregate.set(key, item);
    }
    return [...aggregate.values()].sort((a, b) => b.count - a.count);
  }, [events]);

  return <div className="app-shell">
    <aside className="sidebar">
      <div className="brand"><div className="brand-mark"><Activity size={20}/></div><div><strong>WireScope</strong><span>HTTP OBSERVABILITY</span></div></div>
      <div className="side-label">WORKSPACE</div>
      <div className="project-select"><Layers3 size={16}/><select value={projectId} onChange={e => setProjectId(e.target.value)}>{projects.map(project => <option key={project.id} value={project.id}>{project.name}</option>)}</select><ChevronDown size={13}/></div>
      <button className="create-project" onClick={() => void createProject()}>＋ New project</button>
      <div className="side-label nav-heading">MONITOR</div>
      <button className={tab === 'overview' ? 'nav-item active' : 'nav-item'} onClick={() => setTab('overview')}><Activity size={17}/> Overview</button>
      <button className={tab === 'traffic' ? 'nav-item active' : 'nav-item'} onClick={() => setTab('traffic')}><Wifi size={17}/> Live traffic <span className="nav-count">{events.length}</span></button>
      <button className={tab === 'endpoints' ? 'nav-item active' : 'nav-item'} onClick={() => setTab('endpoints')}><Globe2 size={17}/> Endpoints</button>
      <div className="side-label nav-heading">PREFERENCES</div>
      <button className={tab === 'settings' ? 'nav-item active' : 'nav-item'} onClick={() => setTab('settings')}><Settings2 size={17}/> Settings</button>
      <div className="sidebar-bottom"><div className="local-card"><div className="local-icon"><ShieldCheck size={17}/></div><div><strong>Local-first</strong><span>Your traffic stays on this machine.</span></div></div><div className="version">WIRESCOPE MVP <span>v1.0.0</span></div></div>
    </aside>

    <main className="main-content">
      <header className="topbar"><div className="breadcrumbs">Workspace <span>/</span> {tab === 'traffic' ? 'Live traffic' : tab.charAt(0).toUpperCase() + tab.slice(1)}</div><div className="top-actions"><span className={connected ? 'connection online' : 'connection'}><i/> {connected ? 'Live updates connected' : 'WebSocket disconnected'}</span><button className="icon-button" title="Refresh" onClick={() => { void loadEvents(); void loadStats(); }}><RefreshCw size={16}/></button><div className="avatar">WR</div></div></header>

      <div className="page-content">
        <div className="page-heading"><div><div className="eyebrow">LOCAL DEVELOPMENT MONITOR</div><h1>{tab === 'traffic' ? 'Live traffic' : tab === 'overview' ? 'Overview' : tab === 'endpoints' ? 'Endpoint analytics' : 'Settings'}</h1><p>Inspect requests and responses from your browser and backend applications.</p></div><div className="collector-state"><span className={health.includes('online') ? 'pulse-dot' : 'pulse-dot offline'}/>{health}</div></div>

        <section className="metrics-grid">
          <Metric icon={<Activity/>} label="Total requests" value={String(stats.total || events.length)} note="Captured traffic" />
          <Metric icon={<AlertCircle/>} label="Error responses" value={String(stats.errors || 0)} note="HTTP 4xx and 5xx" accent="red"/>
          <Metric icon={<Clock3/>} label="Average latency" value={stats.avgLatency ? `${stats.avgLatency} ms` : '—'} note="Across stored requests"/>
          <Metric icon={<CheckCircle2/>} label="Capture sources" value="2" note="Browser + backend"/>
        </section>

        {tab === 'settings' ? <section className="panel settings-panel"><h2>Collector configuration</h2><p>WireScope runs locally and listens only on the loopback interface.</p><div className="setting-row"><div><strong>Local API</strong><span>http://127.0.0.1:7400</span></div><span className="setting-tag">LOCAL</span></div><div className="setting-row"><div><strong>Dashboard</strong><span>http://127.0.0.1:5173</span></div><span className="setting-tag">VITE</span></div><div className="setting-row"><div><strong>WebSocket</strong><span>ws://127.0.0.1:7400/ws</span></div><span className="setting-tag">LIVE</span></div><div className="setting-row"><div><strong>Data storage</strong><span>SQLite · apps/server/data/wirescope.sqlite</span></div><span className="setting-tag">LOCAL</span></div><div className="notice"><ShieldCheck size={18}/> Common secret header and JSON field names are redacted before storage. Plain text payloads may still contain sensitive information.</div></section>
        : tab === 'endpoints' ? <section className="panel"><div className="panel-header"><div><h2>Top endpoints</h2><p>Aggregated from the currently loaded project traffic.</p></div></div><table className="traffic-table"><thead><tr><th>METHOD</th><th>ENDPOINT</th><th>REQUESTS</th><th>ERRORS</th><th>AVG LATENCY</th></tr></thead><tbody>{endpoints.map(row => <tr key={row.method+row.path}><td><Method value={row.method}/></td><td className="url-cell">{row.path}</td><td>{row.count}</td><td>{row.errors}</td><td>{Math.round(row.latency/row.count)} ms</td></tr>)}</tbody></table>{!endpoints.length && <EmptyState/>}</section>
        : <section className="panel traffic-panel">
          <div className="panel-header"><div><h2>{tab === 'overview' ? 'Recent activity' : 'Request explorer'}</h2><p>Live HTTP events captured by connected collectors.</p></div><div className="panel-actions"><button className="text-button" onClick={() => { void loadEvents(); void loadStats(); }}><RefreshCw size={14}/> Refresh</button><button className="text-button danger" onClick={() => void clearTraffic()}><Trash2 size={14}/> Clear</button></div></div>
          <div className="toolbar"><div className="search-box"><Search size={15}/><input placeholder="Search URL, path or request ID..." value={search} onChange={e => setSearch(e.target.value)}/>{search && <button onClick={() => setSearch('')}><X size={13}/></button>}</div><div className="filter-control"><Filter size={14}/><select value={method} onChange={e => setMethod(e.target.value)}><option value="ALL">All methods</option>{['GET','POST','PUT','PATCH','DELETE','OPTIONS'].map(value=><option key={value}>{value}</option>)}</select></div><div className="filter-control"><select value={source} onChange={e => setSource(e.target.value)}><option value="ALL">All sources</option><option value="browser">Browser</option><option value="backend">Backend</option></select></div><div className="filter-control"><select value={statusFilter} onChange={e => setStatusFilter(e.target.value)}><option value="ALL">Any status</option><option value="SUCCESS">Success</option><option value="ERROR">Errors</option><option value="PENDING">Pending</option></select></div></div>
          <div className="table-wrap"><table className="traffic-table"><thead><tr><th>STATUS</th><th>METHOD</th><th>REQUEST URL</th><th>SOURCE</th><th>DURATION</th><th>TIME</th></tr></thead><tbody>{filtered.map(event=><tr key={event.id} className={selected?.id===event.id?'selected-row':''} onClick={()=>setSelected(event)}><td><span className={`status-pill ${statusClass(event.status_code)}`}>{event.status_code || '—'}</span></td><td><Method value={event.method}/></td><td className="url-cell"><strong>{event.path}</strong><span>{event.url}</span></td><td><span className="source-label"><i className={event.source==='backend'?'backend-dot':'browser-dot'}/>{event.source}</span></td><td className="duration">{event.duration_ms == null ? 'Pending' : `${Math.round(event.duration_ms)} ms`}</td><td className="time-cell">{timeLabel(event.started_at)}</td></tr>)}</tbody></table>{loading ? <div className="table-empty">Loading captured traffic…</div> : !filtered.length ? <EmptyState/> : null}</div>
          <div className="table-footer"><span>Showing <strong>{filtered.length}</strong> of {events.length} requests</span><span>Auto-refresh every 15 seconds · WebSocket live updates</span></div>
        </section>}
      </div>
    </main>
    {selected && <div className="inspector-backdrop" onClick={()=>setSelected(null)}><aside className="inspector" onClick={e=>e.stopPropagation()}><div className="inspector-header"><div><div className="eyebrow">REQUEST INSPECTOR</div><h2>Request details</h2></div><button className="icon-button" onClick={()=>setSelected(null)}><X size={17}/></button></div><div className="inspector-url"><Method value={selected.method}/><strong>{selected.url}</strong></div><div className="detail-summary"><div><span>Status</span><strong className={statusClass(selected.status_code)}>{selected.status_code || 'Pending'}</strong></div><div><span>Duration</span><strong>{selected.duration_ms == null?'—':`${Math.round(selected.duration_ms)} ms`}</strong></div><div><span>Source</span><strong>{selected.source}</strong></div></div><div className="detail-section"><h3>General</h3><Detail label="Request ID" value={selected.id}/><Detail label="Started" value={new Date(selected.started_at).toLocaleString()}/><Detail label="Path" value={selected.path}/></div><Payload title="Request headers" value={selected.request_headers}/><Payload title="Request body" value={selected.request_body}/><Payload title="Response headers" value={selected.response_headers}/><Payload title="Response body" value={selected.response_body}/>{selected.error_message&&<div className="notice error-notice"><Bug size={16}/>{selected.error_message}</div>}</aside></div>}
  </div>;
}

function Metric({icon,label,value,note,accent}:{icon:React.ReactNode;label:string;value:string;note:string;accent?:string}) {
  return <div className="metric-card"><div className={`metric-icon ${accent||''}`}>{icon}</div><div className="metric-label">{label}</div><div className="metric-value">{value}</div><div className="metric-note">{note}</div></div>;
}
function Method({value}:{value:string}) { return <span className={`method method-${value.toLowerCase()}`}>{value}</span>; }
function EmptyState() { return <div className="empty-state"><div className="empty-icon"><Wifi size={22}/></div><strong>No matching requests</strong><span>Start browser capture or connect an Express backend to see traffic here.</span></div>; }
function Detail({label,value}:{label:string;value:string}) { return <div className="detail-row"><span>{label}</span><code>{value}</code></div>; }
function Payload({title,value}:{title:string;value:unknown}) { return <details className="payload-section"><summary>{title}<ArrowDownToLine size={13}/></summary><pre>{pretty(value)}</pre></details>; }
