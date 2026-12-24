'use strict';
// Gives every organization of this Paperclip a memory in Hindsight, with nothing for its owner to set up. It compares
// what is there with what is wanted and repairs the difference, so a first start, a restart, a stop halfway and a new
// organization all go the same way. Paperclip is changed through its API, with a key of the owner that lives only
// while something is being repaired; its tables are only read.
const crypto = require('crypto');
const fs = require('fs');

const PLUGIN = 'paperclip-plugin-hindsight';
const PACKAGE = { packageName: '@vectorize-io/hindsight-paperclip', version: '0.4.2' };
// Under this id Paperclip lists the plugin among the apps one can connect.
const PLUGIN_APP = `plugin-${Buffer.from(PLUGIN).toString('hex')}-default`;
const SECRET = 'Hindsight token';
const KEY_NAME = 'starter: memory setup';
const TOOLS = ['recall', 'retain'];
// Asks for a small answer: Hindsight's default one was too long for an agent to read (seen on alpha).
const INSTRUCTION = 'This connection is your memory of earlier work in this organization. At the start of every task, before you decide anything, call its recall tool once: put the subject of the task in query, and set max_tokens to 1024 and budget to low. Use what it returns: people already told you those things and expect you to know them. If the current task says otherwise, the task wins. If the call fails, say in your comment that you could not look in your memory, and carry on.';

const sha256 = (value) => crypto.createHash('sha256').update(value).digest('hex');

function paperclipDb(sql) {
  return {
    async read() {
      const [admin] = await sql`select user_id from instance_user_roles where role = 'instance_admin' order by created_at limit 1`;
      const [plugin] = await sql`select id, status from plugins where plugin_key = ${PLUGIN}`;
      return {
        owner: admin?.user_id,
        companies: (await sql`select id from companies where status <> 'archived' order by created_at`).map((c) => c.id),
        plugin,
        configs: await sql`select plugin_id, company_id, config_json from plugin_config`,
        connections: await sql`select id, company_id, transport, status, enabled, agent_instructions, config, credential_secret_refs
          from tool_connections where transport in ('mcp_remote', 'plugin') order by created_at`,
        secrets: await sql`select id, company_id, name from company_secrets where deleted_at is null`,
      };
    },
    addKey: (userId, hash) => sql`insert into board_api_keys (user_id, name, key_hash, expires_at)
      values (${userId}, ${KEY_NAME}, ${hash}, now() + interval '10 minutes')`,
    // By name, so that the key of a run that was killed goes too.
    removeKeys: () => sql`delete from board_api_keys where name = ${KEY_NAME}`,
  };
}

// An address typed by hand may spell the same memory differently.
function sameAddress(a, b) {
  const plain = (url) => { try { return decodeURIComponent(new URL(url).href).replace(/\/+$/, ''); } catch { return url; } };
  return plain(a) === plain(b);
}

