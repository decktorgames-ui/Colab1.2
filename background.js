const origin = 'https://colab.research.google.com';
const sessions = new Map();

function badge(tabId, text, color = '#0e7669') {
  chrome.action.setBadgeBackgroundColor({ tabId, color }).catch(() => {});
  chrome.action.setBadgeText({ tabId, text }).catch(() => {});
}

chrome.commands.onCommand.addListener(async (command, tab) => {
  if (command !== 'toggle-sync') return;
  const active = tab ?? (await chrome.tabs.query({ active: true, lastFocusedWindow: true }))[0];
  if (active?.id) chrome.tabs.sendMessage(active.id, { type: 'toggle' }, { frameId: 0 }).catch(() => {});
});

function validServer(address) {
  try {
    const url = new URL(address);
    const local = ['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname);
    return !url.username && !url.password && !url.hash &&
      (url.protocol === 'wss:' || (local && url.protocol === 'ws:'));
  } catch { return false; }
}

chrome.runtime.onConnect.addListener(port => {
  const { tab, frameId, origin: source } = port.sender ?? {};
  if (port.name !== 'colab-sync' || !tab || frameId !== 0 || source !== origin) {
    port.disconnect();
    return;
  }
  const id = tab.id;
  sessions.get(id)?.();
  sessions.set(id, finish);
  let socket, keepAlive, timeout, retry, settings;
  let closed = false;
  let paired = false;

  function post(message) {
    try { port.postMessage(message); } catch { finish(); }
  }

  function finish() {
    if (closed) return;
    closed = true;
    clearInterval(keepAlive);
    clearTimeout(timeout);
    clearTimeout(retry);
    socket?.close();
    sessions.delete(id);
    badge(id, '');
    port.disconnect();
  }

  function fail(reason) {
    post({ type: 'error', reason });
    finish();
  }

  function connect() {
    if (closed) return;
    paired = false;
    badge(id, '...', '#b45309');
    post({ type: 'connecting' });
    const { serverUrl, roomId, notebookId, clientId } = settings;
    try { socket = new WebSocket(serverUrl); }
    catch { return fail('Некорректный адрес сервера.'); }
    const ws = socket;
    const send = data => ws.send(JSON.stringify(data));
    timeout = setTimeout(() => ws.close(), 25000);
    ws.onopen = () => {
      if (closed) return;
      send({ type: 'join', roomId, clientId, notebookId });
      // Application messages also keep the MV3 worker active in Chrome 116+.
      let pong = true;
      keepAlive = setInterval(() => {
        if (!pong || ws.readyState !== WebSocket.OPEN) return ws.close();
        pong = false;
        send({ type: 'ping' });
      }, 20000);
      ws.onmessage = event => {
        if (closed || ws.readyState !== WebSocket.OPEN) return;
        let data;
        try { data = JSON.parse(event.data); } catch { return ws.close(); }
        if (data?.type === 'pong') { pong = true; return; }
        if (data?.type === 'ready' && [1, 2].includes(data.participants)) {
          clearTimeout(timeout);
          paired = data.participants === 2;
          badge(id, paired ? 'ON' : '1/2', paired ? '#0e7669' : '#475569');
          post({ type: 'ready', participants: data.participants });
        } else if (paired && data?.type === 'ack') {
          post({ type: 'ack', cellId: data.cellId, seq: data.seq });
        } else if (paired && data?.type === 'edit' && data.roomId === roomId &&
                   data.clientId !== clientId && typeof data.content === 'string' &&
                   data.content.length <= 131072 && /^cell-[\w-]{1,128}$/.test(data.cellId) &&
                   Number.isSafeInteger(data.cellIndex) && data.cellIndex >= 0) {
          post({ type: 'edit', cellIndex: data.cellIndex, cellId: data.cellId, content: data.content });
        }
      };
    };
    ws.onclose = event => {
      clearTimeout(timeout);
      clearInterval(keepAlive);
      if (closed) return;
      paired = false;
      if (event.code === 4001) return fail('В комнате уже два участника. Попробуйте позже.');
      if ([1008, 1009].includes(event.code)) return fail('Сервер отклонил сообщение.');
      badge(id, '...', '#b45309');
      post({ type: 'connecting' });
      retry = setTimeout(connect, 1500);
    };
  }

  port.onDisconnect.addListener(finish);
  port.onMessage.addListener(message => {
    if (closed) return;
    if (!settings && message.type === 'start') {
      if (!validServer(message.serverUrl)) return fail('Используйте wss:// или локальный ws://.');
      settings = message;
      connect();
    } else if (message.type === 'edit' && paired && socket?.readyState === WebSocket.OPEN) {
      const { roomId, clientId } = settings;
      const { cellId, cellIndex, seq, content } = message;
      if (socket.bufferedAmount > 2 * 1024 * 1024) return fail('Канал перегружен. Подключитесь заново.');
      socket.send(JSON.stringify({ type: 'edit', clientId, roomId, cellId, cellIndex, seq, content }));
    }
  });
});
