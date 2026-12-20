'use strict';
// Answers on the app's address all the time: passes visitors on to Paperclip, or says in plain words
// what is going on while Paperclip is not up.
const fs = require('fs');
const http = require('http');
const net = require('net');

const PORT = Number(process.env.PORT) || 3000;
const target = { host: '127.0.0.1', port: PORT + 1 };

function notice() {
  if (!process.env.PGHOST) {
    return ['Paperclip needs a database', 'In DevPanel, open this app\'s configuration, turn on "Use multiple databases" and press "Apply Configuration". This page then moves on by itself.'];
  }
  if (Number(fs.existsSync('/tmp/paperclip-stops') && fs.readFileSync('/tmp/paperclip-stops', 'utf8')) >= 3) {
    return ['Paperclip cannot start', 'It is tried again every few seconds. Your data is safe. To see the reason, open the app\'s code editor in DevPanel and read the end of .logs/paperclip.log.'];
  }
  if (!fs.existsSync('.installed')) {
    return ['Paperclip is being installed', 'This happens once and usually takes 5 to 15 minutes. You can leave this page open: it opens Paperclip when it is ready.'];
  }
  return ['Paperclip is starting', 'This usually takes one to two minutes. Your data is safe. This page opens Paperclip when it is ready.'];
}

function sendNotice(res) {
  const [title, text] = notice();
  // 503 tells monitors that the app is not up yet.
  res.writeHead(503, { 'Content-Type': 'text/html; charset=utf-8', 'Retry-After': '5', 'Cache-Control': 'no-store' });
  res.end(`<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width">
<meta http-equiv="refresh" content="5"><title>${title}</title>
<style>body{font:18px/1.5 system-ui,sans-serif;max-width:34rem;margin:18vh auto;padding:0 1.5rem;color:#1c2430;background:#fff}h1{font-size:1.6rem}
@media(prefers-color-scheme:dark){body{color:#e8ecf2;background:#14181f}}</style>
<h1>${title}</h1><p>${text}</p></html>`);
}

const server = http.createServer((req, res) => {
  const up = http.request({ ...target, method: req.method, path: req.url, headers: req.headers }, (answer) => {
    res.writeHead(answer.statusCode, answer.statusMessage, answer.rawHeaders);
    answer.pipe(res);
    answer.on('error', () => res.destroy());
  });
  up.on('error', () => (res.headersSent ? res.destroy() : sendNotice(res)));
  res.on('close', () => up.destroy());
  req.pipe(up);
});

// WebSockets: send the request on as it came and join the two connections.
server.on('upgrade', (req, socket, head) => {
  const up = net.connect(target, () => {
    let lines = `${req.method} ${req.url} HTTP/1.1\r\n`;
    for (let i = 0; i < req.rawHeaders.length; i += 2) lines += `${req.rawHeaders[i]}: ${req.rawHeaders[i + 1]}\r\n`;
    up.write(`${lines}\r\n`);
    up.write(head);
    up.pipe(socket).pipe(up);
  });
  up.on('error', () => socket.destroy());
  socket.on('error', () => up.destroy());
  socket.on('close', () => up.destroy());
});

server.requestTimeout = 0; // long uploads and streamed answers are Paperclip's to limit
server.listen(PORT, '0.0.0.0');
