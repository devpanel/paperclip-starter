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

Optional. With [Hindsight](https://github.com/vectorize-io/hindsight) the agents remember what was said on earlier tasks. You need a running Hindsight app in DevPanel, and to be the owner of this Paperclip.

1. **Get the address and the token.** In DevPanel open the Hindsight project. The address is the one of its application. The token is in **Secret Managers**, under `HINDSIGHT_API_TENANT_API_KEY`.
2. **Install the plugin.** In Paperclip open **More** in the left menu, then **Settings**, **System plugins**, **Install system plugin**. (**Plugins** in the left menu is another page.) Type `@vectorize-io/hindsight-paperclip` and press **Install**. It takes a few seconds, two minutes at most.
3. **Connect it.** Press **Configure** next to Hindsight Memory. Two fields matter, leave the others as they are:
   - **Hindsight API URL**: replace what is there with the address, starting with `https://`.
   - **Hindsight API Key (secret ref)**: press **+** (Create secret), give it any name, paste the token and press **Create & bind**. The page says to leave this empty when you host Hindsight yourself; on DevPanel it is needed.

   Then press **Save Configuration**.
4. **Check that it works.** Write a comment on a task that is assigned to an agent. Comments on other tasks are not remembered. Open the Hindsight address, sign in with `HINDSIGHT_CP_ACCESS_KEY` from the same place as the token, and look for a memory bank whose name starts with `paperclip::`. If there is none after a few minutes, do step 3 again: most likely the token is wrong. Paperclip shows no message about it; `.logs/paperclip.log` has "Failed to retain comment" with the reason.

**Test Configuration** in Paperclip only checks that the address answers. It also passes with a wrong token, so do step 4.

## Creating it from another program

A program that creates the app can hand over the owner link itself, so that nobody needs the editor. It makes a random token, gives the app the variable `PAPERCLIP_OWNER_TOKEN_SHA256` with the token's SHA-256 in lower-case hex, and keeps the token. The owner link is `https://<the app's address>/invite/<token>`. It works once, for 30 days, and no `owner-link.txt` is made.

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
