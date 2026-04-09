# Aliyun Edge Node Deployment (AtlasAI v1)

This runbook joins a low-spec Aliyun server into the AtlasAI encrypted K3s mesh as an edge worker.

## 1. Prerequisites

- Aliyun Linux host with SSH access.
- Atlas control plane already running on Azure.
- NetBird management endpoint and setup key available.
- Shared `K3S_TOKEN` from the Azure control plane.

## 2. Install NetBird and Join Overlay

```bash
curl -fsSL https://pkgs.netbird.io/install.sh | sudo bash
sudo netbird up --management-url https://netbird.atlas.zxy.one --setup-key <NETBIRD_SETUP_KEY>
netbird status
```

Capture the overlay IP from `netbird status` (example: `100.70.2.15`).

## 3. Join K3s as Edge Agent

On Aliyun:

```bash
export K3S_URL=https://<AZURE_OVERLAY_IP>:6443
export K3S_TOKEN=<K3S_TOKEN>
export NETBIRD_OVERLAY_IP=<ALIYUN_OVERLAY_IP>
export ATLAS_REGION=cn-east

curl -fsSL https://raw.githubusercontent.com/your-org/atlasai/main/scripts/bootstrap-k3s-agent.sh -o bootstrap-k3s-agent.sh
chmod +x bootstrap-k3s-agent.sh
./bootstrap-k3s-agent.sh
```

## 4. Enforce Edge Scheduling Constraints

On Azure control plane:

```bash
kubectl label node <aliyun-node-name> edge=true relay=true topology.atlas/overlay=true --overwrite
kubectl taint node <aliyun-node-name> edge=true:NoSchedule --overwrite
kubectl get node <aliyun-node-name> --show-labels
kubectl describe node <aliyun-node-name> | rg -n "Taints|edge=true"
```

## 5. Validate from Atlas CLI

```bash
atlas nodes list
atlas links list
atlas workloads list
```

## 6. Deploy Edge Runtime Workloads

```bash
kubectl apply -f infra/k8s/base/edge-runtime.yaml
kubectl -n atlas-runtime get pods -o wide
```

Check pods are scheduled onto the edge worker only when `tolerations + nodeSelector(edge=true)` are present.

## 7. Rollback

On Azure:

```bash
kubectl drain <aliyun-node-name> --ignore-daemonsets --delete-emptydir-data
kubectl delete node <aliyun-node-name>
```

On Aliyun:

```bash
sudo /usr/local/bin/k3s-agent-uninstall.sh
sudo netbird down
```

