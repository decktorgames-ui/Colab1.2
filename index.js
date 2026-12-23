import { createRelay } from './relay.js';

const server = createRelay();
const port = Number(process.env.PORT || 8080);
const host = process.env.HOST || (process.env.PORT ? '0.0.0.0' : '127.0.0.1');
server.listen(port, host, () => {
  process.stdout.write('Colab Live Sync listening on ' + host + ':' + server.address().port + '\n');
});
