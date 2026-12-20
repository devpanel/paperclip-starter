#!/bin/bash
# Keeps Paperclip running: the container's main process is not Paperclip, so nothing else restarts it.
cd "$APP_ROOT" || exit 1
bash scripts/owner-link.sh &
while true; do
  echo "[starter] $(date -u +%FT%TZ) starting"
  bash scripts/start.sh
  code=$?
  echo "[starter] $(date -u +%FT%TZ) stopped with code $code, again in 10 s"
  sleep 10
done
