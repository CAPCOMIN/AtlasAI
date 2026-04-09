export type NodeRole =
  | "control"
  | "relay"
  | "edge"
  | "compute-lite"
  | "storage-lite"
  | "gpu";

export type NodeHealth = "healthy" | "degraded" | "offline" | "provisioning";
export type WorkloadKind = "platform" | "service" | "model" | "job";
export type WorkloadRuntime = "k8s-deployment" | "k8s-job" | "daemon";
export type WorkloadStatus = "stable" | "rolling" | "degraded";
export type IncidentSeverity = "P1" | "P2" | "P3" | "P4";
export type IncidentStatus = "open" | "acked" | "resolved";
export type LinkStatus = "optimal" | "watch" | "unstable" | "offline";

export interface ResourceSnapshot {
  cpu: number;
  memory: number;
  disk: number;
  pods: number;
}

export interface AtlasNode {
  id: string;
  name: string;
  region: string;
  roles: NodeRole[];
  labels: Record<string, string>;
  overlayIp: string;
  k8sNodeName: string;
  health: NodeHealth;
  capacity: {
    cpu: number;
    memoryGb: number;
    diskGb: number;
  };
  lastSeenAt: string;
  resourceSnapshot: ResourceSnapshot;
}

export interface AtlasWorkload {
  id: string;
  kind: WorkloadKind;
  runtime: WorkloadRuntime;
  name: string;
  image: string;
  namespace: string;
  replicas: number;
  targetSelector: Record<string, string>;
  exposure: "internal" | "public" | "admin-only";
  resources: {
    cpuRequest: string;
    memoryRequest: string;
    cpuLimit?: string;
    memoryLimit?: string;
  };
  secretRefs: string[];
  region: string;
  status: WorkloadStatus;
}

export interface AtlasRegionLink {
  sourceRegion: string;
  targetRegion: string;
  latencyMs: number;
  packetLoss: number;
  status: LinkStatus;
  throughputMbps: number;
}

export interface AtlasIncident {
  id: string;
  severity: IncidentSeverity;
  category: "control-plane" | "node" | "network" | "deployment" | "model";
  sourceRef: string;
  summary: string;
  status: IncidentStatus;
  startedAt: string;
  updatedAt: string;
  ackedBy?: string;
  notifyChannels: string[];
  timeline: Array<{
    at: string;
    message: string;
  }>;
}

export interface AtlasMetricCard {
  label: string;
  value: string;
  delta: string;
  tone: "neutral" | "good" | "warning" | "critical";
}

export interface AtlasEvent {
  id: string;
  type:
    | "node_joined"
    | "node_degraded"
    | "node_recovered"
    | "workload_rollout_changed"
    | "overlay_link_changed"
    | "incident_opened"
    | "incident_acked"
    | "incident_resolved";
  timestamp: string;
  payload: Record<string, string | number | boolean>;
}

export interface AtlasSnapshot {
  generatedAt: string;
  summary: {
    activeRegions: number;
    connectedNodes: number;
    openIncidents: number;
    edgeLoad: number;
    ingressLatencyMs: number;
    modelCapacity: number;
  };
  metricCards: AtlasMetricCard[];
  nodes: AtlasNode[];
  workloads: AtlasWorkload[];
  links: AtlasRegionLink[];
  incidents: AtlasIncident[];
  events: AtlasEvent[];
}
