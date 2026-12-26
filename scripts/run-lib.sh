#!/bin/bash
# Helpers for run.sh and start.sh. RETRY_* and LOG_* only exist so tests can use small numbers; the defaults are what runs.

# Whether Claude works on the key DevPanel made for the app: not when the app's settings say anything about Claude.
uses_app_key() {
  [ -n "$DP_AI_VIRTUAL_KEY" ] && [ -n "$DP_AI_BASE_URL" ] && [ -z "$ANTHROPIC_API_KEY$ANTHROPIC_AUTH_TOKEN$ANTHROPIC_BASE_URL$ANTHROPIC_MODEL$CLAUDE_CODE_OAUTH_TOKEN$CLAUDE_CODE_USE_BEDROCK$CLAUDE_CODE_USE_VERTEX" ]
}

# Seconds to wait after the Nth quick stop in a row: 10, 20, 40 ... up to 300.
retry_wait() {
  local base=${RETRY_BASE:-10} cap=${RETRY_CAP:-300} n=$1 w
  [ "$n" -lt 1 ] && n=1
  [ "$n" -gt 12 ] && n=12
  w=$((base << (n - 1)))
  [ "$w" -gt "$cap" ] && w=$cap
  echo "$w"
}

# The log is on the disk that is kept. Above 5 MB keep only the last 1 MB.
# It is cut in place (same file), so the writers that have it open keep writing to it.
trim_log() {
  local f=$1 max=${LOG_MAX:-5242880} keep=${LOG_KEEP:-1048576} tmp
  [ -f "$f" ] || return 0
  [ "$(stat -c %s "$f")" -gt "$max" ] || return 0
  tmp=$(mktemp) || return 0
  # The cut lands inside a line: drop that part line, and say that the start of the log was cut.
  { echo "[starter] $(date -u +%FT%TZ) log over $max bytes: kept the last $keep"; tail -c "$keep" "$f" | tail -n +2; } > "$tmp" && cat "$tmp" > "$f"
  rm -f "$tmp"
}
