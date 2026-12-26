#!/bin/bash
# Runs scripts/ai-key.js once Paperclip is installed: it needs the "postgres" package that comes with it.
cd "$APP_ROOT" || exit 1
# Asked every 5 s: chosen, not measured.
until [ -f .installed ]; do sleep 5; done
. scripts/env.sh
[ -n "$DATABASE_URL" ] || exit 1
node scripts/ai-key.js
