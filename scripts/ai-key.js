'use strict';
// Gives every organization of this Paperclip a connection to Claude on the key that came with the app, so that its
// first steps find one and ask nobody for a key. Each organization gets it once: what its owner does with it later
// stays. Only a new key or address in the app's settings is put in, because the old one may not work any more.
const crypto = require('crypto');
const fs = require('fs');
const os = require('os');
const path = require('path');
const ownerKeys = require('./owner-key.js');

const NAME = 'Included with this app';
// The cheapest Claude model. With Paperclip's own default a dollar is gone after a few tasks.
const MODEL = 'claude-haiku-5-5';
const DATABASE = "Paperclip's database";
// scripts/front.js puts this file there when somebody has made or changed an organization or an agent.
const NEWS = path.join(os.tmpdir(), 'starter-ai-key-news');
const sha256 = (value) => crypto.createHash('sha256').update(value).digest('hex');

// `every` is for what the front does not see, such as an agent hired by another agent. It and `cap` are chosen.
function setup({ db, key, url, port, file, log = console.log, now = Date.now, every = 30000, cap = 60000 }) {
  const mark = sha256(key);
  const say = (line) => log(`[ai key] ${line.replaceAll(key, '***')}`);
  let state = {};
  try { state = JSON.parse(fs.readFileSync(file, 'utf8')); } catch { /* the first start */ }
  // What went wrong, by organization (or DATABASE): how often, why, and when it is tried again.
  const failures = new Map();
  let keyMayBeLeft = true;

  function save() {
    try {
      fs.writeFileSync(`${file}.new`, JSON.stringify(state), { mode: 0o600 });
      fs.renameSync(`${file}.new`, file);
    } catch (error) {
      say(`${file} cannot be written: ${error.message}`);
    }
  }

  function failed(what, error) {
    const { count = 0, reason } = failures.get(what) ?? {};
    const why = error.cause?.message ?? error.message;
    // Paperclip takes a minute or two to start, and every try before that fails the same way.
    if (why !== reason) say(`${what === DATABASE ? what : `organization ${what}`}: not done yet, tried again: ${why}`);
    failures.set(what, { count: count + 1, reason: why, at: now() + Math.min(1000 * 2 ** count, cap) });
  }

  async function ask(ownerKey, method, where, body) {
    const answer = await fetch(`http://127.0.0.1:${port}/api/${where}`, {
      method,
      headers: { authorization: `Bearer ${ownerKey}`, 'content-type': 'application/json' },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(20000),
    });
    const json = await answer.json().catch(() => null);
    if (!answer.ok) throw new Error(`Paperclip answered ${answer.status} ${json?.error ?? ''}`);
    return json;
  }

  async function connect(id, ownerKey) {
    const had = state[id];
    // Paperclip keeps the address of a connection for good, so another address needs another connection.
    const same = had?.url === url;
    const { connectionId } = await ask(ownerKey, 'POST', `companies/${id}/ai-connections`, {
      provider: 'anthropic',
      method: 'api_key',
      name: NAME,
      ownership: 'shared',
      allAgents: true,
      apiKey: key,
      routing: { kind: 'gateway', protocol: 'messages', baseUrl: url, auth: 'bearer', models: [{ id: MODEL }] },
      ...(same && { connectionId: had.connection }),
    });
    state[id] = { connection: connectionId, url, key: mark };
    save();
    if (!had) say(`organization ${id} can use the app's key`);
    else if (same) say(`organization ${id} has the app's key as it is now`);
    else say(`organization ${id} has a connection to the new address: choose it for the agents that are there`);
  }

  async function care({ id, owner }, { connections, agents }) {
    // One that was made, but whose answer or whose line in the file was lost.
    const lost = !state[id] && connections.find((c) => c.company === id && c.name === NAME && c.url === url);
    if (lost) state[id] = { connection: lost.id, url, key: '' };
    const ours = state[id];
    const inUse = connections.some((c) => c.id === ours?.connection && c.enabled);
    const connects = !ours || (inUse && (ours.key !== mark || ours.url !== url));
    // For an agent without a model Paperclip takes its own default, whatever models the connection has.
    const plain = agents.filter((a) => a.company === id && a.connection === ours?.connection);
    if (!connects && !plain.length) return;
    // With a key of the organization's owner, which is gone when this ends.
    keyMayBeLeft = true;
    const ownerKey = `pcp_board_${crypto.randomBytes(24).toString('hex')}`;
    await db.addKey(owner, sha256(ownerKey));
    try {
      if (connects) await connect(id, ownerKey);
      let refused;
      for (const agent of plain) {
        try {
          await ask(ownerKey, 'PATCH', `agents/${agent.id}`, { adapterConfig: { model: MODEL } });
          say(`agent ${agent.id} had no model: it has ${MODEL} now`);
        } catch (error) {
          refused = error;
        }
      }
      if (refused) throw refused;
    } finally {
      await db.removeKeys();
      keyMayBeLeft = false;
    }
  }

  // Looks once, and returns after how many milliseconds to look again.
  async function tick() {
    try {
      if (keyMayBeLeft) {
        await db.removeKeys();
        keyMayBeLeft = false;
      }
      const found = await db.read();
      failures.delete(DATABASE);
      for (const what of failures.keys()) if (!found.companies.some((c) => c.id === what)) failures.delete(what);
      for (const company of found.companies) {
        if (failures.get(company.id)?.at > now()) continue;
        try {
          await care(company, found);
          failures.delete(company.id);
        } catch (error) {
          failed(company.id, error);
        }
      }
    } catch (error) {
      failed(DATABASE, error);
      return failures.get(DATABASE).at - now();
    }
    return Math.max(0, Math.min(every, ...[...failures.values()].map((f) => f.at - now())));
  }

  return { tick };
}

async function main() {
  // Its connection to the shared database server is closed between two looks.
  const sql = require('postgres')(process.env.DATABASE_URL, { max: 1, connect_timeout: 10, idle_timeout: 5 });
  const { tick } = setup({
    db: {
      async read() {
        const companies = await sql`select distinct on (c.id) c.id, m.principal_id as owner from companies c
          join company_memberships m on m.company_id = c.id and m.principal_type = 'user' and m.status = 'active' and m.membership_role = 'owner'
          where c.status <> 'archived' order by c.id, m.created_at`;
        const connections = await sql`select id, company_id as company, name, enabled and status = 'active' as enabled,
          config->'ai'->'routing'->>'baseUrl' as url from tool_connections where connection_purpose = 'ai'`;
        const agents = await sql`select id, company_id as company, runtime_config->'aiConnection'->>'connectionId' as connection
          from agents where adapter_type = 'claude_local' and status <> 'terminated' and coalesce(trim(adapter_config->>'model'), '') = ''`;
        return { companies, connections, agents };
      },
      ...ownerKeys(sql, 'starter: AI key'),
    },
    key: process.env.DP_AI_VIRTUAL_KEY,
    url: process.env.DP_AI_BASE_URL,
    port: process.env.PAPERCLIP_PORT,
    file: '.ai-key.json',
  });
  for (;;) {
    fs.rmSync(NEWS, { force: true });
    const next = Date.now() + await tick();
    while (Date.now() < next && !fs.existsSync(NEWS)) await new Promise((ok) => setTimeout(ok, 200));
  }
}

if (require.main === module) main();

module.exports = { setup, NEWS };
