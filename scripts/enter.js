'use strict';
// The way in from StackRun, without a password: GET /_stackrun/enter?t=<ticket>, and the script that leads back there:
// GET /_stackrun/state and /_stackrun/back.js. Only for an app made with an owner token. StackRun has the token, the app
// only its SHA-256, so the app's own settings are not enough to make a ticket: the token itself has to be inside.
// No line the starter logs holds anything of a ticket, an email or a password. Paperclip's own log is not ours: it names
// the email of a request it refuses.
const crypto = require('crypto');
const fs = require('fs');
const http = require('http');
const path = require('path');

// A ticket is good for 60 s, and StackRun's clock and ours may differ by 60 s.
const LIFE = 60000;
const CLOCKS = 60000;

// What the last good ticket said, for the way back. An app nobody entered with a ticket has no such file, and none.
const KEPT = '.paperclip/entered.json';
// The random values of the tickets used, so that a restart of the front does not forget them.
const USED = '.paperclip/used.json';
const SCRIPT = fs.readFileSync(path.join(__dirname, 'back.js'));
const LINE = Buffer.from('<script src="/_stackrun/back.js" defer></script>\n');

const sha = (value) => crypto.createHash('sha256').update(value).digest('hex');

// ---- the ticket. StackRun makes it with a copy of keyFrom and seal.
// "v1." and base64url of: 12 bytes iv, the AES-256-GCM ciphertext, 16 bytes tag. Inside, as JSON:
// t owner token, e email, z end of the hour (ms), p the trial's page, i made at (ms), n 16 random bytes (base64url).
const keyFrom = (tokenSha256) => Buffer.from(crypto.hkdfSync('sha256', Buffer.from(tokenSha256, 'hex'), Buffer.alloc(0), 'stackrun enter v1', 32));

function seal(tokenSha256, data, iv = crypto.randomBytes(12)) {
  const box = crypto.createCipheriv('aes-256-gcm', keyFrom(tokenSha256), iv);
  const sealed = Buffer.concat([box.update(JSON.stringify(data), 'utf8'), box.final()]);
  return `v1.${Buffer.concat([iv, sealed, box.getAuthTag()]).toString('base64url')}`;
}

// What is inside, or null when it was not sealed for this app or was changed on the way.
function open(tokenSha256, ticket) {
  const bytes = Buffer.from(ticket.slice(3), 'base64url');
  try {
    const box = crypto.createDecipheriv('aes-256-gcm', keyFrom(tokenSha256), bytes.subarray(0, 12), { authTagLength: 16 });
    box.setAuthTag(bytes.subarray(-16));
    return JSON.parse(Buffer.concat([box.update(bytes.subarray(12, -16)), box.final()]));
  } catch {
    return null;
  }
}

// Never stored: made again from the token each time.
const password = (token) => crypto.createHmac('sha256', token).update('paperclip password v1').digest('base64url');

// ---- opening it

const isPage = (value) => {
  try {
    const url = new URL(value);
    return url.protocol === 'https:' || (url.protocol === 'http:' && url.hostname === 'localhost');
  } catch {
    return false;
  }
};
const complete = (d) => typeof d.e === 'string' && d.e.includes('@') && Number.isFinite(d.z) && Number.isFinite(d.i)
  && typeof d.n === 'string' && d.n !== '' && typeof d.p === 'string' && isPage(d.p);

const REFUSED = ['Open your Paperclip from StackRun', 'This link works once, for about a minute. Go back to the page where you started your Paperclip and open it from there.'];
const OPENING = ['Opening your Paperclip', 'It is almost ready. This page opens it by itself.'];
const escaped = (value) => value.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

// ---- what is kept over a restart

// Written whole beside the file and renamed over it, so that no half a file is ever read.
function save(file, value) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(`${file}.new`, JSON.stringify(value), { mode: 0o600 });
  fs.renameSync(`${file}.new`, file);
}

// { not, used }: tickets made up to "not" are refused, and used holds [random value, until when it matters]. No file
// means that none was used; null, that there is one and it cannot be read.
function readUsed() {
  try {
    const { not, used } = JSON.parse(fs.readFileSync(USED, 'utf8'));
    return Number.isFinite(not) ? { not, used: new Map(used) } : null;
  } catch (error) {
    return error.code === 'ENOENT' ? { not: 0, used: new Map() } : null;
  }
}

// ---- the way back

function kept() {
  try {
    const { end, page } = JSON.parse(fs.readFileSync(KEPT, 'utf8'));
    return Number.isFinite(end) && isPage(page) ? { end, page } : null;
  } catch {
    return null;
  }
}

