// WebSocket subscriptions do not reserve HTTP/1 request slots. Keep event
// contents and refresh callbacks identical to the former per-tab EventSource.
export function subscribeTaskEvents({origin, WebSocketClass = WebSocket, onmessage, onopen, onunavailable,
  schedule = setTimeout, cancel = clearTimeout}) {
  const url = new URL('/api/events/ws', origin);
  url.protocol = url.protocol === 'https:' ? 'wss:' : 'ws:';
  let stopped = false, socket, retry;
  function connect() {
    if (stopped) return;
    let unavailable = false;
    const failed = () => { if (!stopped && !unavailable) { unavailable = true; onunavailable(); } };
    try { socket = new WebSocketClass(url.href); }
    catch { failed(); retry = schedule(connect, 3000); return; }
    socket.onmessage = event => { if (!stopped) onmessage(event); };
    socket.onopen = () => { if (!stopped) onopen(); };
    socket.onerror = failed;
    socket.onclose = () => { failed(); if (!stopped) retry = schedule(connect, 3000); };
  }
  connect();
  return () => { stopped = true; if (retry !== undefined) cancel(retry); socket?.close(); };
}
