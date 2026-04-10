#!/bin/sh
set -eu

SCRIPT_DIR=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)
APP_DIR=$SCRIPT_DIR
LOG_DIR=$APP_DIR/logs

mkdir -p "$LOG_DIR"

if [ -f "$APP_DIR/atlasai-status.env" ]; then
  set -a
  # shellcheck disable=SC1091
  . "$APP_DIR/atlasai-status.env"
  set +a
fi

export ATLASAI_MODE="heartbeat"
export ATLASAI_HEARTBEAT_HOST="${ATLASAI_HEARTBEAT_HOST:-0.0.0.0}"
export ATLASAI_HEARTBEAT_PORT="${ATLASAI_HEARTBEAT_PORT:-694}"
export ATLASAI_HEARTBEAT_INTERVAL="${ATLASAI_HEARTBEAT_INTERVAL:-10}"

exec "$APP_DIR/atlasai-status"
