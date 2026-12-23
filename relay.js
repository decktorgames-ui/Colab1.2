import { createServer } from 'node:http';
import { WebSocket, WebSocketServer } from 'ws';

const validId = value => typeof value === 'string' && /^[a-zA-Z0-9_-]{16,128}$/.test(value);
const validCell = value => typeof value === 'string' && /^cell-[a-zA-Z0-9_-]{1,128}$/.test(value);

export function createRelay() {
  const http = createServer((req, res) => {
    const ok = req.method === 'GET' && req.url === '/';
    res.writeHead(ok ? 200 : 404, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end(ok ? 'OK' : 'Not found');
  });
  const wss = new WebSocketServer({ server: http, maxPayload: 1024 * 1024, perMessageDeflate: false });
  const rooms = new Map();

  function send(socket, message) {
    if (socket.readyState !== WebSocket.OPEN) return;
    if (socket.bufferedAmount > 2 * 1024 * 1024) return socket.terminate();
    socket.send(JSON.stringify(message));
  }

  function presence(room) {
    for (const peer of room.values()) send(peer, { type: 'ready', participants: room.size });
  }

  wss.on('connection', socket => {
    let room, roomId, clientId, key;
    let lastSeq = 0;
    const timeout = setTimeout(() => socket.terminate(), 10000);
    socket.alive = true;
    socket.on('pong', () => { socket.alive = true; });
    socket.on('error', () => socket.terminate());
    socket.on('close', () => {
      clearTimeout(timeout);
      if (!room) return;
      room.delete(clientId);
      if (room.size) presence(room);
      else rooms.delete(key);
    });

    const reject = () => socket.close(1008, 'Invalid message');
    socket.on('message', (bytes, binary) => {
      if (socket.readyState !== WebSocket.OPEN) return;
      if (binary) return reject();
      let msg;
      try { msg = JSON.parse(bytes.toString()); } catch { return reject(); }
      if (!msg || typeof msg !== 'object') return reject();

      if (!room) {
        if (msg.type !== 'join' || !validId(msg.roomId) || !validId(msg.clientId) ||
            !validId(msg.notebookId)) return reject();
        key = msg.roomId + ':' + msg.notebookId;
        const members = rooms.get(key) ?? new Map();
        if (members.has(msg.clientId) || members.size >= 2) {
          return socket.close(4001, 'Room full or duplicate client');
        }
        clearTimeout(timeout);
        room = members;
        roomId = msg.roomId;
        clientId = msg.clientId;
        room.set(clientId, socket);
        rooms.set(key, room);
        return presence(room);
      }

      if (msg.type === 'ping') return send(socket, { type: 'pong' });
      const { cellId, cellIndex, content, seq } = msg;
      if (msg.type !== 'edit' || msg.roomId !== roomId || msg.clientId !== clientId ||
          !validCell(cellId) || !Number.isSafeInteger(cellIndex) || cellIndex < 0 ||
          !Number.isSafeInteger(seq) || seq <= lastSeq ||
          typeof content !== 'string' || content.length > 131072) return reject();

      // Each socket sees the same ordering of edits and its own acknowledgements.
      lastSeq = seq;
      for (const peer of room.values()) {
        if (peer !== socket) send(peer, { type: 'edit', clientId, roomId, cellId, cellIndex, content, seq });
      }
      send(socket, { type: 'ack', seq, cellId });
    });
  });

  const heartbeat = setInterval(() => {
    for (const socket of wss.clients) {
      if (!socket.alive) socket.terminate();
      else if (socket.readyState === WebSocket.OPEN) {
        socket.alive = false;
        socket.ping();
      }
    }
  }, 20000);
  http.on('close', () => {
    clearInterval(heartbeat);
    wss.close();
  });
  return http;
}
