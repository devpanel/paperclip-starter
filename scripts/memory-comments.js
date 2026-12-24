'use strict';
// Stores the comments the plugin would have stored and did not: those from before the setup and those whose save
// failed. A file of its own because it is a second job beside the setup: it takes its turns between the looks, needs
// no key of Paperclip and writes only to Hindsight.
const crypto = require('crypto');

const NEWEST = 200;
// Younger comments are left to the plugin, which may not have sent them yet.
const SETTLE = 60000;
// Between two tries of a comment that keeps failing alone: every try can cost AI.
const ALONE = 3600000;
const START = new Date(0).toISOString();
// Hindsight's own word that the content is at fault, also wrapped in its other errors; anything else may be anybody's.
const REFUSED = /ProviderContentPolicyError/;

// `state` is the setup's file, kept here: per organization the times its comments were switched off, and per address
// the mark up to which they were looked at, those still to do, and those that failed: how often, the last save of
// another comment seen then, whether one followed, and when to try again.
function commentStore({ db, url, hindsight, state, save, say, reason, isAiKey, saveEnded, backoff, every, now }) {
  const here = crypto.createHash('sha256').update(url).digest('hex');
  const of = (company) => ((state.orgs[company].comments ||= {})[here] ||= { upto: START, queue: [], failed: {} });
  // The organizations whose comments are stored now, each with the plugin's settings.
  let open = new Map();
  let current = null;
  const waits = new Map();

  // Which comments the plugin takes, and where it puts them: as in its worker.ts and bank.ts.
  const wanted = (comment, { enabledAgentIds: only }) => !only?.length || only.includes(comment.agent_id);
  const bankOf = (company, { bankId, dynamicBankId }) => `/v1/default/banks/${encodeURIComponent(
    bankId?.trim() && dynamicBankId !== true ? bankId.trim() : `paperclip::${company}`)}`;

  // Keeps the times during which the owner had it switched off: what was written then is never stored. A time begins
  // when it was last seen on, so it errs on the side of storing less.
  function note(found, silenced) {
    for (const company of found.companies) {
      const org = state.orgs[company] ||= {};
      const last = org.silent?.at(-1);
      const going = last && !last[1];
      if (silenced(company)) {
        if (!going) (org.silent ||= []).push([org.heard || START, null]);
      } else {
        if (going) last[1] = found.at;
        org.heard = found.at;
      }
    }
  }
  const writtenWhileOff = (company, at) => state.orgs[company].silent
    ?.some(([from, to]) => at > Date.parse(from) && (!to || at <= Date.parse(to)));

  // `stores` says where to store now. At a check, what was written since the mark is queued and the mark moves.
  async function see(found, stores, check) {
    open = stores;
    if (!check) return;
    await Promise.all([...open].map(([company, config]) => seeSaves(company, config)));
    const upto = new Date(Date.parse(found.at) - SETTLE).toISOString();
    for (const [company, config] of open) {
      const mark = of(company);
      if (upto <= mark.upto) continue;
      // Oldest first, so that Hindsight learns things in the order they were said.
      const since = (await db.comments(company, mark.upto, upto))
        .filter((c) => wanted(c, config) && !writtenWhileOff(company, c.created_at.getTime()))
        .slice(0, NEWEST).map((c) => c.id).reverse();
      mark.queue = [...mark.queue.filter((id) => !since.includes(id)), ...since].slice(-NEWEST);
      mark.upto = upto;
    }
    save();
  }

  // The newest completed save of another comment in the memory, the plugin's among them: Hindsight names the comment
  // as the document's id. '' when there is none.
  async function lastSaved(bank, id) {
    const answer = await hindsight('GET', `${bank}/operations?status=completed&limit=100`)
      .catch((error) => { if (error.status !== 404) throw error; });
    for (const { id: operation, document_id: other } of answer?.operations || []) {
      // Not a comment, such as what an agent keeps itself; the database refuses an id of another shape.
      if (other && other !== id && await db.comment(other).catch(() => null)) return operation;
    }
    return '';
  }

  // At a check: has another comment been saved since one that failed was first tried?
  async function seeSaves(company, config) {
    try {
      for (const [id, count] of Object.entries(of(company).failed)) {
        const last = await lastSaved(bankOf(company, config), id);
        if (last && count.seen !== undefined && last !== count.seen) another(count);
        count.seen = last;
      }
    } catch (error) {
      say(`could not ask Hindsight about the saves of ${company}: ${reason(error)}`);
    }
  }
  // A save of the organization succeeded, so trying again is worth it.
  function another(count) {
    count.others = true;
    delete count.next;
  }

  function drop(company, id) {
    const mark = of(company);
    mark.queue = mark.queue.filter((other) => other !== id);
    delete mark.failed[id];
  }
  function toTheEnd(company, id) {
    const mark = of(company);
    if (mark.queue.includes(id)) mark.queue = [...mark.queue.filter((other) => other !== id), id];
  }
  function hold(company) {
    const times = (waits.get(company)?.times || 0) + 1;
    waits.set(company, { times, at: now() + backoff(times) });
  }

  // `whose` the failure is. 'refused': the comment's, by Hindsight's own word. 'everyone': it would meet every comment
  // alike, as a refused AI key or token does. 'nobody': no answer. 'unknown': anything else; it counts against the
  // comment but leaves it out only when another was saved since it first failed, so what fails for all empties nothing.
  // `seen` is the last save of another comment before this one was first sent.
  function failed(company, id, why, whose, seen) {
    const mark = of(company);
    let out = whose === 'refused';
    if (whose === 'unknown') {
      const count = mark.failed[id] ||= { times: 0, others: false, seen };
      count.times += 1;
      out = count.times >= 3 && count.others;
      if (count.times >= 3) count.next = now() + ALONE;
    } else {
      // What meets every comment alike keeps the short waits.
      delete mark.failed[id]?.next;
    }
    if (out) {
      drop(company, id);
      say(`left out comment ${id} of ${company}, Hindsight refuses it (${why}), ${mark.queue.length} left`);
      return;
    }
    // So that one comment does not stand in the way of the others.
    if (whose !== 'everyone') toTheEnd(company, id);
    hold(company);
    say(`could not store comment ${id} of ${company}: ${why}, ${mark.queue.length} left`);
  }
  // Never Hindsight's text for an answer to a save: it can quote the comment.
  // Before the save was sent nothing cost AI and nothing was said about the comment.
  function broke({ company, id, seen, sent }, { status, message, cause }) {
    if (!status) return failed(company, id, reason({ message, cause }), 'nobody');
    const whose = status === 401 || status === 403 ? 'everyone' : sent ? 'unknown' : 'nobody';
    failed(company, id, `Hindsight answered ${status}`, whose, seen);
  }

  // The documents Hindsight is working on, the plugin's saves among them.
  async function saving(bank) {
    const lists = await Promise.all(['pending', 'processing']
      // 404: a memory nothing was ever saved in.
      .map((status) => hindsight('GET', `${bank}/operations?status=${status}&limit=100`)
        .catch((error) => { if (error.status !== 404) throw error; })));
    return new Set(lists.flatMap((list) => list?.operations.map((operation) => operation.document_id) || []));
  }

  // Sends the next comment, if it is still to be stored.
  async function send(next) {
    const { company, id } = next;
    const config = open.get(company);
    const comment = await db.comment(id);
    if (!comment || !wanted(comment, config)) {
      drop(company, id);
      return 0;
    }
    const bank = bankOf(company, config);
    // Asked before the document: a save that ends in between is then found as a document.
    if ((await saving(bank)).has(id)) {
      toTheEnd(company, id);
      return 5000;
    }
    const there = await hindsight('GET', `${bank}/documents/${encodeURIComponent(id)}`)
      .catch((error) => { if (error.status !== 404) throw error; });
    if (there) {
      drop(company, id);
      return 0;
    }
    if (!of(company).failed[id]) next.seen = await lastSaved(bank, id);
    const metadata = { agentId: comment.agent_id, companyId: company, issueId: comment.issue_id, commentId: id };
    next.sent = true;
    const { operation_id: operation } = await hindsight('POST', `${bank}/memories`,
      { items: [{ content: comment.body, context: 'paperclip', document_id: id, metadata }], async: true });
    current = { ...next, bank, operation };
    return 1000;
  }

  // Asks how the save that was sent ended.
  async function follow() {
    const { company, id, bank, operation, seen } = current;
    const answer = await hindsight('GET', `${bank}/operations/${operation}`);
    if (answer.status === 'pending' || answer.status === 'processing') return 1000;
    current = null;
    saveEnded(company, answer);
    const mark = of(company);
    if (answer.status === 'completed') {
      waits.delete(company);
      drop(company, id);
      Object.values(mark.failed).forEach(another);
      say(`stored an earlier comment of ${company}, ${mark.queue.length} left`);
      return 0;
    }
    const error = String(answer.error_message);
    // The kind of the error only, for the same reason.
    const refused = REFUSED.test(error);
    const why = refused ? 'ProviderContentPolicyError' : /^\w*/.exec(answer.error_message || answer.status)[0];
    failed(company, id, why, refused ? 'refused' : isAiKey(error) ? 'everyone' : 'unknown', seen);
    return 1000;
  }

  // The next of an organization whose own wait is over.
  const ready = (company) => of(company).queue.find((id) => !(of(company).failed[id]?.next > now()));

  // One step, one comment at a time for all organizations. Returns how long to wait until the next one.
  async function step() {
    let next = current;
    try {
      if (!next) {
        const company = [...open.keys()].find((c) => ready(c) && !(waits.get(c)?.at > now()));
        if (!company) return every;
        next = { company, id: ready(company) };
        return await send(next);
      }
      return await follow();
    } catch (error) {
      // A save that was sent is found again by its document.
      current = null;
      if (next) broke(next, error);
      else say(reason(error));
      return 1000;
    } finally {
      save();
    }
  }

  return { note, see, step };
}

module.exports = { commentStore };
