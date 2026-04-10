#!/bin/sh
set -eu

SCRIPT_DIR=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)
START_CMD="cd $SCRIPT_DIR && ./start.sh >/dev/null 2>&1"

TMP_FILE=$(mktemp)
trap 'rm -f "$TMP_FILE"' EXIT

crontab -l 2>/dev/null >"$TMP_FILE" || true

grep -Fv "$START_CMD" "$TMP_FILE" >"$TMP_FILE.clean" || true
mv "$TMP_FILE.clean" "$TMP_FILE"

{
  cat "$TMP_FILE"
  echo "@reboot $START_CMD"
  echo "*/1 * * * * $START_CMD"
} | crontab -
