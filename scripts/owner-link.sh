#!/bin/bash
# While Paperclip has no owner, keeps a one-time link in owner-link.txt. Makes a new one at each start.
# .owner-invite says "stored <for which token>" or "failed" to front.js, which shows it in /api/health.
# OWNER_* only exist so tests can use small numbers; the defaults are what runs.
cd "$APP_ROOT" || exit 1
. scripts/env.sh
umask 077
# A stored invitation is still in the database after a restart, so "stored" stays, but only for the same token.
# Anything else is tried again.
stored="stored ${PAPERCLIP_OWNER_TOKEN_SHA256:-own link}"
grep -qsxF "$stored" .owner-invite || rm -f .owner-invite
until curl -sf "http://127.0.0.1:$PAPERCLIP_PORT/api/health" > /tmp/paperclip-health; do sleep "${OWNER_WAIT:-3}"; done
rm -f owner-link.txt
grep -q bootstrap_pending /tmp/paperclip-health || exit 0
if [ -n "$PAPERCLIP_OWNER_TOKEN_SHA256" ]; then
  for _ in 1 2 3 4 5; do
    node scripts/owner-invite.js && { echo "$stored" > .owner-invite; exit 0; }
    sleep "${OWNER_RETRY:-10}"
  done
  # The file is still there only when this token's invitation was stored before: it did not stop working.
  if [ -e .owner-invite ]; then echo "[starter] the owner invitation stored earlier is kept"; else echo failed > .owner-invite; fi
  exit 1
fi
if [ "$CODES_ENABLE" = yes ] && [ "$CODES_AUTH" != yes ]; then
  echo "[starter] no owner link made: the editor has no password, so anyone could read it. "
  echo failed > .owner-invite
  exit 0
fi
for _ in 1 2 3 4 5; do
  link="$(npx paperclipai auth bootstrap-ceo 2>&1 | grep -oE 'https?://[^ ]*/invite/[A-Za-z0-9_-]+' | head -1)"
  if [ -n "$link" ]; then
    echo "$link" > owner-link.txt
    echo "$stored" > .owner-invite
    echo "[starter] owner link written to owner-link.txt"
    exit 0
  fi
  sleep "${OWNER_RETRY:-10}"
done
echo failed > .owner-invite
echo "[starter] could not make the owner link: run 'bash scripts/owner-link.sh' in the editor's terminal"
