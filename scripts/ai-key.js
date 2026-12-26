'use strict';
// Gives every organization of this Paperclip a connection to Claude on the key that came with the app, so that its
// first steps find one and ask nobody for a key. Each organization gets it once: what its owner does with it later
// stays. Only a new key in the app's settings is put into it, because the old one may not work any more.
const crypto = require('crypto');
const fs = require('fs');
const ownerKeys = require('./owner-key.js');

const NAME = 'Included with this app';
// The cheapest Claude model. With Paperclip's own default a dollar is gone after a few tasks.
const MODEL = 'claude-haiku-5-5';
const sha256 = (value) => crypto.createHash('sha256').update(value).digest('hex');

// Both are chosen: naming the first agent, between the new organization and the question for a model, takes longer than
// `every`, and `cap` keeps an organization that is refused from holding up a new one.
function setup({ db, key, url, port, file, log = console.log, every = 1000, cap = 10000 }) {
  // Claude adds the /v1 itself.
  const address = url.replace(/(\/v1)?\/*$/, '');
  const mark = sha256(key);
  const say = (line) => log(`[ai key] ${line.replaceAll(key, '***')}`);
  let state = {};
  try { state = JSON.parse(fs.readFileSync(file, 'utf8')); } catch { /* the first start */ }
  let failures = 0;
  let reason;
  let keyMayBeLeft = true;

  function save() {
    fs.writeFileSync(`${file}.new`, JSON.stringify(state), { mode: 0o600 });
    fs.renameSync(`${file}.new`, file);
  }

  async function connect(company, had, ownerKey) {
    const answer = await fetch(`http://127.0.0.1:${port}/api/companies/${company}/ai-connections`, {
      method: 'POST',
      headers: { authorization: `Bearer ${ownerKey}`, 'content-type': 'application/json' },
      body: JSON.stringify({
        provider: 'anthropic',
        method: 'api_key',
        name: NAME,
        ownership: 'shared',
        allAgents: true,
        apiKey: key,
        routing: { kind: 'gateway', protocol: 'messages', baseUrl: address, auth: 'bearer', models: [{ id: MODEL }] },
        ...(had && { connectionId: had }),
      }),
      signal: AbortSignal.timeout(20000),
    });
    const json = await answer.json().catch(() => null);
    if (!answer.ok) throw new Error(`Paperclip answered ${answer.status} ${json?.error ?? ''}`);
    return json.connectionId;
  }

  // With a key of the organization's owner, which is gone when this ends.
  async function give({ id, owner }) {
    const had = state[id];
    // Paperclip keeps the address of a connection for good, so another address needs another connection.
    const same = had?.url === address;
    keyMayBeLeft = true;
    const ownerKey = `pcp_board_${crypto.randomBytes(24).toString('hex')}`;
    await db.addKey(owner, sha256(ownerKey));
    try {
      state[id] = { connection: await connect(id, same && had.connection, ownerKey), url: address, key: mark };
      save();
    } finally {
      await db.removeKeys();
      keyMayBeLeft = false;
    }
    if (!had) say(`organization ${id} can use the app's key`);
    else if (same) say(`organization ${id} has the new key`);
    else say(`organization ${id} has a connection to the new address: choose it for the agents that are there`);
  }

  async function look() {
    if (keyMayBeLeft) {
      await db.removeKeys();
      keyMayBeLeft = false;
    }
    const { companies, enabled } = await db.read();
    const due = ({ id }) => !state[id] || (state[id].key !== mark && enabled.includes(state[id].connection));
    let refused;
    for (const company of companies.filter(due)) await give(company).catch((error) => { refused = error; });
    if (refused) throw refused;
  }

  async function tick() {
    try {
      await look();
      failures = 0;
      reason = undefined;
      return every;
    } catch (error) {
      // Paperclip takes a minute or two to start, and every try before that fails the same way.
      const now = error.cause?.message ?? error.message;
      if (now !== reason) say(`not done yet, tried again: ${now}`);
      reason = now;
      return Math.min(every * 2 ** failures++, cap);
    }
  }

  return { tick };
}

async function main() {
  const sql = require('postgres')(process.env.DATABASE_URL, { max: 1, connect_timeout: 10 });
  const { tick } = setup({
    db: {
      async read() {
        const companies = await sql`select distinct on (c.id) c.id, m.principal_id as owner from companies c
          join company_memberships m on m.company_id = c.id and m.principal_type = 'user' and m.status = 'active' and m.membership_role = 'owner'
          where c.status <> 'archived' order by c.id, m.created_at`;
        const enabled = await sql`select id from tool_connections where connection_purpose = 'ai' and enabled and status = 'active'`;
        return { companies, enabled: enabled.map((c) => c.id) };
      },
      ...ownerKeys(sql, 'starter: AI key'),
    },
    key: process.env.DP_AI_VIRTUAL_KEY,
    url: process.env.DP_AI_BASE_URL,
    port: process.env.PAPERCLIP_PORT,
    file: '.ai-key.json',
  });
  for (;;) {
    const pause = await tick();
    await new Promise((ok) => setTimeout(ok, pause));
  }
}

if (require.main === module) main();

module.exports = { setup };
