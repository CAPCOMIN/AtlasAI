#!/bin/sh
set -eu

SCRIPT_DIR=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)
PID_FILE="$SCRIPT_DIR/atlasai-heartbeat.pid"
LOG_FILE="$SCRIPT_DIR/logs/heartbeat.log"

mkdir -p "$SCRIPT_DIR/logs"

if [ -f "$PID_FILE" ]; then
  PID=$(cat "$PID_FILE" 2>/dev/null || true)
  if [ -n "${PID:-}" ] && kill -0 "$PID" 2>/dev/null; then
    exit 0
  fi
fi

nohup "$SCRIPT_DIR/heartbeat-run.sh" >>"$LOG_FILE" 2>&1 &
echo $! >"$PID_FILE"
