# AtlasAI Architecture

## Control Plane

- `apps/api` is the Atlas control-plane API. It owns the Atlas domain model, incident stream, and external notification ingress path.
- `apps/console` is the tactical web surface. It consumes the API snapshot and SSE stream, then renders the global overlay, cluster state, and incident flow.
- `packages/contracts` keeps the shared TypeScript interfaces aligned across API and UI.

## K3s Topology

- Azure runs the only `k3s server`.
- The K3s server binds to the NetBird overlay address and should not expose the Kubernetes API on public addresses.
- Aliyun joins as a `k3s agent` with `edge=true` and `relay=true` labels and `edge=true:NoSchedule` taint.
- Future nodes join through the overlay and are segmented with labels such as `compute-lite`, `storage-lite`, and `gpu`.

## Core Platform Services

- `Postgres` stores control-plane metadata and Authelia state.
- `NATS` carries low-latency internal events.
- `VictoriaMetrics`, `vmalert`, and `Alertmanager` drive metrics and alerts.
- `Authelia` protects the public console entry.
- `step-ca` handles short-lived internal certificates.
- `NetBird` management, signal, and relay services establish the encrypted overlay.

## Deployment Sequence

1. Install NetBird on Azure and Aliyun, confirm stable overlay IPs.
2. Run `scripts/bootstrap-k3s-server.sh` on Azure with the Azure overlay IP and shared `K3S_TOKEN`.
3. Run `scripts/bootstrap-k3s-agent.sh` on Aliyun using the Azure overlay API endpoint.
4. Apply the Kustomize base: `kubectl apply -k infra/k8s/base`.
5. Replace every placeholder in `infra/k8s/base/secrets.example.yaml` before applying real secrets.
6. Point DNS to the public ingress and connect Authelia and NetBird to the chosen IdP.

## Operational Defaults

- Atlas v1 intentionally keeps storage local and lightweight.
- Edge nodes are opt-in scheduling targets only.
- Alerting fans out through Feishu, email, and generic webhooks.
- The UI is designed around live operational state, not static CRUD screens.

