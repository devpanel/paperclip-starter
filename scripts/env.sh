# Sourced by the other scripts. DevPanel gives PG*, PORT and DP_HOSTNAME.
# scripts/front.js answers on the app's own port and passes visitors on to Paperclip on the next one.
export PAPERCLIP_PORT=$((${PORT:-3000} + 1))
# front.js is the one proxy before Paperclip: without this all visitors count as one for its limits on attempts.
export TRUST_PROXY=1
# Only $APP_ROOT is kept when the app is paused, so Paperclip's home is in it.
export PAPERCLIP_HOME="$APP_ROOT/.paperclip"
export PAPERCLIP_PUBLIC_URL="${PAPERCLIP_PUBLIC_URL:-https://$DP_HOSTNAME}"
export PAPERCLIP_AUTH_BASE_URL_MODE=explicit PAPERCLIP_NO_BROWSER=true
# "public": nobody can claim the owner role from the browser, only with the one-time link.
export PAPERCLIP_DEPLOYMENT_MODE=authenticated PAPERCLIP_DEPLOYMENT_EXPOSURE=public
# DevPanel's database servers refuse a connection that is not encrypted. Set PGSSLMODE=disable for one without it.
# Some DevPanel clusters set PGPORT empty and put the port in DB_PORT only (seen 2026-12-22): psql and Paperclip then try 5432.
if [ -z "$PGPORT" ] && [ -n "$DB_PORT" ]; then export PGPORT=$DB_PORT; fi
if [ -n "$PGHOST" ]; then
  DATABASE_URL="$(node -p 'const e=process.env,q=encodeURIComponent;`postgres://${q(e.PGUSER)}:${q(e.PGPASSWORD)}@${e.PGHOST}:${e.PGPORT||5432}/${e.PGDATABASE}?sslmode=${e.PGSSLMODE||"require"}`')"
  export DATABASE_URL
fi
