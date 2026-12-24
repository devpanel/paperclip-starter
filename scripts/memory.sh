#!/bin/bash
# Runs scripts/memory.js once Paperclip is installed: it needs the "postgres" package that comes with it.
cd "$APP_ROOT" || exit 1
until [ -f .installed ]; do sleep 5; done
. scripts/env.sh
[ -n "$DATABASE_URL" ] || exit 1
node scripts/memory.js
