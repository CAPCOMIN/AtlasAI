# Azure Production Deployment (`atlas.zxy.one`)

This runbook targets the current host profile:

- Debian host
- Existing nginx on ports 80/443
- Node.js + pnpm available
- `screen` available

## 1. Sync Project (include hidden and ignored local files)

```bash
rsync -az --delete --exclude '.git/' \
  -e "ssh -i ~/.ssh/Linux_Center_key.pem -o StrictHostKeyChecking=no" \
  /Users/zxy/AtlasAI/ \
  zxy@20.48.90.157:/home/zxy/apps/atlasai/
```

## 2. Install and Build on Server

```bash
ssh -i ~/.ssh/Linux_Center_key.pem zxy@20.48.90.157
cd ~/apps/atlasai
pnpm install
pnpm build:prod
```

## 3. Create Runtime Directories

```bash
mkdir -p ~/apps/atlasai/data ~/apps/atlasai/logs
```

## 4. Start AtlasAI in `screen`

```bash
screen -S atlasai-prod -dm bash -lc '
  cd ~/apps/atlasai
  HOST=127.0.0.1 PORT=8787 \
  ATLAS_STATIC_DIR=~/apps/atlasai/apps/console/dist \
  ATLAS_STATE_FILE=~/apps/atlasai/data/atlas-state.json \
  ./scripts/start-production.sh >> ~/apps/atlasai/logs/atlasai.log 2>&1
'
```

Verify:

```bash
screen -ls
curl -sf http://127.0.0.1:8787/healthz
```

## 5. Nginx Site

```bash
sudo cp ~/apps/atlasai/infra/nginx/atlas.zxy.one.conf /etc/nginx/sites-available/atlas.zxy.one
sudo ln -s /etc/nginx/sites-available/atlas.zxy.one /etc/nginx/sites-enabled/atlas.zxy.one
sudo nginx -t
sudo systemctl reload nginx
```

## 6. TLS Certificate

```bash
sudo certbot --nginx -d atlas.zxy.one --redirect --non-interactive --agree-tos -m admin@zxy.one
sudo nginx -t
sudo systemctl reload nginx
```

## 7. Smoke Test

```bash
curl -I https://atlas.zxy.one
curl -sf https://atlas.zxy.one/healthz
```

