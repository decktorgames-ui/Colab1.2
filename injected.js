(() => {
  const cells = '#notebook-main .cell.notebook-cell[id^="cell-"]';
  const code = cells + '.code';
  const editorSelector = '.inputarea .monaco-editor[data-uri]';
  const subscriptions = new Map();
  const queued = new Map();
  let timer, currentState, isRemoteUpdate = false;

  function emit(message) {
    document.dispatchEvent(new CustomEvent('colab-sync:event', { detail: JSON.stringify(message) }));
  }

  function report(state) {
    if (state === currentState) return;
    currentState = state;
    emit({ type: 'editor', state });
  }

  function localChange(model) {
    if (!timer || isRemoteUpdate || !document.hasFocus()) return;
    const node = document.activeElement?.closest(editorSelector);
    const cell = node?.closest(code);
    if (!cell || node.dataset.uri !== model.uri.toString()) return;
    const cellIndex = Array.from(document.querySelectorAll(cells)).indexOf(cell);
    if (cellIndex < 0) return;
    queued.delete(cell.id);
    emit({ type: 'edit', cellIndex, cellId: cell.id, content: model.getValue() });
  }

  // Change only the differing span so Monaco can move cursors and selections naturally.
  function replace(model, text) {
    const old = model.getValue();
    if (old === text) return;
    let start = 0, end = old.length, to = text.length;
    while (start < end && old[start] === text[start]) start++;
    while (end > start && to > start && old[end - 1] === text[to - 1]) { end--; to--; }
    const fromPos = model.getPositionAt(start);
    const toPos = model.getPositionAt(end);
    const range = {
      startLineNumber: fromPos.lineNumber, startColumn: fromPos.column,
      endLineNumber: toPos.lineNumber, endColumn: toPos.column
    };
    const edits = [{ range, text: text.slice(start, to), forceMoveMarkers: false }];
    isRemoteUpdate = true;
    try {
      model.pushStackElement?.();
      // Preserve the undo stack when the full Monaco text model API is available.
      if (model.pushEditOperations) model.pushEditOperations(null, edits, () => null);
      else model.applyEdits(edits);
      model.pushStackElement?.();
    } finally {
      isRemoteUpdate = false;
    }
  }

  function flush() {
    for (const [id, message] of queued) {
      const cell = document.getElementById(id);
      // Never fall back to a different cell at the same index after a reorder.
      if (!cell?.matches(code)) continue;
      const uri = cell.querySelector(editorSelector)?.dataset.uri;
      if (!uri) continue;
      const model = subscriptions.get(uri)?.model;
      if (!model || model.isDisposed()) continue;
      replace(model, message.content);
      queued.delete(id);
    }
  }

  function scan() {
    if (!timer) return;
    try {
      const api = window.monaco?.editor;
      if (!api?.getModels) return report('unavailable');
      const live = new Set(api.getModels());
      for (const [uri, entry] of subscriptions) {
        if (!live.has(entry.model)) {
          entry.listener.dispose();
          subscriptions.delete(uri);
        }
      }
      for (const model of live) {
        const uri = model.uri.toString();
        if (!subscriptions.has(uri)) {
          const listener = model.onDidChangeContent(() => localChange(model));
          subscriptions.set(uri, { model, listener });
        }
      }
      flush();
      const mounted = Array.from(document.querySelectorAll(code + ' ' + editorSelector))
        .some(node => subscriptions.has(node.dataset.uri));
      report(queued.size ? 'queued' : mounted ? 'ready' : 'focus');
    } catch { report('failed'); }
  }

  function beforeInput(event) {
    const uri = event.target?.closest?.(editorSelector)?.dataset.uri;
    if (uri && !subscriptions.has(uri)) scan();
  }

  function stop() {
    clearInterval(timer);
    timer = null;
    currentState = null;
    document.removeEventListener('focusin', scan, true);
    document.removeEventListener('beforeinput', beforeInput, true);
    for (const { listener } of subscriptions.values()) listener.dispose();
    subscriptions.clear();
    queued.clear();
  }

  document.addEventListener('colab-sync:command', event => {
    let message;
    try { message = JSON.parse(event.detail); } catch { return; }
    if (message?.type === 'stop') stop();
    if (message?.type === 'start' && !timer) {
      timer = setInterval(scan, 500);
      document.addEventListener('focusin', scan, true);
      document.addEventListener('beforeinput', beforeInput, true);
      scan();
    }
    if (message?.type === 'edit' && timer && typeof message.content === 'string' &&
        typeof message.cellId === 'string' && message.content.length <= 131072) {
      if (queued.size >= 32 && !queued.has(message.cellId)) queued.delete(queued.keys().next().value);
      queued.set(message.cellId, message);
      scan();
    }
  });
})();
