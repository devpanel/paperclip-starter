#!/bin/bash
set -e
cd "$APP_ROOT"
. scripts/env.sh
# Visitors see what is going on instead of a gateway error until Paperclip takes over the port.
node scripts/wait-page.js &
page=$!
trap 'kill $page 2>/dev/null || true' EXIT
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
kill $page 2>/dev/null || true; wait $page 2>/dev/null || true
trap - EXIT
[ -f "$PAPERCLIP_HOME/instances/default/config.json" ] || exec npx paperclipai onboard --yes --bind lan --no-install-service
exec npx paperclipai run
