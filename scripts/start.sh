#!/bin/bash
set -e
cd "$APP_ROOT"
. scripts/env.sh
if [ -z "$DATABASE_URL" ]; then
  echo "[starter] PostgreSQL is off for this app: turn on \"Use multiple databases\" and apply the configuration"
  sleep 60; exit 1
fi
umask 077
mkdir -p "$PAPERCLIP_HOME"
secret="$PAPERCLIP_HOME/auth.secret"
[ -s "$secret" ] || { openssl rand -hex 32 > "$secret.new" && mv "$secret.new" "$secret"; }
BETTER_AUTH_SECRET="$(cat "$secret")"; export BETTER_AUTH_SECRET
# The mark holds the checksum of package.json: a new Paperclip version installs again, a killed install too.
# Not "npm ci": it refuses the lock file npm itself writes for this package (npm 11.21, platform-only packages).
want="$(sha256sum < package.json)"
[ "$(cat .installed 2>/dev/null)" = "$want" ] || { rm -f .installed; npm install --no-save --no-audit --no-fund; echo "$want" > .installed; }
export PORT=$PAPERCLIP_PORT
[ -f "$PAPERCLIP_HOME/instances/default/config.json" ] || exec npx paperclipai onboard --yes --bind lan --no-install-service
exec npx paperclipai run
