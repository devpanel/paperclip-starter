'use strict';
// What memory.js writes to .memory.json and front.js answers from it in /api/health. Anybody can call that address, so
// only these words get out, never those of Paperclip or Hindsight.
const fs = require('fs');

// In this order: the first that is true for any organization is the state.
const STATE = {
  off: 'off',
  missing: 'failing: address or token missing',
  stale: 'failing: not checked for 15 minutes',
  refused: 'failing: Paperclip refused the setup',
  plugin: 'failing: plugin not running',
  unreachable: 'failing: not reachable',
  token: 'failing: token refused',
  aiKey: 'failing: AI key refused',
  save: 'failing: last save failed',
  settingUp: 'setting up',
  waiting: 'waiting for an organization',
  on: 'on',
};
const CHECK_EVERY = 5 * 60000;

// The file is there only for an app that has, or had, a memory.
function answer(file) {
  let saved = {};
  try {
    saved = JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch (error) {
    if (error.code === 'ENOENT') saved = { memory: STATE.off };
  }
  const memory = Object.values(STATE).includes(saved.memory) ? saved.memory : STATE.settingUp;
  const at = saved.checkedAt || null;
  // Three checks missed, or none yet: the script is gone. What the app's own values say stays true without it.
  const stale = memory !== STATE.off && memory !== STATE.missing && !(Date.now() - Date.parse(at) <= 3 * CHECK_EVERY);
  return { memory: stale ? STATE.stale : memory, memoryCheckedAt: at };
}

// The two values as somebody typed them, read in one way everywhere: spaces and line ends around a value are not part
// of it, "off" is a word, in any letters, not an address, and an address without its https:// gets it.
function values(url, token) {
  const plain = (value) => String(value || '').trim();
  // "https:/host" and "https//host" are slips too.
  let address = plain(url).replace(/^(https?)[:/]+/i, '$1://').replace(/^\/+/, '');
  if (/^off$/i.test(address)) address = 'off';
  else if (address && !/^[a-z][a-z0-9+.-]*:\/\//i.test(address)) address = `https://${address}`;
  return { url: address, token: plain(token) };
}

// Run by memory.sh before memory.js. A script that dies before its first write would leave no file, or an old "off",
// and both read as "there is no memory" although the app has the values.
function expect(file, typedUrl, typedToken) {
  const { url, token } = values(typedUrl, typedToken);
  if (url === 'off' || !(url || token)) return;
  let saved = {};
  try { saved = JSON.parse(fs.readFileSync(file, 'utf8')); } catch { /* nothing made yet */ }
  if (saved.memory && saved.memory !== STATE.off && saved.memory !== STATE.missing) return;
  const memory = url && token ? STATE.stale : STATE.missing;
  fs.writeFileSync(`${file}.new`, JSON.stringify({ orgs: {}, ...saved, memory, checkedAt: null }), { mode: 0o600 });
  fs.renameSync(`${file}.new`, file);
}

if (require.main === module) expect('.memory.json', process.env.PAPERCLIP_MEMORY_URL, process.env.PAPERCLIP_MEMORY_TOKEN);

module.exports = { STATE, CHECK_EVERY, answer, values, expect };
