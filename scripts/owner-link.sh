#!/bin/bash
# While Paperclip has no owner, keeps a one-time link in owner-link.txt. Makes a new one at each start.
cd "$APP_ROOT" || exit 1
. scripts/env.sh
umask 077
until curl -sf "http://127.0.0.1:$PAPERCLIP_PORT/api/health" > /tmp/paperclip-health; do sleep 3; done
rm -f owner-link.txt
grep -q bootstrap_pending /tmp/paperclip-health || exit 0
if [ -n "$PAPERCLIP_OWNER_TOKEN_SHA256" ]; then
  for _ in 1 2 3 4 5; do node scripts/owner-invite.js && exit 0; sleep 10; done
  exit 1
fi
if [ "$CODES_ENABLE" = yes ] && [ "$CODES_AUTH" != yes ]; then
  echo "[starter] no owner link made: the editor has no password, so anyone could read it. "
  exit 0
fi
for _ in 1 2 3 4 5; do
  link="$(npx paperclipai auth bootstrap-ceo 2>&1 | grep -oE 'https?://[^ ]*/invite/[A-Za-z0-9_-]+' | head -1)"
  if [ -n "$link" ]; then
    echo "$link" > owner-link.txt
    echo "[starter] owner link written to owner-link.txt"
    exit 0
  fi
  sleep 10
done
echo "[starter] could not make the owner link: run 'bash scripts/owner-link.sh' in the editor's terminal"
