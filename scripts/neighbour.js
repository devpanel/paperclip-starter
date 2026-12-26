'use strict';
// The way to the memory that runs beside Paperclip in the same pod, through the app's own address: /_hindsight/...
// goes on without that first part. Hindsight is open to the internet this way, so only what Paperclip needs.
const http = require('http');

const FIRST = '/_hindsight';
const OPEN = /^\/_hindsight\/(v1\/default\/banks|mcp)\//;
// The memory plugin asks this before it takes an address. Only to read, and nothing below it.
const HEALTH = `${FIRST}/health`;
// What a server behind might read as another path than the one checked here: an encoded dot, slash, backslash,
// percent sign or zero, a backslash, two slashes, a "." or ".." part, a "#". And what Node cannot send on.
const UNCLEAR = /%(2e|2f|5c|25|00)|\\|\/\/|\/\.\.?(\/|$)|#|[^\x21-\x7e]/i;

// Whether a request is meant for the neighbour, in any spelling: with everything decoded, is it under /_hindsight at
// the start of its path or at any point while the "." and ".." parts are worked out?
function claims(target) {
  let path = target.replace(/^[a-z][a-z0-9+.-]*:\/\/[^/\\?#]*/i, '').split(/[?#]/)[0];
  for (let before, passes = 0; before !== path; passes += 1) {
    // Nobody encodes a path this often and means it well, and each pass costs time: it ends here, with 404.
    if (passes === 5) return true;
    before = path;
    path = path.replace(/%([0-9a-f]{2})/gi, (_, hex) => String.fromCharCode(parseInt(hex, 16)));
  }
  const parts = [];
  return path.toLowerCase().split(/[/\\]+/).some((part) => {
    if (part === '..') parts.pop();
    else if (part && part !== '.') parts.push(part);
    return `/${parts[0]}` === FIRST;
  });
}

const plain = (res, status, text) => {
  res.writeHead(status, { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store' });
  res.end(`${text}\n`);
};

function pass(req, res, port) {
  const up = http.request({ host: '127.0.0.1', port, method: req.method, path: req.url.slice(FIRST.length), headers: req.headers }, (answer) => {
    res.writeHead(answer.statusCode, answer.statusMessage, answer.rawHeaders);
    // The first event of a stream may be long in coming: the caller gets the headers now.
    res.flushHeaders();
    answer.pipe(res);
    answer.on('error', () => res.destroy());
  });
  up.on('error', () => {
    if (res.headersSent) return res.destroy();
    req.resume();
    return plain(res, 502, 'The memory does not answer.');
  });
  res.on('close', () => up.destroy());
  req.pipe(up);
}

// Both functions say whether the request was theirs. Without a port number in DP_HINDSIGHT_PORT none is.
function front(value = process.env.DP_HINDSIGHT_PORT) {
  const port = /^[1-9]\d{0,4}$/.test(value) && Number(value) <= 65535 ? Number(value) : null;
  const theirs = (req) => port !== null && claims(req.url);
  return {
    request(req, res) {
      if (!theirs(req)) return false;
      const path = req.url.split('?')[0];
      const health = path === HEALTH && (req.method === 'GET' || req.method === 'HEAD');
      if (health || (OPEN.test(path) && !UNCLEAR.test(path))) pass(req, res, port);
      else plain(res, 404, 'Not found.');
      return true;
    },
    upgrade(req, socket) {
      if (!theirs(req)) return false;
      socket.on('error', () => socket.destroy());
      socket.end('HTTP/1.1 404 Not Found\r\nConnection: close\r\nContent-Length: 0\r\n\r\n');
      return true;
    },
  };
}

module.exports = { front };
