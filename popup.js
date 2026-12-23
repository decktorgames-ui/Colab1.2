const $ = selector => document.querySelector(selector);
const server = $('#server'), room = $('#room'), primary = $('#primary');
const newCode = () => crypto.randomUUID().replaceAll('-', '');
const titles = {
  off: 'Синхронизация выключена', paused: 'Сеанс на паузе',
  connecting: 'Подключение…', waiting: 'Ждём второго участника',
  paired: 'В комнате двое'
};
const hints = {
  off: 'Откройте один блокнот и укажите одинаковые настройки у обоих участников.',
  paused: 'Обмен правками остановлен.',
  connecting: 'При обрыве связи повторяем попытку автоматически.',
  waiting: 'Сверьте адрес сервера, код комнаты и ссылку на блокнот.',
  ready: 'Синхронизация кода включена.',
  focus: 'Щёлкните внутри кодовой ячейки.',
  queued: 'Есть правки для ещё не открытых ячеек. Откройте нужную ячейку.',
  unavailable: 'Monaco недоступен. Откройте кодовую ячейку или обновите Colab.',
  failed: 'Ошибка редактора. Сверьте текст и перезагрузите страницу.'
};
let tabId, state, poll;
const request = (type, data = {}) => chrome.tabs.sendMessage(tabId, { type, ...data }, { frameId: 0 });

function render(next) {
  if (state?.error && !next.error) $('#error').textContent = '';
  if (next.config && (!state?.config || next.enabled)) {
    server.value = next.config.serverUrl;
    room.value = next.config.roomId;
  }
  state = next;
  $('section').dataset.state = state.status;
  $('#status').textContent = titles[state.status];
  $('#hint').textContent = hints[state.editor || state.status] || 'Проверяем редактор…';
  $('fieldset').disabled = state.enabled;
  $('#copy').disabled = false;
  primary.disabled = false;
  primary.textContent = state.enabled ? 'Поставить на паузу' : 'Включить в этой вкладке';
  $('#leave').hidden = !state.config;
  if (state.error) $('#error').textContent = state.error;
}

function unavailable() {
  clearInterval(poll);
  $('#status').textContent = 'Откройте Google Colab';
  $('#hint').textContent = 'Если блокнот уже открыт, обновите вкладку после установки расширения.';
  $('fieldset').disabled = primary.disabled = $('#copy').disabled = true;
  $('#leave').hidden = true;
}

$('#generate').onclick = () => { room.value = newCode(); };
$('#copy').onclick = async () => {
  try {
    await navigator.clipboard.writeText(room.value.trim());
    $('#copy').textContent = 'Код скопирован';
    setTimeout(() => { $('#copy').textContent = 'Скопировать код'; }, 1800);
  } catch { $('#error').textContent = 'Выделите код и скопируйте его вручную.'; }
};

$('form').onsubmit = async event => {
  event.preventDefault();
  $('#error').textContent = '';
  if (state.enabled) return request('pause').then(render, unavailable);
  const roomId = room.value.trim();
  let url;
  try { url = new URL(server.value.trim()); }
  catch {
    $('#error').textContent = 'Проверьте адрес сервера.';
    return;
  }
  const local = ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname);
  if (url.username || url.password || url.hash ||
      !(url.protocol === 'wss:' || (local && url.protocol === 'ws:'))) {
    $('#error').textContent = 'Введите адрес wss:// или ws://127.0.0.1:8080 для локального теста.';
    return;
  }
  if (!/^[a-zA-Z0-9_-]{16,128}$/.test(roomId)) {
    $('#error').textContent = 'Нужно 16–128 символов. Допустимы латиница, цифры, дефис и подчёркивание.';
    return;
  }
  const settings = { serverUrl: url.href, roomId };
  await chrome.storage.local.set(settings);
  request('start', settings).then(render, unavailable);
};

$('#leave').onclick = () => request('leave').then(render, unavailable);

async function init() {
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  tabId = tab.id;
  const saved = await chrome.storage.local.get(['serverUrl', 'roomId']);
  server.value = saved.serverUrl || 'ws://127.0.0.1:8080';
  room.value = saved.roomId || newCode();
  render(await request('status'));
  poll = setInterval(() => request('status').then(render, unavailable), 750);
}
init().catch(unavailable);
