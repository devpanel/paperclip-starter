#!/bin/bash
# Runs scripts/memory.js once Paperclip is installed: it needs the "postgres" package that comes with it.
cd "$APP_ROOT" || exit 1
# With a memory beside the app its address comes from env.sh, and the next line has to see it.
[ -n "$DP_HINDSIGHT_PORT" ] && . scripts/env.sh
# First, so that /api/health does not say "off" when what follows never gets to write.
node scripts/memory-state.js
# Asked every 5 s: chosen, not measured.
until [ -f .installed ]; do sleep 5; done
. scripts/env.sh
[ -n "$DATABASE_URL" ] || exit 1
node scripts/memory.js
