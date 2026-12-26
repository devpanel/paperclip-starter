'use strict';
// Answers on the app's address all the time: passes visitors on to Paperclip, or says in plain words
// what is going on while Paperclip is not up.
const fs = require('fs');
const http = require('http');
const net = require('net');
const memory = require('./memory-state.js');
const enter = require('./enter.js');
const neighbour = require('./neighbour.js');
const { NEWS } = require('./ai-key.js');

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

// For a program that waits to hand over the owner link. owner-link.sh writes "stored <for which token>" or "failed" to
// the file: after a restart with another token, what was stored before is not the invitation now waited for.
// bootstrapInviteActive is Paperclip's word on whether any owner invitation is open. False: ours expired. True alone
// is not enough, because Paperclip's own setup can make one too, and nobody was given that link.
const stored = `stored ${process.env.PAPERCLIP_OWNER_TOKEN_SHA256 || 'own link'}`;
function ownerInvite(health) {
  if (health.bootstrapStatus === 'ready') return 'owned';
  let state = '';
  try { state = fs.readFileSync('.owner-invite', 'utf8').trim(); } catch { /* nothing written yet */ }
  if (state === stored && health.bootstrapInviteActive !== false) return 'stored';
  return state === 'failed' ? 'failed' : 'pending';
}

// A Paperclip that hangs must not hang whoever asks. 20 s is chosen, not measured: long, because Paperclip's own pages
// ask this too and a busy small app may answer late. HEALTH_LIMIT only exists so tests can use a small number.
const healthLimit = /^[1-9]\d{0,5}$/.test(process.env.HEALTH_LIMIT) ? Number(process.env.HEALTH_LIMIT) : 20000;

// The request as sent on when its answer is changed here: that has to come whole and not compressed, never as
// "304, you have it already".
function whole(headers) {
  const sent = { ...headers, 'accept-encoding': 'identity' };
  delete sent['if-none-match'];
  delete sent['if-modified-since'];
  delete sent.range;
  return sent;
}

// Paperclip's headers with another body: rawHeaders is name, value, name, value, so the pairs that described the old
// body are dropped.
function rewritten(rawHeaders, body) {
  const old = /^(content-length|content-encoding|transfer-encoding|etag|last-modified)$/i;
  return [...rawHeaders.filter((_, i) => !old.test(rawHeaders[i - (i % 2)])), 'Content-Length', String(body.length)];
}

// Paperclip's health answer with ownerInvite and the state of the memory added. Anything but a 200 with a JSON object goes on as it came.
function health(req, res) {
  // A limit reached halfway fails both the request and the answer: the notice is sent once.
  const fail = () => { if (!res.headersSent) sendNotice(res); };
  const up = http.get({ ...target, path: req.url, headers: whole(req.headers), signal: AbortSignal.timeout(healthLimit) }, (answer) => {
    const parts = [];
    answer.on('data', (part) => parts.push(part));
    answer.on('error', fail);
    answer.on('end', () => {
      let body = Buffer.concat(parts);
      let head = answer.rawHeaders;
      let json;
      try { json = JSON.parse(body); } catch { /* not JSON */ }
      if (answer.statusCode === 200 && json && typeof json === 'object' && !Array.isArray(json)) {
        body = Buffer.from(JSON.stringify({ ...json, ownerInvite: ownerInvite(json), ...memory.answer('.memory.json') }));
        head = rewritten(head, body);
      }
      res.writeHead(answer.statusCode, answer.statusMessage, head);
      res.end(body);
    });
  });
  up.on('error', fail);
  res.on('close', () => up.destroy());
}

// 503 tells monitors that the app is not up yet. "again": the page asks its address again by itself.
function sendNotice(res, [title, text] = notice(), status = 503, again = true) {
  res.writeHead(status, { 'Content-Type': 'text/html; charset=utf-8', ...(again && { 'Retry-After': '5' }), 'Cache-Control': 'no-store' });
  res.end(`<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width">
${again ? '<meta http-equiv="refresh" content="10">' : ''}<title>${title}</title>
<style>body{font:18px/1.5 system-ui,sans-serif;max-width:34rem;margin:18vh auto;padding:0 1.5rem;color:#1c2430;background:#fff}h1{font-size:1.6rem}
@media(prefers-color-scheme:dark){body{color:#e8ecf2;background:#14181f}}</style>
<h1>${title}</h1><p>${text}</p></html>`);
}

// scripts/ai-key.js has something to do when somebody has made or changed an organization or an agent.
const STAFF = /^(POST \/api\/companies(\/[^/]+\/(agents|agent-hires))?|PATCH \/api\/agents\/[^/]+)\/?(\?|$)/i;
const changesStaff = (req) => STAFF.test(`${req.method} ${req.url}`);

// Everything goes on as it came, but a page somebody opens in an app entered from StackRun: it gets the way back.
function pass(req, res) {
  const opened = entered.opensPage(req);
  const up = http.request({ ...target, method: req.method, path: req.url, headers: opened ? whole(req.headers) : req.headers }, (answer) => {
    const { headers } = answer;
    if (process.env.DP_AI_VIRTUAL_KEY && answer.statusCode < 300 && changesStaff(req)) fs.writeFile(NEWS, '', () => {});
    if (opened && answer.statusCode === 200 && /^text\/html/i.test(headers['content-type']) && !headers['content-disposition']
      && /^(identity)?$/i.test(headers['content-encoding'] || '')) {
      const parts = [];
      answer.on('data', (part) => parts.push(part));
      answer.on('error', () => res.destroy());
      answer.on('end', () => {
        const body = entered.putScript(Buffer.concat(parts));
        res.writeHead(answer.statusCode, answer.statusMessage, rewritten(answer.rawHeaders, body));
        res.end(body);
      });
      return;
    }
    res.writeHead(answer.statusCode, answer.statusMessage, answer.rawHeaders);
    answer.pipe(res);
    answer.on('error', () => res.destroy());
  });
  up.on('error', () => (res.headersSent ? res.destroy() : sendNotice(res)));
  res.on('close', () => up.destroy());
  req.pipe(up);
}

// StackRun's way in, for an app made with an owner token.
const entered = enter.front({ target, limit: healthLimit, notice: sendNotice });

const beside = neighbour.front();

const server = http.createServer((req, res) => {
  // First: a path that leaves the neighbour's two parts reaches nothing else either.
  if (beside.request(req, res)) return undefined;
  if (entered(req, res)) return undefined;
  // Paperclip takes this path in any case and with a slash at its end.
  if (req.method === 'GET' && /^\/api\/health\/?(\?|$)/i.test(req.url)) return health(req, res);
  const opensHome = req.method === 'GET' && /^\/(\?|$)/.test(req.url) && /text\/html/.test(req.headers.accept);
  if (!opensHome) return pass(req, res);
  return whenOwnerMissing(() => sendNotice(res, ownerNotice, 200), () => pass(req, res));
});

// WebSockets: send the request on as it came and join the two connections.
server.on('upgrade', (req, socket, head) => {
  if (beside.upgrade(req, socket)) return;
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
