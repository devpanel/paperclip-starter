#!/bin/bash
set -e
cd "$APP_ROOT"
. scripts/env.sh
if [ -z "$DATABASE_URL" ]; then
  echo "[starter] PostgreSQL is off for this app: create it again with \"Use multiple databases\" on"
  sleep 60; exit 1
fi
umask 077
mkdir -p "$PAPERCLIP_HOME"
# Paperclip installs plugins in ~/.paperclip whatever PAPERCLIP_HOME says (seen in 2026.1214.0), and ~ is not kept.
[ -e "$HOME/.paperclip" ] || ln -s "$PAPERCLIP_HOME" "$HOME/.paperclip" || true
[ "$HOME/.paperclip" -ef "$PAPERCLIP_HOME" ] || echo "[starter] ~/.paperclip is not the kept folder: plugins installed now are lost at the next restart"
secret="$PAPERCLIP_HOME/auth.secret"
[ -s "$secret" ] || { openssl rand -hex 32 > "$secret.new" && mv "$secret.new" "$secret"; }
BETTER_AUTH_SECRET="$(cat "$secret")"; export BETTER_AUTH_SECRET
# The mark holds the checksum of package.json: a new Paperclip version installs again, a killed install too.
# Not "npm ci": it refuses the lock file npm itself writes for this package (npm 11.21, platform-only packages).
want="$(sha256sum < package.json)"
# npm reports success when the download of a package it calls optional failed, but Paperclip does not start without
# sharp's: so load it, and install again when that fails.
loads() { node -e 'require("sharp")'; }
if [ "$(cat .installed 2>/dev/null)" != "$want" ] || ! loads 2> /dev/null; then
  rm -f .installed
  npm install --no-save --no-audit --no-fund
  loads
  echo "$want" > .installed
fi
export PORT=$PAPERCLIP_PORT
# Agents' commands get Paperclip's environment: the memory's token is only for scripts/memory.js.
unset PAPERCLIP_MEMORY_URL PAPERCLIP_MEMORY_TOKEN
# Claude agents work on the key DevPanel made for the app, unless the app's settings say anything about Claude. Paperclip
# blanks these three for an agent whose person has connected a key of their own.
if [ -n "$DP_AI_VIRTUAL_KEY" ] && [ -n "$DP_AI_BASE_URL" ] && [ -z "$ANTHROPIC_API_KEY$ANTHROPIC_AUTH_TOKEN$ANTHROPIC_BASE_URL$ANTHROPIC_MODEL$CLAUDE_CODE_OAUTH_TOKEN$CLAUDE_CODE_USE_BEDROCK$CLAUDE_CODE_USE_VERTEX" ]; then
  export ANTHROPIC_BASE_URL="$DP_AI_BASE_URL" ANTHROPIC_AUTH_TOKEN="$DP_AI_VIRTUAL_KEY" ANTHROPIC_MODEL=claude-haiku-5-5
fi
[ -f "$PAPERCLIP_HOME/instances/default/config.json" ] || exec npx paperclipai onboard --yes --bind lan --no-install-service
exec npx paperclipai run
