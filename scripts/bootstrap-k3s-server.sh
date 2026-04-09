#!/usr/bin/env sh
set -eu

if [ -z "${NETBIRD_OVERLAY_IP:-}" ]; then
  echo "NETBIRD_OVERLAY_IP is required"
  exit 1
fi

if [ -z "${K3S_TOKEN:-}" ]; then
  echo "K3S_TOKEN is required"
  exit 1
fi

INSTALL_K3S_EXEC="server \
  --node-ip ${NETBIRD_OVERLAY_IP} \
  --advertise-address ${NETBIRD_OVERLAY_IP} \
  --bind-address ${NETBIRD_OVERLAY_IP} \
  --tls-san ${NETBIRD_OVERLAY_IP} \
  --disable servicelb \
  --write-kubeconfig-mode 644 \
  --node-label tier=control \
  --node-label region=${ATLAS_REGION:-eu-west} \
  --node-label topology.atlas/overlay=true"

curl -sfL https://get.k3s.io | K3S_TOKEN="${K3S_TOKEN}" INSTALL_K3S_EXEC="${INSTALL_K3S_EXEC}" sh -

echo "K3s server installed on overlay address ${NETBIRD_OVERLAY_IP}"

