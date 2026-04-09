#!/usr/bin/env bash
set -euo pipefail

SERVER_HOST="${SERVER_HOST:-20.48.90.157}"
SERVER_USER="${SERVER_USER:-zxy}"
SSH_KEY="${SSH_KEY:-/Users/zxy/.ssh/Linux_Center_key.pem}"
SERVER_DIR="${SERVER_DIR:-/home/zxy/apps/atlasai}"
DOMAIN="${DOMAIN:-atlas.zxy.one}"
CONTACT_EMAIL="${CONTACT_EMAIL:-admin@zxy.one}"

SSH_CMD=(ssh -i "$SSH_KEY" -o StrictHostKeyChecking=no "${SERVER_USER}@${SERVER_HOST}")
RSYNC_SSH="ssh -i $SSH_KEY -o StrictHostKeyChecking=no"

echo "==> Syncing project to ${SERVER_USER}@${SERVER_HOST}:${SERVER_DIR}"
rsync -az --delete --exclude ".git/" -e "$RSYNC_SSH" ./ "${SERVER_USER}@${SERVER_HOST}:${SERVER_DIR}/"

echo "==> Installing dependencies and building production bundles"
"${SSH_CMD[@]}" bash -lc "'
  set -euo pipefail
  cd ${SERVER_DIR}
  pnpm install
  pnpm build:prod
  mkdir -p data logs
'"

echo "==> Restarting screen session atlasai-prod"
"${SSH_CMD[@]}" bash -lc "'
  set -euo pipefail
  screen -S atlasai-prod -X quit >/dev/null 2>&1 || true
  screen -S atlasai-prod -dm bash -lc \"cd ${SERVER_DIR} && HOST=127.0.0.1 PORT=8787 ATLAS_STATIC_DIR=${SERVER_DIR}/apps/console/dist ATLAS_STATE_FILE=${SERVER_DIR}/data/atlas-state.json ./scripts/start-production.sh >> ${SERVER_DIR}/logs/atlasai.log 2>&1\"
  sleep 1
  screen -ls
  curl -sf http://127.0.0.1:8787/healthz
'"

echo "==> Configuring nginx for ${DOMAIN}"
"${SSH_CMD[@]}" bash -lc "'
  set -euo pipefail
  sudo cp ${SERVER_DIR}/infra/nginx/${DOMAIN}.conf /etc/nginx/sites-available/${DOMAIN}
  if [ ! -L /etc/nginx/sites-enabled/${DOMAIN} ]; then
    sudo ln -s /etc/nginx/sites-available/${DOMAIN} /etc/nginx/sites-enabled/${DOMAIN}
  fi
  sudo nginx -t
  sudo systemctl reload nginx
'"

echo "==> Ensuring TLS certificate via certbot"
"${SSH_CMD[@]}" bash -lc "'
  set -euo pipefail
  if [ ! -f /etc/letsencrypt/live/${DOMAIN}/fullchain.pem ]; then
    sudo certbot --nginx -d ${DOMAIN} --redirect --non-interactive --agree-tos -m ${CONTACT_EMAIL}
  fi
  sudo nginx -t
  sudo systemctl reload nginx
  curl -Iks https://${DOMAIN} | head -n 5
'"

echo "==> Deployment completed."

