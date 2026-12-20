#!/bin/bash
# DevPanel runs this at every container start, and once more while it creates the app, and waits for it.
# So it only starts Paperclip in the background. The lock stops the second call from starting a second one.
cd "$APP_ROOT" && mkdir -p .logs || exit 1
setsid nohup flock -n /tmp/paperclip.lock bash scripts/run.sh >> .logs/paperclip.log 2>&1 < /dev/null &
exit 0
