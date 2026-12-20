# Paperclip starter for DevPanel

Runs [Paperclip](https://github.com/paperclipai/paperclip) as a DevPanel Node.js app. From creating the app to being its owner takes about 10 to 20 minutes, most of it waiting.

## Set it up

1. **Create a project** in DevPanel of type Node.js, with this repository (or your copy of it) as its source.
2. **Create an application** in it with these settings:

   | Setting | Value |
   |---|---|
   | Container image | `devpanel/nodejs:24-base` or newer. Paperclip needs Node 24.11 or later |
   | Size | 1 CPU and 2 GB of memory. It also runs on 0.5 CPU, but starts about half as fast |
   | Disk | 10 GB |
   | Use multiple databases (MySQL & Postgres) | on |
   | Enable Code Server | on, with its password on |

3. **Open the app's address.** It says "Paperclip is being installed" and moves on to Paperclip by itself. If it says "Paperclip needs a database", turn on "Use multiple databases" and press "Apply Configuration".
4. **Become the owner.** When Paperclip shows up, open the app's code editor from DevPanel, open the file `owner-link.txt` and open the link in it in your browser. Register, and you are the owner.

The link works once, for 72 hours. Whoever opens it first becomes the owner, so treat it like a password. Without the link, a visitor can register but cannot become the owner or create a company.

## When something is wrong

| What you see | What to do |
|---|---|
| "Paperclip is being installed" for more than 30 minutes | Read the end of `.logs/paperclip.log` in the editor |
| "Paperclip cannot start" | Read the end of `.logs/paperclip.log` in the editor. It is tried again every few seconds |
| There is no `owner-link.txt` | Wait a minute after Paperclip shows up. If Paperclip already has an owner, none is made. If the editor has no password, none is made either: turn the password on and restart the app |
| The owner link has expired | In the editor's terminal run `bash scripts/owner-link.sh`. It makes a new link and the old one stops working |

## Pausing and updating

- Pausing keeps everything. Accounts and companies are in PostgreSQL; settings, files and the sign-in secret are in `.paperclip/`, which git ignores. After resuming, Paperclip takes one to two minutes to start.
- To update Paperclip, change its version in `package.json` and restart the app. It installs again, once.

## How it starts

DevPanel runs `.devpanel/custom_package_installer.sh` each time the container starts. That starts `scripts/run.sh` in the background, which keeps two things running:

- `scripts/front.js` answers on the app's address. It passes visitors on to Paperclip, or shows a page that says what is going on while Paperclip is not up.
- `scripts/start.sh` installs Paperclip when needed and runs it on the next port. It connects to PostgreSQL with encryption, which DevPanel's database servers require; set `PGSSLMODE=disable` for a server without it.
