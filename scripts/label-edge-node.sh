#!/usr/bin/env sh
set -eu

if [ $# -lt 1 ]; then
  echo "usage: $0 <node-name>"
  exit 1
fi

NODE_NAME="$1"

kubectl label node "${NODE_NAME}" edge=true relay=true topology.atlas/overlay=true --overwrite
kubectl taint node "${NODE_NAME}" edge=true:NoSchedule --overwrite

echo "Applied Atlas edge labels and taint to ${NODE_NAME}"

