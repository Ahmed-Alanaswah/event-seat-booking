#!/bin/sh
# Container health check: the worker's last successful loop must be under 10 seconds old.
now=$(date +%s)
last=$(stat -c %Y "$WORKER_HEARTBEAT_FILE") || exit 1
test $((now - last)) -lt 10