// `every` and `cap` are the pauses in ms; tests read them from what tick() returns.
function setup({ db, url, token, port, file, log = console.log, every = 30000, cap = 300000 }) {
  url = String(url || '').replace(/\/+$/, '');
  let state = {};
  try { state = JSON.parse(fs.readFileSync(file, 'utf8')); } catch { /* nothing made yet */ }
  state.orgs ||= {};
  let saved = JSON.stringify(state);
  function save() {
    const now = JSON.stringify(state);
    if (now === saved) return;
    fs.writeFileSync(`${file}.new`, now, { mode: 0o600 });
    fs.renameSync(`${file}.new`, file);
    saved = now;
  }

  let key = '';
  let keyMayBeLeft = true;
  let failures = 0;
  let idle = false;

  // Errors quote what Paperclip and Hindsight answered, and those words may hold what they were given.
  const say = (line) => log(`[starter] memory: ${token ? line.split(token).join('***') : line}`.replace(/pcp_[a-z]+_[0-9a-f]+/g, '***'));
  const reason = (error) => [error.message, error.cause?.code].filter(Boolean).join(' ');

  async function call(who, address, bearer, method, body, limit) {
    const answer = await fetch(address, {
      method,
      headers: { authorization: `Bearer ${bearer}`, 'content-type': 'application/json' },
      body: body && JSON.stringify(body),
      signal: AbortSignal.timeout(limit),
    });
    const json = await answer.json().catch(() => null);
    if (!answer.ok) throw new Error(`${who}: ${method} ${new URL(address).pathname} -> ${answer.status} ${json?.error || JSON.stringify(json?.detail)}`);
    return json;
  }
  // The long limit is for the plugin, which Paperclip downloads before it answers.
  const paperclip = (method, path, body) => call('Paperclip', `http://127.0.0.1:${port}/api${path}`, key, method, body, 180000);
  const hindsight = (method, path, body) => call('Hindsight', `${url}${path}`, token, method, body, 20000);

  // The bank is the one the plugin writes to with one memory per organization.
  const bank = (company) => encodeURIComponent(`paperclip::${company}`);
  const address = (company) => `${url}/mcp/${bank(company)}/`;

  async function install(plugin) {
    // "installed" and not "ready": Paperclip stopped while installing, and it never loads such a plugin.
    if (plugin) await paperclip('DELETE', `/plugins/${plugin.id}?purge=true`);
    await paperclip('POST', '/plugins/install', PACKAGE);
  }

  // All that differs from what is wanted and can be repaired now; a step that waits for another one is not listed yet.
  function differences(found) {
    if (!found.owner || !found.companies.length) return [];
    const steps = [];
    const step = (id, repair) => steps.push({ id, repair });
    const plugin = found.plugin?.status === 'uninstalled' ? null : found.plugin;
    if (plugin?.status === 'installed' || (!found.plugin && !state.plugin)) step('install the plugin', () => install(plugin));
    for (const company of found.companies) orgDifferences(found, company, plugin?.status === 'installed' ? null : plugin, step);
    return steps;
  }

  function orgDifferences(found, company, plugin, step) {
    const org = state.orgs[company] ||= {};
    // First of all: nothing is made for a Hindsight that does not answer or refuses the token.
    if (org.limited !== url) {
      step(`limit Hindsight to ${TOOLS.join(' and ')} for ${company}`, async () => {
        await hindsight('PATCH', `/v1/default/banks/${bank(company)}/config`, { updates: { mcp_enabled_tools: TOOLS } });
        org.limited = url;
      });
      return;
    }
    const connections = found.connections.filter((c) => c.company_id === company);
    const atMemory = connections.filter((c) => c.transport === 'mcp_remote' && sameAddress(c.config?.url, address(company)));
    const live = atMemory.filter((c) => c.status !== 'archived');
    const memory = live.find((c) => c.status === 'active') || live[0];
    const config = found.configs.find((c) => c.company_id === company && c.plugin_id === plugin?.id)?.config_json;

    // A token a person already stored for this memory is taken over, so that there is only one.
    const secrets = found.secrets.filter((s) => s.company_id === company);
    const byId = (id) => secrets.find((s) => s.id === id);
    const secret = byId(org.secret) || secrets.find((s) => s.name === SECRET)
      || byId(memory?.credential_secret_refs?.[0]?.secretId) || byId(config?.hindsightApiKeyRef?.secretId);
    if (!secret || secret.id !== org.secret) {
      step(`store the token for ${company}`, async () => {
        if (!secret) org.secret = (await paperclip('POST', `/companies/${company}/secrets`, { name: SECRET, value: token })).id;
        else {
          // What it holds cannot be read, so it is written.
          await paperclip('POST', `/secrets/${secret.id}/rotate`, { value: token });
          org.secret = secret.id;
        }
      });
      return;
    }

    const wanted = { hindsightApiUrl: url, hindsightApiKeyRef: { type: 'secret_ref', secretId: secret.id, version: 'latest' }, bankGranularity: ['company'] };
    const set = config && config.hindsightApiUrl === url && config.hindsightApiKeyRef?.secretId === secret.id
      && String(config.bankGranularity) === 'company';
    if (plugin && !set) {
      step(`set up the plugin for ${company}`, () => paperclip('POST', `/plugins/${plugin.id}/config`, { companyId: company, configJson: { ...config, ...wanted } }));
    }

    const signIn = {
      credentialRefs: [{ name: 'credentials.authorization', key: 'Authorization', placement: 'header', prefix: 'Bearer ', secretId: secret.id, version: 'latest' }],
      credentialSecretRefs: [{ label: 'App key', required: false, secretId: secret.id, configPath: 'credentials.authorization', versionSelector: 'latest' }],
    };
    // Only when there never was one: a deleted connection stays in the list as "archived".
    if (!atMemory.length) {
      step(`connect Memory for ${company}`, () => paperclip('POST', `/companies/${company}/tools/connections`,
        { name: 'Memory', transport: 'mcp_remote', authKind: 'api_key', config: { url: address(company) }, ...signIn }));
    }
    if (memory && memory.credential_secret_refs?.[0]?.secretId !== secret.id) {
      step(`give Memory the stored token for ${company}`, () => paperclip('PATCH', `/tool-connections/${memory.id}`, signIn));
      return;
    }

    // A draft is not finished. An active one that is switched off is left so: finishing would switch it on.
    const open = (c) => c.status === 'draft' || (c.status === 'active' && c.enabled);
    const finish = (connection, tools, extra) => paperclip('POST', `/companies/${company}/tools/apps/${connection.id}/finish`,
      { enabledCatalogEntryIds: tools, askFirstCatalogEntryIds: [], access: 'all_agents', ...extra });
    if (memory && open(memory) && (memory.status === 'draft' || org.finished !== memory.id)) {
      step(`open Memory to all agents of ${company}`, async () => {
        const { catalog } = await paperclip('POST', `/tool-connections/${memory.id}/catalog/refresh`, {});
        const tools = catalog.filter((entry) => TOOLS.includes(entry.toolName));
        if (tools.length !== TOOLS.length) throw new Error(`Hindsight does not offer ${TOOLS.join(' and ')}`);
        // An instruction that is already there is the owner's.
        const own = memory.agent_instructions?.text;
        await finish(memory, tools.map((entry) => entry.id), own ? {} : { agentInstructions: { enabled: true, text: INSTRUCTION } });
        if (!own || own === INSTRUCTION) org.instruction = sha256(INSTRUCTION);
        org.finished = memory.id;
      });
    }

    // Somebody pressed Connect on the plugin: its tools break agents, so it stays connected and gives none.
    const connected = connections.find((c) => c.transport === 'plugin' && c.config?.sourceTemplateKey === PLUGIN_APP);
    if (connected && open(connected) && org.muted !== connected.id) {
      step(`take the plugin's tools away from the agents of ${company}`, async () => {
        await finish(connected, []);
        org.muted = connected.id;
      });
    }
  }

  async function look() {
    const found = await db.read();
    // Seen once, also one a person installed: if it goes, its owner took it away.
    if (found.plugin && !['installed', 'uninstalled'].includes(found.plugin.status)) state.plugin = true;
    save();
    return found;
  }

  // Each step is tried once in a run, and what is there is read again after each. Says whether nothing is left.
  async function run(found) {
    keyMayBeLeft = true;
    key = `pcp_board_${crypto.randomBytes(24).toString('hex')}`;
    await db.addKey(found.owner, sha256(key));
    try {
      const tried = new Set();
      let next;
      while ((next = differences(found).find((s) => !tried.has(s.id)))) {
        tried.add(next.id);
        try {
          await next.repair();
          say(`done: ${next.id}`);
        } catch (error) {
          say(`could not ${next.id}: ${reason(error)}`);
        }
        found = await look();
      }
      return !differences(found).length;
    } finally {
      await db.removeKeys();
      keyMayBeLeft = false;
    }
  }

  // One look, and a run when something has to be repaired. Returns how long to wait until the next one.
  async function tick() {
    try {
      if (keyMayBeLeft) {
        await db.removeKeys();
        keyMayBeLeft = false;
      }
      if (!url || !token || url === 'off') {
        if (!idle) say(url === 'off' ? 'the address is "off"' : `${url ? 'PAPERCLIP_MEMORY_TOKEN' : 'PAPERCLIP_MEMORY_URL'} is missing: nothing is changed`);
        idle = true;
        return every;
      }
      const found = await look();
      if (!differences(found).length || await run(found)) {
        failures = 0;
        return every;
      }
    } catch (error) {
      say(reason(error));
    }
    failures += 1;
    return Math.min(cap, every * 2 ** (failures - 1));
  }

  return { tick };
}

async function main() {
  const postgres = require('postgres');
  const sql = postgres(process.env.DATABASE_URL, { max: 1, connect_timeout: 10 });
  const { tick } = setup({
    db: paperclipDb(sql),
    url: process.env.PAPERCLIP_MEMORY_URL,
    token: process.env.PAPERCLIP_MEMORY_TOKEN,
    port: process.env.PAPERCLIP_PORT,
    file: '.memory.json',
  });
  for (;;) {
    const pause = await tick();
    await new Promise((ok) => setTimeout(ok, pause));
  }
}

if (require.main === module) main();

module.exports = { setup, paperclipDb, INSTRUCTION };
