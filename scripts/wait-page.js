'use strict';
// Shown on the app's address until Paperclip is ready. 503 tells monitors that it is not up yet.
const first = !require('fs').existsSync('.installed');
const noDb = !process.env.DATABASE_URL;
const [title, text] = noDb
  ? ['Paperclip needs a database', 'In DevPanel, open this app\'s configuration, turn on "Use multiple databases" and apply it. This page then moves on by itself.']
  : first
    ? ['Paperclip is being installed', 'This happens once and usually takes 5 to 15 minutes. You can leave this page open: it opens Paperclip when it is ready.']
    : ['Paperclip is starting', 'This usually takes one to two minutes. Your data is safe. This page opens Paperclip when it is ready.'];
const page = `<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width">
<meta http-equiv="refresh" content="10"><title>${title}</title>
<style>body{font:18px/1.5 system-ui,sans-serif;max-width:34rem;margin:18vh auto;padding:0 1.5rem;color:#1c2430;background:#fff}h1{font-size:1.6rem}
@media(prefers-color-scheme:dark){body{color:#e8ecf2;background:#14181f}}</style>
<h1>${title}</h1><p>${text}</p></html>`;
require('http').createServer((req, res) => {
  res.writeHead(503, { 'Content-Type': 'text/html; charset=utf-8', 'Retry-After': '10', 'Cache-Control': 'no-store' });
  res.end(page);
}).listen(process.env.PORT || 3000, '0.0.0.0');
