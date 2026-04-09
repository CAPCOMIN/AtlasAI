#!/usr/bin/env sh
set -eu

ROOT_DIR="$(cd "$(dirname "$0")/.." && pwd)"

export NODE_ENV=production
export HOST="${HOST:-127.0.0.1}"
export PORT="${PORT:-8787}"
export ATLAS_STATIC_DIR="${ATLAS_STATIC_DIR:-$ROOT_DIR/apps/console/dist}"
export ATLAS_STATE_FILE="${ATLAS_STATE_FILE:-$ROOT_DIR/data/atlas-state.json}"

mkdir -p "$ROOT_DIR/data" "$ROOT_DIR/logs"

cd "$ROOT_DIR"
exec node apps/api/dist/index.js

