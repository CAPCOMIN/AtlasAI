#!/bin/sh
set -eu

SCRIPT_DIR=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)
PID_FILE="$SCRIPT_DIR/atlasai-status.pid"
LOG_FILE="$SCRIPT_DIR/logs/console.log"

mkdir -p "$SCRIPT_DIR/logs" "$SCRIPT_DIR/data"

if [ -f "$PID_FILE" ]; then
  PID=$(cat "$PID_FILE" 2>/dev/null || true)
  if [ -n "${PID:-}" ] && kill -0 "$PID" 2>/dev/null; then
    exit 0
  fi
fi

nohup "$SCRIPT_DIR/run.sh" >>"$LOG_FILE" 2>&1 &
echo $! >"$PID_FILE"
