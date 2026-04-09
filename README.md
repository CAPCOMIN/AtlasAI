# AtlasAI

AtlasAI is a K3s-first, zero-trust infrastructure control plane for building an encrypted global node network. This repository contains:

- `apps/api`: Atlas control-plane API with REST and SSE streams.
- `apps/console`: war-room web console for global network visibility.
- `packages/contracts`: shared Atlas domain models.
- `infra/k8s/base`: Kustomize-ready manifests for K3s.
- `scripts`: bootstrap scripts for Azure control-plane and Aliyun edge workers.

## Architecture

- K3s runs only on the NetBird overlay network.
- Azure hosts the single K3s server and core Atlas services.
- Aliyun joins as an edge worker with `NoSchedule` taints for explicit lightweight workloads only.
- Monitoring uses VictoriaMetrics + vmalert + Alertmanager.
- Admin access uses public web entry + overlay-only admin access.

## Quick Start

1. Install Node.js 20+ and `pnpm`.
2. Run `pnpm install`.
3. Run `pnpm dev`.
4. Open the console on `http://localhost:5173`.
5. Read `docs/architecture.md` before touching the K3s manifests.

## CLI Operations

AtlasAI provides CLI operations through `atlas`:

- `pnpm --filter @atlasai/cli build`
- `node apps/cli/dist/index.js health`
- `node apps/cli/dist/index.js overview`
- `node apps/cli/dist/index.js nodes list`
- `node apps/cli/dist/index.js nodes set-health <node-id> degraded`
- `node apps/cli/dist/index.js workloads list`
- `node apps/cli/dist/index.js workloads set-status <workload-id> rolling`
- `node apps/cli/dist/index.js incidents list`
- `node apps/cli/dist/index.js incidents create P3 node atlas-aliyun-edge-01 "manual check"`
- `node apps/cli/dist/index.js incidents ack <incident-id>`
- `node apps/cli/dist/index.js incidents resolve <incident-id>`
- `node apps/cli/dist/index.js stream`

You can point the CLI to another control plane with `ATLAS_API_URL`.

## Production Deployment

- Server runbook: `docs/deploy-azure.md`
- Aliyun edge runbook: `docs/deploy-aliyun-edge.md`
- Nginx site template: `infra/nginx/atlas.zxy.one.conf`
- Automation script: `scripts/deploy-to-azure.sh`

## Repository Status

This is a v1 foundation implementation. It includes a working control-plane API, real-time console, and deployment scaffolding for the infrastructure plan. Production secrets, cloud DNS, and image publishing are intentionally left as environment-specific setup.
