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
  // Three checks missed: the script is gone. What the app's own values say stays true without it.
  const stale = memory !== STATE.off && memory !== STATE.missing && Date.now() - Date.parse(at) > 3 * CHECK_EVERY;
  return { memory: stale ? STATE.stale : memory, memoryCheckedAt: at };
}

module.exports = { STATE, CHECK_EVERY, answer };
