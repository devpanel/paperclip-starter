#!/bin/bash
# DevPanel runs this at every container start, and once more while it creates the app, and waits for it.
# So it only starts Paperclip in the background. The lock stops the second call from starting a second one.
cd "$APP_ROOT" && mkdir -p .logs || exit 1
# The log is on the disk that is kept. run.sh keeps it under 5 MB; this is the last guard, for a log written before that.
[ "$(stat -c %s .logs/paperclip.log 2>/dev/null || echo 0)" -gt 52428800 ] && mv -f .logs/paperclip.log .logs/paperclip.log.1
setsid nohup flock -n /tmp/paperclip.lock bash scripts/run.sh >> .logs/paperclip.log 2>&1 < /dev/null &
exit 0
