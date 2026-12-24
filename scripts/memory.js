'use strict';
// Gives every organization of this Paperclip a memory in Hindsight, with nothing for its owner to set up. It compares
// what is there with what is wanted and repairs the difference, so a first start, a restart, a stop halfway and a new
// organization all go the same way. What the owner is free to change is left as found; spec "What the setup owns"
// says which that is. Paperclip is changed through its API, with a key of the owner that lives only while something
// is being repaired or checked; of its tables only that of those keys is written, the others are only read. The state
// it finds goes to the file, for front.js. Comments the plugin did not store are stored by memory-comments.js, which
// this runs beside the looks.
const crypto = require('crypto');
const fs = require('fs');
const { STATE, CHECK_EVERY, values } = require('./memory-state.js');
const { commentStore, failure } = require('./memory-comments.js');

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
// What a failure says about the state. None: Paperclip did not answer at all, which is not a refusal.
const blame = ({ who, status }) => {
  if (who === 'Hindsight') return status === 401 || status === 403 ? STATE.token : STATE.unreachable;
  return status && STATE.refused;
};
// Keys and addresses in what Paperclip or Hindsight answered.
const PRIVATE = /pcp_[a-z]+_[0-9a-f]+|\bsk-[\w*-]+|\bBearer \S+|\b[a-z][\w+.-]*:\/\/[^\s"')]+|\b\d{1,3}(\.\d{1,3}){3}(:\d+)?\b/gi;

function paperclipDb(sql) {
  return {
    async read() {
      const [admin] = await sql`select user_id from instance_user_roles where role = 'instance_admin' order by created_at limit 1`;
      const [plugin] = await sql`select id, status, version from plugins where plugin_key = ${PLUGIN}`;
      const [{ at }] = await sql`select now() as at`;
      return {
        // The database's clock: the one comments are dated by.
        at: at.toISOString(),
        owner: admin?.user_id,
        companies: (await sql`select id from companies where status <> 'archived' order by created_at`).map((c) => c.id),
        plugin,
        configs: await sql`select plugin_id, company_id, config_json from plugin_config`,
        connections: await sql`select id, company_id, transport, status, enabled, health_status, agent_instructions, config, credential_secret_refs
          from tool_connections where transport in ('mcp_remote', 'plugin') order by created_at`,
        secrets: await sql`select id, company_id, name, latest_version, status from company_secrets where deleted_at is null`,
        // The connections that give agents tools, through the list that "finish" keeps for each.
        allowed: (await sql`select e.connection_id from tool_profile_entries e join tool_profiles p on p.id = e.profile_id
          where e.effect = 'include' and p.profile_key = 'app:' || e.connection_id`).map((e) => e.connection_id),
      };
    },
    // Those the plugin stores: by the agent who wrote it, else the one the task is given to; never a notice Paperclip
    // writes itself, of which no event reaches the plugin. Newest first.
    comments: (company, since, upto) => sql`select c.id, c.created_at, coalesce(c.author_agent_id, i.assignee_agent_id) as agent_id
      from issue_comments c join issues i on i.id = c.issue_id
      where c.company_id = ${company} and c.created_at > ${since} and c.created_at <= ${upto} and c.deleted_at is null
      and c.author_type is distinct from 'system' and c.body ~ '[^[:space:]]' and coalesce(c.author_agent_id, i.assignee_agent_id) is not null
      order by c.created_at desc`,
    comment: async (id) => (await sql`select c.id, c.issue_id, c.body, coalesce(c.author_agent_id, i.assignee_agent_id) as agent_id
      from issue_comments c join issues i on i.id = c.issue_id where c.id = ${id} and c.deleted_at is null`)[0],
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
  ({ url, token } = values(url, token));
  url = url.replace(/\/+$/, '');
  // Switched off on purpose; a missing value is not that, and then nothing is changed.
  const off = url === 'off';
  // Whether there is, or was, a memory: an app that never had one gets no file.
  const kept = fs.existsSync(file) || (!off && Boolean(url || token));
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

  // What the last check found wrong, by organization or "plugin".
  const wrong = new Map();
  let checkedAt = -Infinity;
  const checkDue = () => now() - checkedAt >= CHECK_EVERY;
  // Paperclip did not answer the last look at the plugin, as when it is still starting: the next look tries again.
  let unseen = false;

  // Each organization, and the plugin, waits by itself after a failure, so that one that keeps failing delays no other.
  const retry = new Map();
  const waiting = (group) => retry.get(group)?.at > now();
  const timesFailed = (group) => retry.get(group)?.times || 0;
  const pause = (times) => Math.min(cap, every * 2 ** (times - 1));
  function fail(group, why) {
    const times = timesFailed(group) + 1;
    retry.set(group, { times, why, at: now() + pause(times) });
  }

  // Errors quote what Paperclip and Hindsight answered, and those words may hold what they were given.
  const say = (line) => log(`[starter] memory: ${(token ? line.split(token).join('***') : line).replace(PRIVATE, '***')}`);
  const reason = (error) => [error.message, error.cause?.code].filter(Boolean).join(' ');

  async function call(who, address, bearer, method, body, limit) {
    const answer = await fetch(address, {
      method,
      headers: { authorization: `Bearer ${bearer}`, 'content-type': 'application/json' },
      body: body && JSON.stringify(body),
      signal: AbortSignal.timeout(limit),
    }).catch((error) => { throw Object.assign(error, { who }); });
    const json = await answer.json().catch(() => null);
    if (!answer.ok) {
      const error = new Error(`${who}: ${method} ${new URL(address).pathname} -> ${answer.status} ${json?.error || JSON.stringify(json?.detail)}`);
      throw Object.assign(error, { who, status: answer.status });
    }
    return json;
  }
  // The long limit is for the plugin, which Paperclip downloads before it answers: 3 minutes for that, and 20 s for
  // Hindsight, are chosen, not measured.
  const paperclip = (method, path, body) => call('Paperclip', `http://127.0.0.1:${port}/api${path}`, key, method, body, 180000);
  const hindsight = (method, path, body) => call('Hindsight', `${url}${path}`, token, method, body, 20000);

  // The bank is the one the plugin writes to with one memory per organization.
  const bank = (company) => encodeURIComponent(`paperclip::${company}`);
  const address = (company) => `${url}/mcp/${bank(company)}/`;

  const comments = commentStore({
    db, url, hindsight, state, save, say, reason, saveEnded, every, now, backoff: pause,
  });
  const configOf = (found, company) => found.configs
    .find((c) => c.company_id === company && c.plugin_id === found.plugin?.id)?.config_json;
  // Uninstalled or switched off by the owner, the plugin is not a failure.
  const pluginLeft = ({ plugin }) => (plugin
    ? plugin.status === 'uninstalled' || (plugin.status === 'disabled' && !state.pluginOff) : state.plugin);
  // Whether comments written now are to be kept out of Memory.
  const silenced = (found, company) => Boolean(off || pluginLeft(found) || switchedOffByOwner(found, company)
    || state.orgs[company].off?.length || configOf(found, company)?.autoRetain === false);

  // Where comments are stored now: the organizations whose memory is on, with the plugin's settings.
  const storing = (found) => new Map(found.companies.filter((company) => !silenced(found, company) && limited.get(company)
      && found.plugin?.status === 'ready' && configOf(found, company)?.hindsightApiUrl === url
      && memories(found, company).some((c) => c.status === 'active' && c.enabled))
    .map((company) => [company, configOf(found, company)]));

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
        fail(company, blame(error));
      }
    }));
  }

  async function install(plugin) {
    // "installed" and not "ready": Paperclip stopped while installing, and it never loads such a plugin.
    if (plugin) await paperclip('DELETE', `/plugins/${plugin.id}?purge=true`);
    await paperclip('POST', '/plugins/install', PACKAGE);
  }

  // The mark comes first: a run that is killed afterwards still knows that the plugin has to be switched on again.
  // When Paperclip answers that it did not, the mark goes, or it would undo an owner's own switch-off.
  async function disable(id) {
    state.pluginOff = true;
    save();
    await paperclip('POST', `/plugins/${id}/disable`, {}).catch(async (error) => {
      if (error.status && (await db.read()).plugin?.status !== 'disabled') delete state.pluginOff;
      save();
      throw error;
    });
  }
  const enable = (id) => paperclip('POST', `/plugins/${id}/enable`, {});
  // Paperclip's status does not say whether the plugin's process is there.
  const running = async (id) => ['running', 'starting']
    .includes((await paperclip('GET', `/plugins/${id}/dashboard`)).worker?.status);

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
      } else if (!(await running(id))) {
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
    const config = plugin ? configOf(found, company) : undefined;

    // A connection keeps its secret, Paperclip cannot give it another one; so that one is used, also by the plugin.
    const secrets = found.secrets.filter((s) => s.company_id === company);
    const byId = (id) => secrets.find((s) => s.id === id);
    const secretId = (connection) => connection?.credential_secret_refs?.[0]?.secretId;
    const secret = byId(secretId(memory)) || byId(org.secret) || secrets.find((s) => s.name === SECRET)
      || byId(config?.hindsightApiKeyRef?.secretId);
    // What a secret holds cannot be read: what was written last, and as which version, is remembered instead. The token
    // is in that mark under a random value, so that the mark is of no use elsewhere. That value is in the same file:
    // whoever reads the file can try tokens against the mark, which only a long random token withstands.
    const mark = (version) => {
      state.salt ||= crypto.randomBytes(32).toString('hex');
      return `${version} ${crypto.createHmac('sha256', state.salt).update(token).digest('hex')}`;
    };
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
    const used = [...new Set([secret, ...live.map((c) => byId(secretId(c)))])].filter(Boolean);
    // Paperclip refuses to delete a secret that a connection signs in with, but lets its owner disable or archive it,
    // and then no agent gets at the memory.
    const shut = used.filter((s) => s.status !== 'active');
    for (const s of shut) {
      step(`switch the secret ${s.id} of ${company} on again`, () => paperclip('PATCH', `/secrets/${s.id}`, { status: 'active' }));
    }
    if (shut.length) return;
    const stale = used.filter((s) => org.written?.[s.id] !== mark(s.latest_version));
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
      // Paperclip offers agents a connection only while it has it as healthy, which one failed call ends. It looks
      // again by itself after 15 minutes (its catalog/health-schedule.js); it is asked to look now.
      if (c.status === 'active' && c.enabled && !['ok', 'healthy'].includes(c.health_status)) {
        step(`have Paperclip check the connection ${c.id} of ${company} again`, () => paperclip('POST', `/tool-connections/${c.id}/health-check`, {}));
      }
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
    if (kept) comments.note(found, (company) => silenced(found, company));
    save();
    return found;
  }

  // What can be repaired now, those that have not failed before first.
  const due = (found) => differences(found).filter((s) => !waiting(s.group))
    .sort((a, b) => timesFailed(a.group) - timesFailed(b.group));

  // Each step is tried once in a run, and what is there is read again after each.
  async function repair(found) {
    const tried = new Set();
    const failed = new Map();
    let next;
    while ((next = due(found).find((s) => !tried.has(s.id)))) {
      tried.add(next.id);
      try {
        await next.repair();
        say(`done: ${next.id}`);
      } catch (error) {
        say(`could not ${next.id}: ${reason(error)}`);
        failed.set(next.group, blame(error));
      }
      found = await look();
    }
    // What is still different after being tried counts as a failure too.
    for (const s of due(found)) if (!failed.has(s.group)) failed.set(s.group, undefined);
    failed.forEach((why, group) => fail(group, why));
    return found;
  }

  // A plugin that should have a process: one the owner switched off or uninstalled should not.
  const toCheck = (found) => !off && found.owner && found.companies.length && ['ready', 'error'].includes(found.plugin?.status);

  // Without a process it is switched off and on; only when that does not help is it said.
  async function checkPlugin({ id, status }) {
    unseen = false;
    try {
      if (await running(id)) return wrong.delete('plugin');
      wrong.set('plugin', STATE.plugin);
      say('the plugin has no process: switching it off and on');
      // One that Paperclip marked as broken can only be switched on.
      if (status === 'ready') await disable(id);
      await enable(id);
      if (await running(id)) wrong.delete('plugin');
    } catch (error) {
      say(`could not check the plugin: ${reason(error)}`);
      // Switching on a plugin whose process will not start is answered like a refusal, and leaves it as broken.
      const why = blame(error) && (await db.read()).plugin?.status === 'error' ? STATE.plugin : blame(error);
      if (why) wrong.set('plugin', why);
      else unseen = true;
    }
  }

  // A run uses a key of the owner, which is gone when the run ends.
  async function run(found, check) {
    keyMayBeLeft = true;
    key = `pcp_board_${crypto.randomBytes(24).toString('hex')}`;
    await db.addKey(found.owner, sha256(key));
    try {
      found = await repair(found);
      // Read again: the owner may have switched the plugin off since the look.
      if (check && toCheck(found = await look())) await checkPlugin(found.plugin);
      return found;
    } finally {
      await db.removeKeys();
      keyMayBeLeft = false;
    }
  }

  function saveEnded(company, operation) {
    if (operation.status === 'completed') return wrong.delete(company);
    // Cancelled, or no longer known: that says nothing about saving.
    if (operation.status !== 'failed') return;
    // No comment goes into the log, and Hindsight's words can quote one: the kind and words of our own are enough.
    const { aiKey, words } = failure(operation.error_message);
    const why = aiKey ? STATE.aiKey : STATE.save;
    if (wrong.get(company) !== why) say(`the last save of ${company} failed: ${words}`);
    wrong.set(company, why);
  }

  // How the last save ended. A failed one leaves no document, so only this list shows it. Its newest 100 are asked for:
  // chosen, not measured.
  async function checkSaves(company) {
    try {
      const { operations } = await hindsight('GET', `/v1/default/banks/${bank(company)}/operations?type=retain&limit=100`);
      comments.saved(company, operations);
      // Newest first. One that still waits or runs says nothing yet.
      const last = operations.find((o) => o.task_type === 'retain' && ['completed', 'failed'].includes(o.status));
      // Nothing has ended: a failed save found before still stands.
      if (!last && [STATE.aiKey, STATE.save].includes(wrong.get(company))) return;
      if (!last) return wrong.delete(company);
      saveEnded(company, last);
    } catch (error) {
      say(`could not ask Hindsight about the saves of ${company}: ${reason(error)}`);
      wrong.set(company, blame(error));
    }
  }

  function switchedOffByOwner(found, company) {
    const known = memories(found, company);
    const byOwner = (c) => c.status === 'archived'
      || (c.status === 'active' && !c.enabled && !state.orgs[company].off?.includes(c.id));
    return known.length > 0 && known.every(byOwner);
  }

  // The state, from what was found now, by the last check and by the tries that are waiting.
  function reading(found) {
    if (off) return STATE.off;
    const counted = found.companies.filter((company) => !switchedOffByOwner(found, company));
    if (found.owner && found.companies.length && !counted.length) return STATE.off;
    const groups = new Set(pluginLeft(found) ? counted : [...counted, 'plugin']);
    const reasons = new Set();
    for (const [group, { why }] of retry) if (groups.has(group)) reasons.add(why || STATE.settingUp);
    for (const [group, why] of wrong) if (groups.has(group)) reasons.add(why);
    if (differences(found).some((s) => groups.has(s.group))) reasons.add(STATE.settingUp);
    return Object.values(STATE).find((s) => reasons.has(s)) || (found.owner && counted.length ? STATE.on : STATE.waiting);
  }

  // `checked` moves the time that is reported; a state that changes between two checks keeps it.
  function publish(memory, checked) {
    if (!kept) return;
    state.memory = memory;
    if (checked) state.checkedAt = new Date(now()).toISOString();
    save();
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
        if (checkDue()) {
          checkedAt = now();
          publish(STATE.missing, true);
        }
        // Memory goes on without the values, so what its owner switches off meanwhile is still noted. Nothing else is:
        // what a person made by hand is not to be taken for the setup's own.
        if (kept) {
          const found = await db.read();
          comments.note(found, (company) => silenced(found, company));
          save();
        }
        return every;
      }
      if (off && !idle) say('the address is "off"');
      idle = off;
      // Taken now: a long run must not make a wait that ends during it look like one that is over.
      const over = [...retry].filter(([group]) => !waiting(group));
      let found = await look();
      if (!off) await askLimits(found);
      const repairs = due(found).length > 0;
      // What is repaired is checked at once, so that a new organization is "on" without waiting.
      const check = repairs || checkDue();
      // A run can take minutes: what it is about to repair is said first.
      if (repairs) publish(reading(found), true);
      const see = check || unseen;
      if (repairs || (see && toCheck(found))) found = await run(found, see);
      if (check) {
        await Promise.all(found.companies.filter((company) => limited.get(company)).map(checkSaves));
        checkedAt = now();
      }
      await comments.see(found, storing(found), check);
      // A wait that was over and was not followed by a new failure is forgotten.
      for (const [group, entry] of over) if (retry.get(group) === entry) retry.delete(group);
      publish(reading(found), check);
      failures = 0;
      return every;
    } catch (error) {
      say(reason(error));
    }
    failures += 1;
    return pause(failures);
  }

  return { tick, store: comments.step };
}

async function main() {
  const postgres = require('postgres');
  const sql = postgres(process.env.DATABASE_URL, { max: 1, connect_timeout: 10 });
  const { tick, store } = setup({
    db: paperclipDb(sql),
    url: process.env.PAPERCLIP_MEMORY_URL,
    token: process.env.PAPERCLIP_MEMORY_TOKEN,
    port: process.env.PAPERCLIP_PORT,
    file: '.memory.json',
  });
  const repeat = async (step) => {
    for (;;) {
      const pause = await step();
      await new Promise((ok) => setTimeout(ok, pause));
    }
  };
  // Side by side, so that storing many comments keeps no new organization waiting.
  repeat(tick);
  repeat(store);
}

if (require.main === module) main();

module.exports = { setup, paperclipDb, INSTRUCTION };
