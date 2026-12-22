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
    return ['Paperclip needs a database', 'It was created without one, and that cannot be changed later. In DevPanel, delete this application and create it again with "Use multiple databases" turned on.'];
  }
  if (Number(fs.existsSync('/tmp/paperclip-stops') && fs.readFileSync('/tmp/paperclip-stops', 'utf8')) >= 3) {
    return ['Paperclip cannot start', 'It is tried again after a wait that grows from 10 seconds to 5 minutes; restart the app in DevPanel to try at once. Your data is safe. To see the reason, open the app\'s code editor in DevPanel and read the end of .logs/paperclip.log.'];
  }
  if (!fs.existsSync('.installed')) {
    return ['Paperclip is being installed', 'This happens once and usually takes 3 to 10 minutes. You can leave this page open: it opens Paperclip when it is ready.'];
  }
  return ['Paperclip is starting', 'This usually takes one to two minutes. Your data is safe. This page opens Paperclip when it is ready.'];
}

// Paperclip's own page for this shows a command to run on the server, which its first user cannot do.
const editor = `https://cs-${String(process.env.DP_HOSTNAME).replace(/[^\w.:-]/g, '')}`;
const ownerNotice = process.env.PAPERCLIP_OWNER_TOKEN_SHA256 ? ['This Paperclip is waiting for its owner', 'The owner is the person who started it, and runs everything in it. If that is you, open it once from the page where you started it: the button there signs you in as the owner, this address alone does not. If somebody else started it, ask them to open it first. After that they can invite you.'] : ['One last step: make this Paperclip yours', `Paperclip is ready and has no owner yet.</p><ol>
<li>In DevPanel, open this app's overview page. Under Code Editor, copy the password.</li>
<li><a href="${editor}" target="_blank" rel="noreferrer">Open the code editor</a> and sign in with that password.</li>
<li>Open the file <b>owner-link.txt</b> there, and open the link in it in your browser. It works once, so do not share it.</li>
</ol><p>After you register, this page opens Paperclip.`];

let owned = false;
function whenOwnerMissing(yes, no) {
  if (owned) return no();
  http.get({ ...target, path: '/api/health', timeout: 3000 }, (answer) => {
    let body = '';
    answer.on('data', (part) => { body += part; });
    answer.on('end', () => {
      const missing = body.includes('"bootstrapStatus":"bootstrap_pending"');
      owned = answer.statusCode === 200 && !missing;
      return missing ? yes() : no();
    });
  }).on('timeout', function stop() { this.destroy(); }).on('error', no);
}

// 503 tells monitors that the app is not up yet.
function sendNotice(res, [title, text] = notice(), status = 503) {
  res.writeHead(status, { 'Content-Type': 'text/html; charset=utf-8', 'Retry-After': '5', 'Cache-Control': 'no-store' });
  res.end(`<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width">
<meta http-equiv="refresh" content="10"><title>${title}</title>
<style>body{font:18px/1.5 system-ui,sans-serif;max-width:34rem;margin:18vh auto;padding:0 1.5rem;color:#1c2430;background:#fff}h1{font-size:1.6rem}
@media(prefers-color-scheme:dark){body{color:#e8ecf2;background:#14181f}}</style>
<h1>${title}</h1><p>${text}</p></html>`);
}

function pass(req, res) {
  const up = http.request({ ...target, method: req.method, path: req.url, headers: req.headers }, (answer) => {
    res.writeHead(answer.statusCode, answer.statusMessage, answer.rawHeaders);
    answer.pipe(res);
    answer.on('error', () => res.destroy());
  });
  up.on('error', () => (res.headersSent ? res.destroy() : sendNotice(res)));
  res.on('close', () => up.destroy());
  req.pipe(up);
}

const server = http.createServer((req, res) => {
  const opensHome = req.method === 'GET' && /^\/(\?|$)/.test(req.url) && /text\/html/.test(req.headers.accept);
  if (!opensHome) return pass(req, res);
  return whenOwnerMissing(() => sendNotice(res, ownerNotice, 200), () => pass(req, res));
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

// Longer than the 60 s for which Kong, in front of this, keeps an idle connection: closing first gives visitors a 502.
server.keepAliveTimeout = 65000;
server.headersTimeout = 66000;
server.requestTimeout = 0; // long uploads and streamed answers are Paperclip's to limit
server.listen(PORT, '0.0.0.0');