// For anyone to ask, StackRun too: that it answers in JSON says this app can be entered. Seconds, so that the
// visitor's clock plays no part.
function answerBack(req, res, name) {
  if (req.method !== 'GET' && req.method !== 'HEAD') {
    res.writeHead(405, { Allow: 'GET, HEAD' });
    return res.end();
  }
  const state = kept();
  const body = name === 'back.js' ? SCRIPT : JSON.stringify({ left: state && Math.ceil((state.end - Date.now()) / 1000), page: state && state.page });
  res.writeHead(200, {
    'Content-Type': name === 'back.js' ? 'text/javascript; charset=utf-8' : 'application/json',
    'Content-Length': Buffer.byteLength(body), 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff',
  });
  return res.end(body);
}

// A page a person opens in a tab: not what Paperclip's own program or a frame asks for, and not an uploaded file.
const opensPage = (req) => req.method === 'GET' && /text\/html/.test(req.headers.accept) && !/^\/+api([/?]|$)/i.test(req.url)
  && !/^(i?frame|embed|object)$/.test(req.headers['sec-fetch-dest']) && kept() !== null;

// The page with that script before its last </body>, every other byte as it was.
function putScript(body) {
  const at = body.toString('latin1').toLowerCase().lastIndexOf('</body>');
  return at < 0 ? body : Buffer.concat([body.subarray(0, at), LINE, body.subarray(at)]);
}

