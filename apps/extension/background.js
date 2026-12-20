const API = 'http://127.0.0.1:7400/api/v1';
const active = new Map();

async function send(events) {
  if (!events.length) return;
  try {
    await fetch(`${API}/ingest/events`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ events })
    });
  } catch (error) {
    console.warn('WireScope local server unavailable', error);
  }
}

async function start(tabId) {
  await chrome.debugger.attach({ tabId }, '1.3');
  await chrome.debugger.sendCommand({ tabId }, 'Network.enable', {
    maxTotalBufferSize: 5_000_000,
    maxResourceBufferSize: 1_000_000
  });
  active.set(tabId, { requests: new Map(), projectId: 'default' });
}

async function stop(tabId) {
  if (active.has(tabId)) {
    try { await chrome.debugger.detach({ tabId }); } catch {}
    active.delete(tabId);
  }
}

chrome.runtime.onMessage.addListener((message, _sender, reply) => {
  (async () => {
    try {
      if (message.type === 'START_CAPTURE') {
        await start(message.tabId);
        reply({ ok: true });
      } else if (message.type === 'STOP_CAPTURE') {
        await stop(message.tabId);
        reply({ ok: true });
      } else if (message.type === 'STATUS') {
        reply({ ok: true, active: active.has(message.tabId) });
      }
    } catch (error) {
      reply({ ok: false, error: error instanceof Error ? error.message : String(error) });
    }
  })();
  return true;
});

chrome.debugger.onEvent.addListener(async (source, method, params) => {
  const tabId = source.tabId;
  const session = active.get(tabId);
  if (!session) return;

  if (method === 'Network.requestWillBeSent') {
    const request = params.request;
    const id = `browser_${tabId}_${params.requestId}`;
    const event = {
      id, projectId: session.projectId, source: 'browser',
      type: 'request.started', state: 'pending',
      request: {
        method: request.method, url: request.url,
        path: (() => { try { return new URL(request.url).pathname; } catch { return request.url; } })(),
        headers: request.headers || {},
        body: request.postData ? { content: request.postData } : undefined
      },
      timing: { startedAt: new Date().toISOString() }
    };
    session.requests.set(params.requestId, { event, started: performance.now() });
    await send([event]);
  } else if (method === 'Network.responseReceived') {
    const item = session.requests.get(params.requestId);
    if (item) {
      item.event.response = {
        status: params.response.status,
        statusText: params.response.statusText,
        headers: params.response.headers || {}
      };
    }
  } else if (method === 'Network.loadingFinished') {
    const item = session.requests.get(params.requestId);
    if (!item) return;
    let body;
    try {
      const result = await chrome.debugger.sendCommand(
        { tabId }, 'Network.getResponseBody', { requestId: params.requestId }
      );
      body = result.base64Encoded ? '[base64 response omitted]' : result.body?.slice(0, 65536);
    } catch {}
    item.event.response = {
      ...(item.event.response || {}),
      body: body ? { content: body } : undefined
    };
    item.event.type = 'request.completed';
    item.event.state = 'completed';
    item.event.timing = {
      ...item.event.timing,
      completedAt: new Date().toISOString(),
      durationMs: Math.round(performance.now() - item.started)
    };
    await send([item.event]);
    session.requests.delete(params.requestId);
  } else if (method === 'Network.loadingFailed') {
    const item = session.requests.get(params.requestId);
    if (!item) return;
    item.event.type = 'request.failed';
    item.event.state = 'failed';
    item.event.error = { message: params.errorText || 'Network request failed' };
    item.event.timing = {
      ...item.event.timing,
      completedAt: new Date().toISOString(),
      durationMs: Math.round(performance.now() - item.started)
    };
    await send([item.event]);
    session.requests.delete(params.requestId);
  }
});

chrome.debugger.onDetach.addListener(source => {
  if (source.tabId !== undefined) active.delete(source.tabId);
});
chrome.tabs.onRemoved.addListener(tabId => {
  if (active.has(tabId)) active.delete(tabId);
});
