'use strict';

const http = require('node:http');
const fs = require('node:fs');
const { WebSocketServer } = require('ws');
const { openGame } = require('./engine.cjs');
const scenario = require('./scenario.json');
const page = fs.readFileSync(require('node:path').join(__dirname, 'index.html'));

function send(res, status, type, data) {
  res.writeHead(status, { 'Content-Type': type, 'Cache-Control': 'no-store' });
  res.end(data);
}

function createGameServer(game, version) {
  const server = http.createServer((req, res) => {
    if (req.method !== 'GET') return send(res, 405, 'text/plain', 'Method not allowed');
    if (req.url === '/') return send(res, 200, 'text/html; charset=utf-8', page);
    if (req.url === '/healthz') return send(res, 200, 'application/json', '{"ok":true}');
    if (req.url === '/version') return send(res, 200, 'application/json', JSON.stringify({ version }));
    send(res, 404, 'text/plain', 'Not found');
  });

  const sockets = new WebSocketServer({ noServer: true, maxPayload: 1024 });
  server.on('upgrade', (req, socket, head) => {
    if (req.url !== '/play' || sockets.clients.size >= 128) {
      socket.end('HTTP/1.1 503 Service Unavailable\r\nConnection: close\r\n\r\n');
      return;
    }
    sockets.handleUpgrade(req, socket, head, peer => sockets.emit('connection', peer));
  });
  sockets.on('connection', peer => {
    peer.on('error', () => peer.close());
    peer.on('message', (raw, binary) => {
      try {
        if (binary) throw new TypeError('Text required');
        const message = JSON.parse(raw.toString('utf8'));
        if (message.type === 'probe' && /^[a-f0-9]{32}$/.test(message.challenge)) {
          peer.send(JSON.stringify({ type: 'pong', challenge: message.challenge, version,
            game: scenario.title, score: game.state().score }));
        } else if (message.type === 'observe' && typeof message.challenge === 'string' &&
                   /^[a-f0-9]{32}$/.test(message.challenge)) {
          peer.send(JSON.stringify({ type: 'snapshot', challenge: message.challenge, version,
            rows: game.snapshot(message.play_ids) }));
        } else if (message.type === 'state') {
          peer.send(JSON.stringify({ type: 'state', name: scenario.title, ...game.state() }));
        } else if (message.type === 'play') {
          peer.send(JSON.stringify({ type: 'played', ...game.play(message.lane, message.play_id) }));
        } else {
          throw new RangeError('Invalid game action');
        }
      } catch {
        peer.send('{"type":"error","message":"Invalid game action"}');
      }
    });
  });
  return server;
}

if (require.main === module) {
  process.umask(0o027);
  const game = openGame(process.env.K12_SAMPLE_DB || '/data/db.sqlite', scenario);
  const server = createGameServer(game, process.env.K12_COMMIT || 'local');
  server.listen(Number(process.env.PORT || 8080), process.env.K12_SAMPLE_HOST || '0.0.0.0');
}

module.exports = { createGameServer };
