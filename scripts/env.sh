# Sourced by the other scripts. DevPanel gives PG*, PORT and DP_HOSTNAME.
# scripts/front.js answers on the app's own port and passes visitors on to Paperclip on the next one.
export PAPERCLIP_PORT=$((${PORT:-3000} + 1))
# front.js is the one proxy before Paperclip: without this all visitors count as one for its limits on attempts.
export TRUST_PROXY=1
# Only $APP_ROOT is kept when the app is paused, so Paperclip's home is in it.
export PAPERCLIP_HOME="$APP_ROOT/.paperclip"
export PAPERCLIP_PUBLIC_URL="${PAPERCLIP_PUBLIC_URL:-https://$DP_HOSTNAME}"
# An app with a memory beside it (DP_HINDSIGHT_PORT) reaches it through its own address: Paperclip, set up as public,
# refuses a private one. An address somebody has set, "off" too, stays.
if [ -n "$DP_HINDSIGHT_PORT" ] && [ -n "$PAPERCLIP_MEMORY_TOKEN" ] && [ -z "$PAPERCLIP_MEMORY_URL" ]; then
  export PAPERCLIP_MEMORY_URL="https://$DP_HOSTNAME/_hindsight"
fi
# Such an address is often written with the /v1 that Claude adds itself.
if [ -n "$DP_AI_BASE_URL" ]; then
  DP_AI_BASE_URL="$(printf %s "$DP_AI_BASE_URL" | sed -E 's#(/v1)?/*[[:space:]]*$##')"
  export DP_AI_BASE_URL
fi
export PAPERCLIP_AUTH_BASE_URL_MODE=explicit PAPERCLIP_NO_BROWSER=true
# "public": nobody can claim the owner role from the browser, only with the one-time link.
export PAPERCLIP_DEPLOYMENT_MODE=authenticated PAPERCLIP_DEPLOYMENT_EXPOSURE=public
# DevPanel's database servers refuse a connection that is not encrypted. Set PGSSLMODE=disable for one without it.
# Some DevPanel clusters leave PGPORT empty (seen 2026-12-22 on OVH: PostgreSQL listened on 11661, 5432 was closed).
# DB_PORT belongs to the other (MySQL) server, so it is only tried, on the PostgreSQL host, after 5432.
if [ -n "$PGHOST" ] && [ -z "$PGPORT" ]; then
  PGPORT=5432
  for p in 5432 $DB_PORT; do
    if timeout 3 bash -c "</dev/tcp/$PGHOST/$p" 2>/dev/null; then PGPORT=$p; break; fi
  done
  export PGPORT
fi
if [ -n "$PGHOST" ]; then
  DATABASE_URL="$(node -p 'const e=process.env,q=encodeURIComponent;`postgres://${q(e.PGUSER)}:${q(e.PGPASSWORD)}@${e.PGHOST}:${e.PGPORT||5432}/${e.PGDATABASE}?sslmode=${e.PGSSLMODE||"require"}`')"
  export DATABASE_URL
fi