// target: where Paperclip listens. limit: how long one call to it may take, in ms. notice: front.js's own page.
function front({ target, limit, notice }) {
  const hash = process.env.PAPERCLIP_OWNER_TOKEN_SHA256 || '';
  if (!/^[0-9a-f]{64}$/.test(hash)) return Object.assign(() => false, { opensPage: () => false, putScript });
  const address = process.env.PAPERCLIP_PUBLIC_URL || `https://${process.env.DP_HOSTNAME}`;
  const started = Date.now();
  // The random value of each ticket used, until that ticket is too old to be taken anyway.
  const saved = readUsed();
  const used = saved ? saved.used : new Map();
  // When the list cannot be read, any ticket that was made before now could be a used one. A used one is from CLOCKS
  // after this start at the latest, so up to then none is taken: two minutes at most for whoever's clock is behind.
  const unknown = saved ? saved.not : started + CLOCKS;
  let queue = Promise.resolve();

  const log = (line) => console.log(`[starter] enter: ${line}`);
  if (!saved) log('which tickets were used cannot be read');
  // False when the list could not be written.
  function keepUsed() {
    const now = Date.now();
    for (const [n, until] of used) if (now > until) used.delete(n);
    try {
      save(USED, { not: unknown, used: [...used] });
      return true;
    } catch (error) {
      log(`could not keep which tickets were used: ${error.code || error.name}`);
      return false;
    }
  }
  // data: only what a ticket sealed for this app and with its owner token says. The way back is its page, else the one
  // the last good ticket gave.
  const refuse = (res, why, data) => {
    log(`refused: ${why}`);
    const page = typeof data?.p === 'string' && isPage(data.p) ? data.p : kept()?.page;
    const [title, text] = REFUSED;
    notice(res, [title, page ? `${text}</p><p><a style="color:inherit" href="${escaped(page)}">Back to StackRun</a>` : text], 403, false);
  };
  const send = (res, location, cookies) => {
    res.writeHead(303, { Location: location, 'Cache-Control': 'no-store', ...(cookies && { 'Set-Cookie': cookies }) });
    res.end();
  };

  // One call to Paperclip, as the visitor's browser would make it. Rejects when no whole answer comes.
  function ask(visitor, path, body, cookies) {
    return new Promise((ok, no) => {
      const headers = { origin: new URL(address).origin };
      // The same headers as a passed request has, so that Paperclip knows its address and counts this visitor.
      for (const name of ['host', 'user-agent', 'x-forwarded-for', 'x-forwarded-proto', 'x-forwarded-host']) {
        if (visitor[name]) headers[name] = visitor[name];
      }
      if (body) headers['content-type'] = 'application/json';
      if (cookies) headers.cookie = cookies.map((c) => c.split(';')[0]).join('; ');
      const up = http.request({ ...target, method: body ? 'POST' : 'GET', path, headers, signal: AbortSignal.timeout(limit) }, (answer) => {
        const parts = [];
        answer.on('data', (part) => parts.push(part));
        answer.on('error', no);
        answer.on('end', () => {
          let json = null;
          try { json = JSON.parse(Buffer.concat(parts)); } catch { /* not JSON */ }
          // A broken Paperclip is not a refusal: the person can try again.
          if (answer.statusCode >= 500) return no(new Error(`${path.split('/')[2]} answered ${answer.statusCode}`));
          return ok({ status: answer.statusCode, good: answer.statusCode < 300, json, cookies: answer.headers['set-cookie'] });
        });
      });
      up.on('error', no);
      up.end(body && JSON.stringify(body));
    });
  }
  // Only Paperclip's own error code: its messages can name the email.
  const reason = ({ status, json }) => `${status}${/^[A-Z_]{1,60}$/.test(json?.code) ? ` ${json.code}` : ''}`;

  // Answers the session's cookies, "own" for Paperclip's own sign-in, or "wait" when a later try can do it.
  async function signIn(visitor, { t, e }, hasOwner) {
    const account = { email: e, password: password(t) };
    let session;
    let registered = false;
    if (!hasOwner) {
      const made = await ask(visitor, '/api/auth/sign-up/email', { name: e.split('@')[0] || 'Owner', ...account });
      if (made.good) session = made;
      else log(`no sign-up: ${reason(made)}`);
      registered = /^USER_ALREADY_EXISTS/.test(made.json?.code);
    }
    // There is an owner, or an earlier try got as far as registering.
    if (!session) session = await ask(visitor, '/api/auth/sign-in/email', account);
    if (!session.good || !session.cookies) {
      log(`Paperclip refused the sign-in: ${reason(session)}`);
      // Our password does not open it and there is no owner: it is not this way in that registered it.
      if (registered && session.status === 401) log('no owner yet, and somebody else registered this email first');
      return 'own';
    }
    if (!hasOwner) {
      const taken = await ask(visitor, `/api/invites/${encodeURIComponent(t)}/accept`, { requestType: 'human' }, session.cookies);
      // owner-link.sh stores the invitation a moment after Paperclip is up.
      if (taken.status === 404) {
        log('the owner invitation is not stored yet');
        return 'wait';
      }
      if (!taken.good) {
        log(`Paperclip refused the owner invitation: ${reason(taken)}`);
        return 'own';
      }
    }
    return session.cookies;
  }

  // For the way back: kept over a restart.
  function keep({ z, p }) {
    try {
      save(KEPT, { end: z, page: p });
    } catch (error) {
      log(`could not keep the end of the hour: ${error.code || error.name}`);
    }
  }

  async function enter(req, res, data) {
    // Looked at here, one at a time: the same ticket may have come twice at once.
    if (used.has(data.n)) return refuse(res, 'used before', data);
    let result = 'wait';
    let up = false;
    try {
      const health = await ask(req.headers, '/api/health');
      const state = health.status === 200 && health.json?.bootstrapStatus;
      if (state === 'ready' || state === 'bootstrap_pending') {
        up = true;
        // Noted before anything is opened. Without the note a restart still refuses a ticket made before now, as
        // made before the front started; one from a clock ahead of ours waits until its time has come.
        used.set(data.n, data.i + LIFE + CLOCKS);
        if (keepUsed() || data.i < Date.now()) result = await signIn(req.headers, data, state === 'ready');
      }
    } catch (error) {
      log(`Paperclip did not answer: ${error.code || error.message}`);
    }
    if (result === 'wait') {
      // Nothing was opened, so the ticket is still good: the waiting page asks this address again by itself.
      if (used.delete(data.n)) keepUsed();
      return notice(res, up ? OPENING : undefined);
    }
    keep(data);
    return result === 'own' ? send(res, '/auth') : send(res, '/', result);
  }

  // True when the request was for one of these addresses, and is answered here.
  const answer = (req, res) => {
    const back = /^\/_stackrun\/(state|back\.js)\/?(\?|$)/i.exec(req.url);
    if (back) {
      answerBack(req, res, back[1].toLowerCase());
      return true;
    }
    if (!/^\/_stackrun\/enter\/?(\?|$)/i.test(req.url)) return false;
    // The ticket is in the address: it is not handed on, and the page is not kept.
    res.setHeader('Referrer-Policy', 'no-referrer');
    res.setHeader('Cache-Control', 'no-store');
    if (req.method !== 'GET') {
      res.writeHead(405, { Allow: 'GET' });
      res.end();
      return true;
    }
    const ticket = new URLSearchParams(req.url.slice(req.url.indexOf('?') + 1)).get('t') || '';
    const now = Date.now();
    let data;
    if (!/^v1\.[\w-]{40,4000}$/.test(ticket)) refuse(res, 'not a ticket');
    else if (!(data = open(hash, ticket))) refuse(res, 'not sealed for this app');
    else if (typeof data.t !== 'string' || sha(data.t) !== hash) refuse(res, 'another owner token');
    else if (!complete(data)) refuse(res, 'something is missing in it', data);
    else if (now - data.i > LIFE + CLOCKS) refuse(res, 'too old', data);
    else if (data.i - now > CLOCKS) refuse(res, 'from the future', data);
    // Nothing from before a restart is taken, whether or not it was used.
    else if (data.i < started) refuse(res, 'made before the front started', data);
    else if (data.i <= unknown) refuse(res, 'what was used before is not known', data);
    else {
      // One at a time, so that two tickets make one owner.
      queue = queue.then(() => enter(req, res, data)).catch((error) => {
        log(`failed: ${error.name}`);
        res.destroy();
      });
    }
    return true;
  };
  return Object.assign(answer, { opensPage, putScript });
}

module.exports = { seal, open, password, front };
