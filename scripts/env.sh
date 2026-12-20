# Sourced by the other scripts. DevPanel gives PG*, PORT and DP_HOSTNAME.
# Only $APP_ROOT is kept when the app is paused, so Paperclip's home is in it.
export PAPERCLIP_HOME="$APP_ROOT/.paperclip"
export PAPERCLIP_PUBLIC_URL="${PAPERCLIP_PUBLIC_URL:-https://$DP_HOSTNAME}"
export PAPERCLIP_AUTH_BASE_URL_MODE=explicit PAPERCLIP_NO_BROWSER=true
# "public": nobody can claim the owner role from the browser, only with the one-time link.
export PAPERCLIP_DEPLOYMENT_MODE=authenticated PAPERCLIP_DEPLOYMENT_EXPOSURE=public
if [ -n "$PGHOST" ]; then
  DATABASE_URL="$(node -p 'const e=process.env,q=encodeURIComponent;`postgres://${q(e.PGUSER)}:${q(e.PGPASSWORD)}@${e.PGHOST}:${e.PGPORT||5432}/${e.PGDATABASE}`')"
  export DATABASE_URL
fi
