#!/usr/bin/env sh
set -eu

if [ -z "${K3S_URL:-}" ]; then
  echo "K3S_URL is required"
  exit 1
fi

if [ -z "${K3S_TOKEN:-}" ]; then
  echo "K3S_TOKEN is required"
  exit 1
fi

if [ -z "${NETBIRD_OVERLAY_IP:-}" ]; then
  echo "NETBIRD_OVERLAY_IP is required"
  exit 1
fi

NODE_LABELS="--node-label region=${ATLAS_REGION:-cn-east} --node-label edge=true --node-label relay=true --node-label topology.atlas/overlay=true"
NODE_TAINTS="--node-taint edge=true:NoSchedule"

curl -sfL https://get.k3s.io | \
  K3S_URL="${K3S_URL}" \
  K3S_TOKEN="${K3S_TOKEN}" \
  INSTALL_K3S_EXEC="agent --node-ip ${NETBIRD_OVERLAY_IP} ${NODE_LABELS} ${NODE_TAINTS}" \
  sh -

echo "K3s edge agent joined through ${K3S_URL}"

