# Paperclip starter for DevPanel

Runs [Paperclip](https://github.com/paperclipai/paperclip) as a DevPanel Node.js app. From creating the app to being its owner takes about 5 to 15 minutes, most of it waiting.

## Set it up

1. **Create a project** in DevPanel of type Node.js, with this repository (or your copy of it) as its source.
2. **Create an application** in it with these settings:

   | Setting | Value |
   |---|---|
   | Container image | `devpanel/nodejs:24-base` or newer. Paperclip needs Node 24.11 or later |
   | Size | 1 CPU and 2 GB of memory. It also runs on 0.5 CPU, but starts about half as fast |
   | Disk | 10 GB |
   | Use multiple databases (MySQL & Postgres) | on |
   | Enable Code Server | on |

3. **Open the app's address.** It says "Paperclip is being installed" and moves on to Paperclip by itself. If it says "Paperclip needs a database", "Use multiple databases" was off. That cannot be changed later: delete the application and create it again.
4. **Become the owner.** When Paperclip is ready, the app's address shows these same steps. Go to the app's overview page in DevPanel. Under Code Editor, copy the password and open the editor with it. There, open the file `owner-link.txt` and open the link in it in your browser. Register, and you are the owner.

The link works once, for 72 hours. Whoever opens it first becomes the owner, so treat it like a password. Without the link, a visitor can register but cannot become the owner or create a company.

## When something is wrong

| What you see | What to do |
|---|---|
| "Paperclip is being installed" for more than 20 minutes | Read the end of `.logs/paperclip.log` in the editor |
| "Paperclip cannot start" | Read the end of `.logs/paperclip.log` in the editor. It is tried again after a wait that grows from 10 s to 5 minutes; restart the app to try at once |
| There is no `owner-link.txt` | Wait a minute after Paperclip shows up. If Paperclip already has an owner, none is made. If the editor opens without a password, none is made either, because anyone could read it |
| System plugins shows "Package root not found" | The plugin was installed by an older copy of this starter, which did not keep plugins. Press **Uninstall** next to it and install it again; its settings are still there |
| The owner link has expired | In the editor's terminal run `bash scripts/owner-link.sh`. It makes a new link and the old one stops working |

## Give the agents a memory (Hindsight)

Optional. With [Hindsight](https://github.com/vectorize-io/hindsight) the agents remember what people said on earlier tasks. You tell an agent something once, in a comment; later another agent of the same organization knows it, on another task.

- Saved are the comments on tasks that are given to an agent, and the comments agents write.
- At the start of a task the agent looks in its memory.
- Each organization has its own memory. One does not see another's.

### Switch it on

You need a running Hindsight app in DevPanel. There is nothing to set up inside Paperclip: the app does it when it has these two values.

| Name | Value |
|---|---|
| `PAPERCLIP_MEMORY_URL` | the address of the Hindsight app; without `https://` it is added |
| `PAPERCLIP_MEMORY_TOKEN` | its token: in the Hindsight project under **Secret Managers**, `HINDSIGHT_API_TENANT_API_KEY` |

1. In this Paperclip's project in DevPanel open **Secret Managers** and add a set with the two names and values. An app reads one set only: if it already has one, add the two to that set and keep what is in it. A Paperclip that StackRun hands out has one, named after the app's id; without it nobody gets in from StackRun any more.
2. Choose the set as **Secret Manager** when you create the application. For an application that exists, choose it on its configuration page and press **Apply Configuration** (see "An app that exists already" first).
3. Become the owner and make your organization. Its memory is on within a minute. A new organization later gets its own the same way.

### What you will see

| Where in Paperclip | What is there |
|---|---|
| **Plugins**, then **Connections** | **Memory**, open to all agents, with two tools: `recall` (look something up) and `retain` (keep something), and an instruction that tells agents to look first. It is called **Memory (Hindsight)** when you already have something else called Memory |
| **Plugins**, and **Settings**, **System plugins** | **Hindsight Memory**, the plugin that saves the comments. It has a **Connect** button: pressing it changes nothing for the agents, they get their tools from **Memory** |
| Secrets of the organization | **Hindsight token** |

If somebody had already connected this Hindsight by hand (the same memory), no second connection is made: that one is taken over. It gets the app's address and token, and is then open to all agents with `recall` and `retain`, whatever had been chosen for it before.

### What you can change

These stay as you leave them, also after a restart and an update:

- the instruction of **Memory**;
- **Memory** switched off or deleted, for one organization. The agents then have no memory, but the plugin goes on saving new comments;
- **Auto-retain Issue Comments** switched off in the plugin's settings, and the plugin's other settings;
- the plugin uninstalled.

These are put back within a minute: the address and the token in the plugin and in the connections, one memory for each organization (**Bank Granularity**), that the secret **Memory** signs in with is switched on (**Hindsight token**, unless you had connected it by hand before), and that Hindsight offers agents `recall` and `retain` only, never the tools that delete.

A newer copy of this starter upgrades the plugin, and replaces the instruction if you did not edit it.

### Switch it off

Set `PAPERCLIP_MEMORY_URL` to `off` in the set and press **Apply Configuration**. **Memory** and the plugin are switched off and nothing is deleted. With an address again, what was switched off this way is switched on again.

Taking the two values away does **not** switch it off. Nothing changes then: Paperclip keeps the token and the agents go on using the memory. This way an upgrade that forgets the set does not cost you your memory.

### Is it working

`https://<the app's address>/api/health` has `memory` and `memoryCheckedAt` (when it was last checked, every five minutes). The reasons are in `.logs/paperclip.log`, on lines with `[starter] memory:`.
A failed save shows only when Hindsight gives up on it, after some tries of its own: that can take several minutes.

With more than one organization, Paperclip itself writes `startup config delivery rejected — single-tenant plugin configured for multiple companies` in the same log when it starts. It is harmless: the plugin reads each organization's settings when it needs them.

| `memory` | What it means and what to do |
|---|---|
| `on` | It works |
| `off` | Switched off, or the app never got the two values |
| `waiting for an organization` | Become the owner and make an organization |
| `setting up` | Wait a minute or two. If it stays, read the log |
| `failing: address or token missing` | The app lost one of the two values. Give it the set again. Memory goes on meanwhile |
| `failing: not checked for 15 minutes` | The part that sets up memory is not running. Restart the app, then read the log |
| `failing: Paperclip refused the setup` | Read the log. One cause: your organization already used both names, **Memory** and **Memory (Hindsight)**, for connections of its own. Paperclip keeps both names also after you delete or rename those connections, so the setup cannot make a memory in that organization. The other organizations' memory goes on working, but `/api/health` says this until that organization is archived. The other cause: the Hindsight answers the setup, but Paperclip cannot use the **Memory** connection. The log then has a line like `could not have Paperclip check the connection <id> of <organization> again: Paperclip: POST /api/tool-connections/<id>/health-check -> 502 Remote app returned HTTP 401`, ending in Paperclip's own reason. It is tried again, at most five minutes apart |
| `failing: plugin not running` | Restart the app, then read the log |
| `failing: not reachable` | The Hindsight does not answer. Check that its app runs and that the address is right |
| `failing: token refused` | The token is not this Hindsight's. Correct it in the set and press **Apply Configuration** |
| `failing: AI key refused` | The Hindsight app's own AI key is wrong, or its limit is used up. Correct that in the Hindsight. Comments from this time are saved afterwards |
| `failing: last save failed` | Read the log. It is tried again |

### Comments from before, and those that were missed

When memory comes on, the newest 200 comments of each organization that were written before are saved too, one after another in the background. Paperclip's own notices on a task are not comments anybody made, and are not saved. So are comments that could not be saved, once saving works again, and the newest 200 again for a new Hindsight at another address.

- While the plugin or **Auto-retain Issue Comments** is switched off, nothing is saved, and what was written then is not saved later.
- While only **Memory** is switched off, the plugin still saves new comments. To stop that too, switch **Auto-retain Issue Comments** off.
- A comment is left out, with a line in the log, when Hindsight refuses its content, or when it failed three times while other saves succeeded.
- A comment that failed three times is tried at most once an hour until another save succeeds.

### What it costs

Hindsight calls an AI for each comment it saves, and again for its own work on what it saved. Its app's AI key pays for that. The comments from before count too: up to 200 for each organization.

### An app that exists already

An app gets new code only when you fetch it. In the code editor's terminal, in the app's folder:

```bash
git pull
```

Then restart the app. If git says there is no remote to pull from, add this repository first: `git remote add origin <address>`, then `git pull origin main`.

## An app that comes with its own memory and AI key

DevPanel can make this app with a Hindsight beside it, in the same pod (the neighbour), and with an AI key of its own. A Paperclip that StackRun starts can be made this way. Nothing has to be entered:

- **Memory.** The app has its `PAPERCLIP_MEMORY_TOKEN`, and uses `https://<the app's address>/_hindsight` as the address. Only what Paperclip needs is open there: `/v1/default/banks/` and `/mcp/`, only with the token, and `/health`, which says without one whether the memory runs. The owner link is not ready before the memory has answered once. Its database is in `.hindsight/` in the app's folder.
- **Another memory, or none.** Set `PAPERCLIP_MEMORY_URL` to the other Hindsight's address and `PAPERCLIP_MEMORY_TOKEN` to its token, or set `PAPERCLIP_MEMORY_URL` to `off`, then press **Apply Configuration**. See "Give the agents a memory" above.
- **AI key.** Each organization gets a connection named "Included with this app" as soon as it is made, so Paperclip's "Connect a model" has a key to offer: choose **Claude**, then `claude-haiku-5-5`, then **Connect**. The app makes this connection once for each organization (`scripts/ai-key.js`); if you delete it or switch it off, it does not come back. Agents without any connection work on the app's key too.
- **The model.** Paperclip's own default is `claude-opus-5-5`, which would use up the key's limit much sooner. So an agent on this connection whose model is left at "Default" gets `claude-haiku-5-5`, within a second when you add it and within half a minute when another agent does. Another model that you choose for an agent stays.
- **Your own AI key.** Connect it in Paperclip and select it for the agent: that agent then uses your key and your provider. Agents for which you do not select it stay on the app's key. A key you type into an agent's environment by hand also needs `ANTHROPIC_BASE_URL` there (`https://api.anthropic.com` for Anthropic itself), because otherwise the app's address for AI stays.
- **A new key for the app.** Change `DP_AI_VIRTUAL_KEY` in the app's settings and press **Apply Configuration**: it goes into the same connection. A new `DP_AI_BASE_URL` gives a new connection, which you then select for the agents that are there.
- **Your own key for the whole app.** When the app's settings have any of `ANTHROPIC_API_KEY`, `ANTHROPIC_AUTH_TOKEN`, `ANTHROPIC_BASE_URL`, `ANTHROPIC_MODEL`, `CLAUDE_CODE_OAUTH_TOKEN`, `CLAUDE_CODE_USE_BEDROCK` or `CLAUDE_CODE_USE_VERTEX`, the app's key is not used at all, and no connection is made. One that was made before stays until you delete it.

## Creating it from another program

A program that creates the app can hand over the owner link itself, so that nobody needs the editor. It makes a random token, gives the app the variable `PAPERCLIP_OWNER_TOKEN_SHA256` with the token's SHA-256 in lower-case hex, and keeps the token. The owner link is `https://<the app's address>/invite/<token>`. It works once, for 30 days, and no `owner-link.txt` is made.

It can also let the person in without a password, which is what StackRun does: it sends the browser to `https://<the app's address>/_stackrun/enter?t=<ticket>`. The ticket holds the token and the person's email, sealed with the token's SHA-256, and works once, within a minute (`seal` in `scripts/enter.js` makes one). The first time the app registers the person and makes them the owner, later it signs them in again, also on another browser. The password it gives them is made from the token; if they change it, they get Paperclip's own sign-in. A ticket that is not good gets a page that says to open the app from StackRun, and `.logs/paperclip.log` says why, on a line with `[starter] enter:`.

Once somebody has come in that way, Paperclip's pages lead back to the address given in the ticket by themselves when the hour is over or the app has stopped answering, so nobody is left at an error page (`scripts/back.js`). Nothing is added to what Paperclip shows. In Paperclip's folder, `.paperclip/`, the front keeps `used.json`, the random values of the tickets used lately so that a restart does not let one in twice, and `entered.json`, the end of the hour and StackRun's page from the last good ticket, for the way back. `https://<the app's address>/_stackrun/state` answers `{"left": <seconds>, "page": "<address>"}`, both `null` before the first ticket; an app without this way in answers with Paperclip's own page there.

To know when to open it, ask `https://<the app's address>/api/health` and read `ownerInvite` in the JSON answer:

| `ownerInvite` | Meaning |
|---|---|
| `pending` | The invitation is not stored yet, or it has expired. For an expired one, give the app a new token and restart it |
| `stored` | The owner link works |
| `failed` | The invitation could not be stored. It is tried again when the app restarts; the reason is in `.logs/paperclip.log` |
| `owned` | An owner has registered |

While Paperclip is being installed or started, the answer is a page with status 503, not JSON: ask again later.

## Pausing and updating

- Pausing keeps everything Paperclip stores. Accounts and companies are in PostgreSQL; settings, files, installed plugins and the sign-in secret are in `.paperclip/`, which git ignores. After resuming, Paperclip takes one to two minutes to start.
- To update Paperclip, change its version in `package.json` and restart the app. It installs again, once.
- `overrides` in `package.json` gives Paperclip's agents Claude Code 2.1.328. From npm, Paperclip 2026.1214.0 comes with 2.1.257, which refuses Claude Opus 5.5 and other newer models. 2.1.328 is the version Paperclip's own build uses. When you update Paperclip, try it without this line first.

## How it starts

DevPanel runs `.devpanel/custom_package_installer.sh` each time the container starts. That starts `scripts/run.sh` in the background, which keeps two things running:

- `scripts/front.js` answers on the app's address. It passes visitors on to Paperclip, or shows a page that says what is going on while Paperclip is not up.
- `scripts/start.sh` installs Paperclip when needed and runs it on the next port. It connects to PostgreSQL with encryption, which DevPanel's database servers require; set `PGSSLMODE=disable` for a server without it.

An app that has, or had, the two memory values also gets `scripts/memory.sh`. It waits for Paperclip to be installed, then runs `scripts/memory.js`, which looks after the memory for as long as the app runs, and runs it again if it stops.
