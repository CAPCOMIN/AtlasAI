#!/bin/sh
set -eu

SCRIPT_DIR=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)
APP_DIR=$SCRIPT_DIR
LOG_DIR=$APP_DIR/logs
DATA_DIR=$APP_DIR/data

mkdir -p "$LOG_DIR" "$DATA_DIR"

if [ -f "$APP_DIR/atlasai-status.env" ]; then
  set -a
  # shellcheck disable=SC1091
  . "$APP_DIR/atlasai-status.env"
  set +a
fi

export ATLASAI_STATUS_HOST="${ATLASAI_STATUS_HOST:-0.0.0.0}"
export ATLASAI_STATUS_PORT="${ATLASAI_STATUS_PORT:-8080}"
export ATLASAI_STATUS_INTERVAL="${ATLASAI_STATUS_INTERVAL:-15}"
export ATLASAI_STATUS_DOMAIN="${ATLASAI_STATUS_DOMAIN:-status.zxy.one}"
export ATLASAI_STATUS_DATA_DIR="${ATLASAI_STATUS_DATA_DIR:-$DATA_DIR}"

exec "$APP_DIR/atlasai-status"
