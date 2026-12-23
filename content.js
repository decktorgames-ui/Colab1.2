(() => {
  const clientId = crypto.randomUUID();
  const pending = new Map();
  const path = () => location.pathname.replace(/^\/u\/\d+\//, '/');
  let config, notebook, port, reconnect, monitor;
  let status = 'off', editor = '', error = '', seq = 0;
  let enabled = false;

  function dispatch(type, data = {}) {
    document.dispatchEvent(new CustomEvent('colab-sync:command', {
      detail: JSON.stringify({ type, ...data })
    }));
  }

  function setStatus(next) {
    if (next !== 'paired') {
      pending.clear();
      editor = '';
      dispatch('stop');
    }
    status = next;
    if (next === 'paired') dispatch('start');
  }

  function stop(reason = '', forget = false) {
    enabled = false;
    clearTimeout(reconnect);
    port?.disconnect();
    port = null;
    if (forget) {
      config = null;
      clearInterval(monitor);
    }
    error = reason;
    setStatus(config ? 'paused' : 'off');
  }

  function sameNotebook() {
    if (config && notebook !== path()) stop('', true);
    return Boolean(config);
  }

  function attach() {
    if (!enabled || !sameNotebook()) return;
    setStatus('connecting');
    const channel = chrome.runtime.connect({ name: 'colab-sync' });
    port = channel;
    channel.onDisconnect.addListener(() => {
      if (port !== channel || !enabled) return;
      port = null;
      setStatus('connecting');
      reconnect = setTimeout(attach, 1500);
    });
    channel.onMessage.addListener(msg => {
      if (port !== channel || !enabled || !sameNotebook()) return;
      if (msg.type === 'connecting') setStatus('connecting');
      if (msg.type === 'ready') setStatus(msg.participants === 2 ? 'paired' : 'waiting');
      if (msg.type === 'error') stop(msg.reason);
      // A remote edit arriving before our latest ACK was ordered before our edit.
      if (msg.type === 'ack' && pending.get(msg.cellId) === msg.seq) pending.delete(msg.cellId);
      if (msg.type === 'edit' && status === 'paired' && !pending.has(msg.cellId)) {
        dispatch('edit', msg);
      }
    });
    crypto.subtle.digest('SHA-256', new TextEncoder().encode(notebook)).then(hash => {
      if (port !== channel || !sameNotebook()) return;
      const notebookId = Array.from(new Uint8Array(hash), n => n.toString(16).padStart(2, '0')).join('');
      channel.postMessage({ type: 'start', clientId, notebookId, ...config });
    });
  }

  function resume() {
    enabled = true;
    error = '';
    attach();
  }

  chrome.runtime.onMessage.addListener((msg, sender, respond) => {
    if (sender.id !== chrome.runtime.id || sender.tab) return;
    sameNotebook();
    if (msg.type === 'start' && sender.url === chrome.runtime.getURL('popup.html')) {
      stop('', true);
      notebook = path();
      config = { serverUrl: msg.serverUrl, roomId: msg.roomId };
      monitor = setInterval(sameNotebook, 500);
      resume();
    } else if (msg.type === 'toggle' && config) {
      if (enabled) stop();
      else resume();
    } else if (msg.type === 'pause') stop();
    else if (msg.type === 'leave') stop('', true);
    respond({ enabled, status, editor, error, config });
  });

  document.addEventListener('colab-sync:event', event => {
    if (status !== 'paired' || !port || !sameNotebook()) return;
    let message;
    try { message = JSON.parse(event.detail); } catch { return; }
    if (message?.type === 'editor') {
      editor = message.state;
      return;
    }
    if (message?.type !== 'edit') return;
    const { cellId, cellIndex, content } = message;
    if (typeof content !== 'string' || !Number.isSafeInteger(cellIndex) || cellIndex < 0 ||
        typeof cellId !== 'string' || !/^cell-[\w-]{1,128}$/.test(cellId)) return;
    if (content.length > 131072) return stop('Ячейка превышает лимит 131 072 символов.');
    pending.set(cellId, ++seq);
    port.postMessage({ type: 'edit', cellId, cellIndex, content, seq });
  });
  window.addEventListener('pagehide', () => stop('', true));
})();
