'use strict';
// Gives every organization of this Paperclip a memory in Hindsight, with nothing for its owner to set up. It compares
// what is there with what is wanted and repairs the difference, so a first start, a restart, a stop halfway and a new
// organization all go the same way. What the owner is free to change is left as found; spec "What the setup owns"
// says which that is. Paperclip is changed through its API, with a key of the owner that lives only while something
// is being repaired; its tables are only read.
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
// Number by number: "0.10.0" is newer than "0.4.2".
const older = (version, than) => version.localeCompare(than, 'en', { numeric: true }) < 0;

function paperclipDb(sql) {
  return {
    async read() {
      const [admin] = await sql`select user_id from instance_user_roles where role = 'instance_admin' order by created_at limit 1`;
      const [plugin] = await sql`select id, status, version from plugins where plugin_key = ${PLUGIN}`;
      return {
        owner: admin?.user_id,
        companies: (await sql`select id from companies where status <> 'archived' order by created_at`).map((c) => c.id),
        plugin,
        configs: await sql`select plugin_id, company_id, config_json from plugin_config`,
        connections: await sql`select id, company_id, transport, status, enabled, agent_instructions, config, credential_secret_refs
          from tool_connections where transport in ('mcp_remote', 'plugin') order by created_at`,
        secrets: await sql`select id, company_id, name, latest_version from company_secrets where deleted_at is null`,
        // The connections that give agents tools, through the list that "finish" keeps for each.
        allowed: (await sql`select e.connection_id from tool_profile_entries e join tool_profiles p on p.id = e.profile_id
          where e.effect = 'include' and p.profile_key = 'app:' || e.connection_id`).map((e) => e.connection_id),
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

// `every` is the pause between two looks and `cap` the longest wait after failures, in ms.
function setup({ db, url, token, port, file, log = console.log, every = 30000, cap = 300000, now = Date.now }) {
  url = String(url || '').replace(/\/+$/, '');
  // Switched off on purpose; a missing value is not that, and then nothing is changed.
  const off = url === 'off';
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

  // Each organization, and the plugin, waits by itself after a failure, so that one that keeps failing delays no other.
  const retry = new Map();
  const waiting = (group) => retry.get(group)?.at > now();
  const timesFailed = (group) => retry.get(group)?.times || 0;
  const pause = (times) => Math.min(cap, every * 2 ** (times - 1));
  function fail(group) {
    const times = timesFailed(group) + 1;
    retry.set(group, { times, at: now() + pause(times) });
  }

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
    if (!answer.ok) {
      const error = new Error(`${who}: ${method} ${new URL(address).pathname} -> ${answer.status} ${json?.error || JSON.stringify(json?.detail)}`);
      throw Object.assign(error, { status: answer.status });
    }
    return json;
  }
  // The long limit is for the plugin, which Paperclip downloads before it answers.
  const paperclip = (method, path, body) => call('Paperclip', `http://127.0.0.1:${port}/api${path}`, key, method, body, 180000);
  const hindsight = (method, path, body) => call('Hindsight', `${url}${path}`, token, method, body, 20000);

  // The bank is the one the plugin writes to with one memory per organization.
  const bank = (company) => encodeURIComponent(`paperclip::${company}`);
  const address = (company) => `${url}/mcp/${bank(company)}/`;

  // The connections that are, or were, to this organization's memory. They are remembered by id, so that one the owner
  // deleted is not made again and one that still points at the last address is found.
  const memories = (found, company) => found.connections.filter((c) => c.company_id === company && c.transport === 'mcp_remote'
    && (state.orgs[company]?.memory?.includes(c.id) || sameAddress(c.config?.url, address(company))));

  // What has to be known later, when it can no longer be seen.
  function remember(found) {
    const status = found.plugin?.status;
    // Seen once, also one a person installed: if it goes, its owner took it away.
    if (status && !['installed', 'uninstalled'].includes(status)) state.plugin = true;
    if (status === 'ready') delete state.pluginOff;
    for (const company of found.companies) {
      const org = state.orgs[company] ||= {};
      const known = memories(found, company);
      org.memory = [...new Set([...(org.memory || []), ...known.map((c) => c.id)])];
      if (known.some((c) => c.agent_instructions?.text === INSTRUCTION)) org.instruction = sha256(INSTRUCTION);
      // On again, or deleted: no longer ours to switch on.
      org.off = org.off?.filter((id) => !known.some((c) => c.id === id && (c.enabled || c.status === 'archived')));
    }
  }

  // Which organizations have the limit on Hindsight, asked once in a look. One that could not be asked is not here,
  // and nothing is made for it: its Hindsight does not answer or refuses the token.
  let limited = new Map();
  async function askLimits(found) {
    limited = new Map();
    if (!found.owner) return;
    await Promise.all(found.companies.filter((company) => !waiting(company)).map(async (company) => {
      try {
        const answer = await hindsight('GET', `/v1/default/banks/${bank(company)}/config`)
          .catch((error) => { if (error.status !== 404) throw error; });
        limited.set(company, String([...(answer?.overrides.mcp_enabled_tools || [])].sort()) === String(TOOLS));
      } catch (error) {
        say(`could not ask Hindsight about ${company}: ${reason(error)}`);
        fail(company);
      }
    }));
  }

  async function install(plugin) {
    // "installed" and not "ready": Paperclip stopped while installing, and it never loads such a plugin.
    if (plugin) await paperclip('DELETE', `/plugins/${plugin.id}?purge=true`);
    await paperclip('POST', '/plugins/install', PACKAGE);
  }

  // The mark comes first: a run that is killed afterwards still knows that the plugin has to be switched on again.
  async function disable(id) {
    state.pluginOff = true;
    save();
    await paperclip('POST', `/plugins/${id}/disable`, {});
  }
  const enable = (id) => paperclip('POST', `/plugins/${id}/enable`, {});

  // Paperclip stops the old version first and leaves it stopped when the upgrade fails, while it still calls it ready.
  // A version that asks for more rights waits, stopped too, until it is switched on.
  async function upgrade(id) {
    let status = 'ready';
    try {
      ({ status } = await paperclip('POST', `/plugins/${id}/upgrade`, { version: PACKAGE.version }));
    } finally {
      if (status === 'upgrade_pending') {
        await enable(id);
        say(`version ${PACKAGE.version} of the plugin waited for an approval and was switched on`);
      } else if (!(await paperclip('GET', `/plugins/${id}/dashboard`)).worker) {
        await disable(id);
        await enable(id);
      }
    }
  }

  // All that differs from what is wanted and can be repaired now; a step that waits for another one is not listed yet.
  function differences(found) {
    if (!found.owner || !found.companies.length) return [];
    const steps = [];
    const step = (group, id, repair) => steps.push({ group, id, repair });
    (off ? switchedOff : switchedOn)(found, step);
    return steps;
  }

  // Only what the setup knows as its own: nothing is deleted, and the plugin's settings stay.
  function switchedOff(found, step) {
    if (state.plugin && found.plugin?.status === 'ready') step('plugin', 'switch the plugin off', () => disable(found.plugin.id));
    for (const company of found.companies) {
      const org = state.orgs[company];
      for (const c of found.connections) {
        if (c.company_id !== company || !c.enabled || c.status === 'archived' || !org?.memory?.includes(c.id)) continue;
        step(company, `switch off the Memory connection ${c.id} of ${company}`, async () => {
          org.off = [...new Set([...(org.off || []), c.id])];
          save();
          await paperclip('PATCH', `/tool-connections/${c.id}`, { enabled: false });
        });
      }
    }
  }

  function switchedOn(found, step) {
    const status = found.plugin?.status;
    const plugin = status === 'uninstalled' ? null : found.plugin;
    if (status === 'installed' || (!found.plugin && !state.plugin)) step('plugin', 'install the plugin', () => install(plugin));
    else if (plugin) {
      // Switched off by the setup, or an upgrade to no more than this version that nobody switched on yet.
      if ((status === 'disabled' && state.pluginOff) || (status === 'upgrade_pending' && !older(PACKAGE.version, plugin.version))) {
        step('plugin', `switch the plugin ${plugin.version} on`, () => enable(plugin.id));
      }
      if (status === 'ready' && older(plugin.version, PACKAGE.version)) {
        step('plugin', `upgrade the plugin from ${plugin.version} to ${PACKAGE.version}`, () => upgrade(plugin.id));
      }
    }
    for (const company of found.companies) orgDifferences(found, company, status === 'installed' ? null : plugin, step);
  }

  function orgDifferences(found, company, plugin, add) {
    if (!limited.has(company)) return;
    const step = (id, repair) => add(company, id, repair);
    // First of all, so that no agent gets at a memory that offers more.
    if (!limited.get(company)) {
      step(`limit Hindsight to ${TOOLS.join(' and ')} for ${company}`, async () => {
        await hindsight('PATCH', `/v1/default/banks/${bank(company)}/config`, { updates: { mcp_enabled_tools: TOOLS } });
        limited.set(company, true);
      });
      return;
    }
    const org = state.orgs[company];
    const known = memories(found, company);
    const live = known.filter((c) => c.status !== 'archived');
    const memory = live.find((c) => c.status === 'active') || live[0];
    const config = found.configs.find((c) => c.company_id === company && c.plugin_id === plugin?.id)?.config_json;

    // A connection keeps its secret, Paperclip cannot give it another one; so that one is used, also by the plugin.
    const secrets = found.secrets.filter((s) => s.company_id === company);
    const byId = (id) => secrets.find((s) => s.id === id);
    const secretId = (connection) => connection?.credential_secret_refs?.[0]?.secretId;
    const secret = byId(secretId(memory)) || byId(org.secret) || secrets.find((s) => s.name === SECRET)
      || byId(config?.hindsightApiKeyRef?.secretId);
    // What a secret holds cannot be read: what was written last, and as which version, is remembered instead.
    const mark = (version) => `${version} ${sha256(token)}`;
    const written = (id, version) => { org.written = { ...org.written, [id]: mark(version) }; };
    if (!secret) {
      step(`store the token for ${company}`, async () => {
        const made = await paperclip('POST', `/companies/${company}/secrets`, { name: SECRET, value: token });
        org.secret = made.id;
        written(made.id, made.latestVersion);
      });
      return;
    }
    org.secret = secret.id;
    const stale = [...new Set([secret, ...live.map((c) => byId(secretId(c)))])]
      .filter((s) => s && org.written?.[s.id] !== mark(s.latest_version));
    for (const s of stale) {
      step(`store the token for ${company} in the secret ${s.id}`, async () => {
        written(s.id, (await paperclip('POST', `/secrets/${s.id}/rotate`, { value: token })).latestVersion);
      });
    }
    if (stale.length) return;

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
    if (!known.length) step(`connect Memory for ${company}`, () => connect(company, signIn));
    for (const c of live) {
      const change = (id, body) => step(id, () => paperclip('PATCH', `/tool-connections/${c.id}`, body));
      if (!secretId(c)) change(`give the connection ${c.id} the stored token for ${company}`, signIn);
      if (!sameAddress(c.config?.url, address(company))) {
        change(`point the connection ${c.id} at the new address for ${company}`, { config: { ...c.config, url: address(company) } });
      }
      // An instruction that is still the one written here is replaced by the starter's newer text.
      const text = c.agent_instructions?.text;
      if (text && text !== INSTRUCTION && sha256(text) === org.instruction) {
        change(`replace the instruction of the connection ${c.id} for ${company}`, { agentInstructions: { ...c.agent_instructions, text: INSTRUCTION } });
      }
      if (org.off?.includes(c.id) && !c.enabled) change(`switch the connection ${c.id} on again for ${company}`, { enabled: true });
    }

    // A draft is not finished. An active one that is switched off is left so: finishing would switch it on.
    const open = (c) => c.status === 'draft' || (c.status === 'active' && c.enabled);
    const finish = (connection, tools, extra) => paperclip('POST', `/companies/${company}/tools/apps/${connection.id}/finish`,
      { enabledCatalogEntryIds: tools, askFirstCatalogEntryIds: [], access: 'all_agents', ...extra });

    // Somebody pressed Connect on the plugin: its tools break agents, so it stays connected and gives none.
    for (const c of found.connections) {
      if (c.company_id !== company || c.transport !== 'plugin' || c.config?.sourceTemplateKey !== PLUGIN_APP) continue;
      if (open(c) && (c.status === 'draft' || found.allowed.includes(c.id))) {
        step(`take the plugin's tools away from the agents of ${company}`, () => finish(c, []));
      }
    }

    if (memory && secretId(memory) && open(memory) && (memory.status === 'draft' || org.finished !== memory.id)) {
      step(`open Memory to all agents of ${company}`, async () => {
        const { catalog } = await paperclip('POST', `/tool-connections/${memory.id}/catalog/refresh`, {});
        const tools = catalog.filter((entry) => TOOLS.includes(entry.toolName));
        if (tools.length !== TOOLS.length) throw new Error(`Hindsight does not offer ${TOOLS.join(' and ')}`);
        // An instruction that is already there is the owner's.
        const own = memory.agent_instructions?.text;
        await finish(memory, tools.map((entry) => entry.id), own ? {} : { agentInstructions: { enabled: true, text: INSTRUCTION } });
        org.finished = memory.id;
      });
    }
  }

  async function connect(company, signIn) {
    const create = (name) => paperclip('POST', `/companies/${company}/tools/connections`,
      { name, transport: 'mcp_remote', authKind: 'api_key', config: { url: address(company) }, ...signIn });
    // The owner may already have something of their own under that name.
    const { id } = await create('Memory').catch((error) => {
      if (error.status !== 409) throw error;
      return create('Memory (Hindsight)');
    });
    state.orgs[company].memory.push(id);
  }

  async function look() {
    const found = await db.read();
    if (!off) remember(found);
    save();
    return found;
  }

  // What can be repaired now, those that have not failed before first.
  const due = (found) => differences(found).filter((s) => !waiting(s.group))
    .sort((a, b) => timesFailed(a.group) - timesFailed(b.group));

  // Each step is tried once in a run, and what is there is read again after each.
  async function run(found) {
    keyMayBeLeft = true;
    key = `pcp_board_${crypto.randomBytes(24).toString('hex')}`;
    await db.addKey(found.owner, sha256(key));
    try {
      const tried = new Set();
      const failed = new Set();
      let next;
      while ((next = due(found).find((s) => !tried.has(s.id)))) {
        tried.add(next.id);
        try {
          await next.repair();
          say(`done: ${next.id}`);
        } catch (error) {
          say(`could not ${next.id}: ${reason(error)}`);
          failed.add(next.group);
        }
        found = await look();
      }
      // What is still different after being tried counts as a failure too.
      for (const s of due(found)) failed.add(s.group);
      failed.forEach(fail);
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
      if (!off && (!url || !token)) {
        const missing = [!url && 'PAPERCLIP_MEMORY_URL', !token && 'PAPERCLIP_MEMORY_TOKEN'].filter(Boolean);
        if (!idle) say(`${missing.join(' and ')} ${missing.length > 1 ? 'are' : 'is'} missing: nothing is changed`);
        idle = true;
        return every;
      }
      if (off && !idle) say('the address is "off"');
      idle = off;
      // Taken now: a long run must not make a wait that ends during it look like one that is over.
      const over = [...retry].filter(([group]) => !waiting(group));
      const found = await look();
      if (!off) await askLimits(found);
      if (due(found).length) await run(found);
      // A wait that was over and was not followed by a new failure is forgotten.
      for (const [group, entry] of over) if (retry.get(group) === entry) retry.delete(group);
      save();
      failures = 0;
      return every;
    } catch (error) {
      say(reason(error));
    }
    failures += 1;
    return pause(failures);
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
