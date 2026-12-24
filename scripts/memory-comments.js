'use strict';
// Stores the comments the plugin would have stored and did not: those from before the setup and those whose save
// failed. A file of its own because it is a second job beside the setup: it takes its turns between the looks, needs
// no key of Paperclip and writes only to Hindsight.
const crypto = require('crypto');

const NEWEST = 200;
// Younger comments are left to the plugin, which may not have sent them yet. A minute is chosen, not measured.
const SETTLE = 60000;
// Between two tries of a comment that keeps failing alone: every try can cost AI. An hour is chosen, not measured.
const ALONE = 3600000;
const START = new Date(0).toISOString();
// Hindsight 1.3.1 keeps a failed save as its kind and then words that can quote the comment (worker/exceptions.py and
// engine/retain/fact_extraction.py; a refused and a used-up AI key also seen in its table, 2026-12-24). So the shapes
// are matched from the start only, where no comment's words can be, and none of the words is passed on.
const FIRST = String.raw`RuntimeError: Fact extraction failed: \d+/\d+ chunks failed\. First failures: chunk \d+: `;
// The content's own fault, by Hindsight's word; anything else may be anybody's.
const REFUSED = new RegExp(`^(?:${FIRST})?ProviderContentPolicyError\\b`);
const AUTH = /^ProviderAuthError\b/;
// A used-up key: a gateway answers with other codes than a refusal, which Hindsight wraps in an error of no particular
// kind, its body written the way Python writes it.
const SPENT = new RegExp(`^${FIRST}\\w+: Error code: (?:400|422|429) - `
  + String.raw`\{'error': \{'message': (?:['"]Budget has been exceeded|(?:'(?:[^'\\]|\\.)*'|"(?:[^"\\]|\\.)*"), 'type': 'budget_exceeded')`);

// What a failed save says, and the words for the log.
function failure(message) {
  const error = String(message);
  const refused = REFUSED.test(error);
  const spent = SPENT.test(error);
  const kind = /^\w*(?:Error|Exception|Timeout)(?=:|$)/.exec(error)?.[0] || 'an error of no known kind';
  let words = refused ? 'ProviderContentPolicyError' : kind;
  if (spent) words = `${kind}, the limit of the AI key is used up`;
  return { refused, aiKey: AUTH.test(error) || spent, words };
}

// `state` is the setup's file, kept here: per organization the times its comments were switched off, and per address
// the mark up to which they were looked at, those still to do, and those that failed: how often, when first, whether a
// save succeeded since, and when to try again.
function commentStore({ db, url, hindsight, state, save, say, reason, saveEnded, backoff, every, now }) {
  const here = crypto.createHash('sha256').update(url).digest('hex');
  const of = (company) => ((state.orgs[company].comments ||= {})[here] ||= { upto: START, queue: [], failed: {} });
  // The organizations whose comments are stored now, each with the plugin's settings.
  let open = new Map();
  let current = null;
  const waits = new Map();
  // Comments Hindsight was working on when last looked at, and until when they are not looked at again.
  const busy = new Map();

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
    const upto = new Date(Date.parse(found.at) - SETTLE).toISOString();
    for (const [company, config] of open) {
      const mark = of(company);
      if (upto <= mark.upto) continue;
      // The newest are counted up to now, those still too young to queue among them: else older ones would take their
      // places. Oldest first, so that Hindsight learns things in the order they were said.
      const since = (await db.comments(company, mark.upto, found.at))
        .filter((c) => wanted(c, config) && !writtenWhileOff(company, c.created_at.getTime()))
        .slice(0, NEWEST).filter((c) => c.created_at.getTime() <= Date.parse(upto)).map((c) => c.id).reverse();
      mark.queue = [...mark.queue.filter((id) => !since.includes(id)), ...since].slice(-NEWEST);
      mark.upto = upto;
    }
    save();
  }

  // A save succeeded, so trying again is worth it.
  function another(count) {
    count.others = true;
    delete count.next;
  }
  // At a check, with the memory's operations, newest first: has a save succeeded since one of those that failed was
  // first tried? Both times are Hindsight's. A refused request has no operation and so no time: for it, what has
  // succeeded by the first check after it does not count.
  function saved(company, operations) {
    const newest = operations.find((o) => o.task_type === 'retain' && o.status === 'completed')?.created_at || '';
    for (const count of Object.values(of(company).failed)) {
      if (count.at === undefined) count.at = newest;
      else if (newest > count.at) another(count);
    }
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
  // `at` is the time of the save that failed, when there is one.
  function failed(company, id, why, whose, at) {
    const mark = of(company);
    let out = whose === 'refused';
    if (whose === 'unknown') {
      const count = mark.failed[id] ||= { times: 0, others: false, at };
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
  function broke({ company, id, sent }, { status, message, cause }) {
    if (!status) return failed(company, id, reason({ message, cause }), 'nobody');
    const whose = status === 401 || status === 403 ? 'everyone' : sent ? 'unknown' : 'nobody';
    failed(company, id, `Hindsight answered ${status}`, whose);
  }

  // The documents Hindsight is working on, the plugin's saves among them: at most 100 of each kind, chosen, not measured.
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
      // Its save may take minutes: the others go meanwhile, those of other organizations too. 5 s is chosen, not
      // measured.
      busy.set(id, now() + 5000);
      return 0;
    }
    const there = await hindsight('GET', `${bank}/documents/${encodeURIComponent(id)}`)
      .catch((error) => { if (error.status !== 404) throw error; });
    if (there) {
      drop(company, id);
      return 0;
    }
    const metadata = { agentId: comment.agent_id, companyId: company, issueId: comment.issue_id, commentId: id };
    next.sent = true;
    const { operation_id: operation } = await hindsight('POST', `${bank}/memories`,
      { items: [{ content: comment.body, context: 'paperclip', document_id: id, metadata }], async: true });
    current = { ...next, bank, operation };
    // A second between two questions about a save, and before the next step after a failure: chosen, not measured.
    return 1000;
  }

  // Asks how the save that was sent ended.
  async function follow() {
    const { company, id, bank, operation } = current;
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
    const { refused, aiKey, words } = failure(answer.error_message);
    // Without a message there is only the status, as for one Hindsight no longer knows.
    failed(company, id, answer.error_message ? words : answer.status, refused ? 'refused' : aiKey ? 'everyone' : 'unknown', answer.created_at);
    return 1000;
  }

  // The next of an organization whose own wait is over.
  const ready = (company) => of(company).queue.find((id) => !(of(company).failed[id]?.next > now() || busy.get(id) > now()));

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

  return { note, see, step, saved };
}

module.exports = { commentStore, failure };
