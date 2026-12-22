#!/bin/bash
# Keeps Paperclip running: the container's main process is not Paperclip, so nothing else restarts it.
cd "$APP_ROOT" || exit 1
. scripts/run-lib.sh
rm -f /tmp/paperclip-stops
(while true; do node scripts/front.js; echo "[starter] the front page stopped, again in 2 s"; sleep 2; done) &
bash scripts/owner-link.sh &
stops=0
while true; do
  trim_log "${PAPERCLIP_LOG:-.logs/paperclip.log}"
  echo "[starter] $(date -u +%FT%TZ) starting"
  began=$SECONDS
  bash scripts/start.sh
  code=$?
  # Only stops soon after a start count: they mean that it cannot start.
  if [ $((SECONDS - began)) -lt 300 ]; then stops=$((stops + 1)); else stops=1; fi
  echo "$stops" > /tmp/paperclip-stops
  wait_s=$(retry_wait "$stops")
  echo "[starter] $(date -u +%FT%TZ) stopped with code $code, again in $wait_s s"
  # A part of it that is still running would keep the port, and Paperclip would move to one nobody looks at.
  pkill -f node_modules/.bin/paperclipai
  sleep "$wait_s"
done
