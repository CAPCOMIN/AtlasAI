import { EventEmitter } from "node:events";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import Fastify from "fastify";
import cors from "@fastify/cors";
import fastifyStatic from "@fastify/static";
import type {
  AtlasEvent,
  AtlasIncident,
  AtlasNode,
  AtlasRegionLink,
  AtlasSnapshot,
  AtlasWorkload,
  IncidentSeverity,
  NodeHealth,
  WorkloadStatus
} from "@atlasai/contracts";

const random = (min: number, max: number) =>
  Math.round((Math.random() * (max - min) + min) * 10) / 10;

const now = () => new Date().toISOString();

const clone = <T>(value: T): T => JSON.parse(JSON.stringify(value)) as T;

interface PersistedState {
  nodes: AtlasNode[];
  workloads: AtlasWorkload[];
  incidents: AtlasIncident[];
  events: AtlasEvent[];
}

const initialNodes = (): AtlasNode[] => [
  {
    id: "node-azure-control-01",
    name: "atlas-azure-control-01",
    region: "Azure / West Europe",
    roles: ["control", "compute-lite"],
    labels: { region: "eu-west", tier: "control", edge: "false" },
    overlayIp: "100.70.0.10",
    k8sNodeName: "azure-control-01",
    health: "healthy",
    capacity: { cpu: 2, memoryGb: 4, diskGb: 64 },
    lastSeenAt: now(),
    resourceSnapshot: { cpu: 48, memory: 61, disk: 52, pods: 18 }
  },
  {
    id: "node-aliyun-edge-01",
    name: "atlas-aliyun-edge-01",
    region: "Aliyun / Hangzhou",
    roles: ["edge", "relay"],
    labels: { region: "cn-east", tier: "edge", edge: "true", relay: "true" },
    overlayIp: "100.70.2.15",
    k8sNodeName: "aliyun-edge-01",
    health: "healthy",
    capacity: { cpu: 2, memoryGb: 2, diskGb: 40 },
    lastSeenAt: now(),
    resourceSnapshot: { cpu: 34, memory: 42, disk: 38, pods: 6 }
  },
  {
    id: "node-fra-probe-01",
    name: "atlas-fra-probe-01",
    region: "Frankfurt Edge",
    roles: ["edge", "compute-lite"],
    labels: { region: "eu-central", tier: "probe", edge: "true" },
    overlayIp: "100.70.3.24",
    k8sNodeName: "fra-probe-01",
    health: "provisioning",
    capacity: { cpu: 4, memoryGb: 8, diskGb: 80 },
    lastSeenAt: now(),
    resourceSnapshot: { cpu: 12, memory: 18, disk: 24, pods: 2 }
  }
];

const initialWorkloads = (): AtlasWorkload[] => [
  {
    id: "wk-atlas-api",
    kind: "platform",
    runtime: "k8s-deployment",
    name: "atlas-api",
    image: "ghcr.io/atlasai/api:0.1.0",
    namespace: "atlas-system",
    replicas: 1,
    targetSelector: { tier: "control" },
    exposure: "internal",
    resources: {
      cpuRequest: "100m",
      memoryRequest: "192Mi",
      cpuLimit: "500m",
      memoryLimit: "512Mi"
    },
    secretRefs: ["atlas-api-env"],
    region: "Azure / West Europe",
    status: "stable"
  },
  {
    id: "wk-atlas-console",
    kind: "platform",
    runtime: "k8s-deployment",
    name: "atlas-console",
    image: "ghcr.io/atlasai/console:0.1.0",
    namespace: "atlas-system",
    replicas: 1,
    targetSelector: { tier: "control" },
    exposure: "public",
    resources: {
      cpuRequest: "100m",
      memoryRequest: "128Mi",
      cpuLimit: "400m",
      memoryLimit: "256Mi"
    },
    secretRefs: ["atlas-console-env"],
    region: "Azure / West Europe",
    status: "stable"
  },
  {
    id: "wk-region-cache",
    kind: "service",
    runtime: "k8s-deployment",
    name: "atlas-region-cache",
    image: "ghcr.io/atlasai/services/region-cache:0.1.0",
    namespace: "atlas-runtime",
    replicas: 1,
    targetSelector: { edge: "true", relay: "true" },
    exposure: "internal",
    resources: {
      cpuRequest: "80m",
      memoryRequest: "96Mi",
      cpuLimit: "250m",
      memoryLimit: "192Mi"
    },
    secretRefs: [],
    region: "Aliyun / Hangzhou",
    status: "stable"
  },
  {
    id: "wk-embedder-edge",
    kind: "model",
    runtime: "k8s-deployment",
    name: "bge-small-embedder",
    image: "ghcr.io/atlasai/models/bge-small:0.1.0",
    namespace: "atlas-runtime",
    replicas: 1,
    targetSelector: { edge: "true" },
    exposure: "internal",
    resources: {
      cpuRequest: "250m",
      memoryRequest: "384Mi",
      cpuLimit: "1000m",
      memoryLimit: "1Gi"
    },
    secretRefs: ["atlas-model-registry"],
    region: "Aliyun / Hangzhou",
    status: "rolling"
  },
  {
    id: "wk-incident-drain",
    kind: "job",
    runtime: "k8s-job",
    name: "incident-log-snapshot",
    image: "ghcr.io/atlasai/jobs/log-snapshot:0.1.0",
    namespace: "atlas-runtime",
    replicas: 1,
    targetSelector: { tier: "control" },
    exposure: "admin-only",
    resources: {
      cpuRequest: "50m",
      memoryRequest: "128Mi"
    },
    secretRefs: [],
    region: "Azure / West Europe",
    status: "stable"
  }
];

const initialLinks = (): AtlasRegionLink[] => [
  {
    sourceRegion: "Azure / West Europe",
    targetRegion: "Aliyun / Hangzhou",
    latencyMs: 172,
    packetLoss: 0.2,
    throughputMbps: 68,
    status: "watch"
  },
  {
    sourceRegion: "Azure / West Europe",
    targetRegion: "Frankfurt Edge",
    latencyMs: 24,
    packetLoss: 0,
    throughputMbps: 410,
    status: "optimal"
  },
  {
    sourceRegion: "Aliyun / Hangzhou",
    targetRegion: "Frankfurt Edge",
    latencyMs: 196,
    packetLoss: 1.1,
    throughputMbps: 42,
    status: "unstable"
  }
];

const initialIncidents = (): AtlasIncident[] => [
  {
    id: "inc-1001",
    severity: "P2",
    category: "network",
    sourceRef: "Aliyun / Hangzhou",
    summary: "Overlay RTT exceeded regional watch threshold for 4 minutes.",
    status: "open",
    startedAt: now(),
    updatedAt: now(),
    notifyChannels: ["feishu", "email", "webhook"],
    timeline: [
      { at: now(), message: "Packet loss crossed 1.0% on asia relay path." },
      { at: now(), message: "Alert forwarded to Feishu and on-call email." }
    ]
  },
  {
    id: "inc-1000",
    severity: "P4",
    category: "deployment",
    sourceRef: "wk-embedder-edge",
    summary: "Model rollout waiting for edge toleration verification.",
    status: "acked",
    startedAt: now(),
    updatedAt: now(),
    ackedBy: "atlas-admin",
    notifyChannels: ["feishu"],
    timeline: [
      { at: now(), message: "Pending rollout observed on aliyun edge worker." },
      { at: now(), message: "Acked by atlas-admin." }
    ]
  }
];

class AtlasControlPlane {
  private readonly emitter = new EventEmitter();
  private snapshot: AtlasSnapshot;
  private readonly ticker: NodeJS.Timeout;
  private readonly stateFile: string;

  constructor() {
    this.stateFile =
      process.env.ATLAS_STATE_FILE ?? join(process.cwd(), "data", "atlas-state.json");
    this.snapshot = this.generateSnapshot();
    this.ticker = setInterval(() => this.tick(), 3000);
  }

  getSnapshot(): AtlasSnapshot {
    return clone(this.snapshot);
  }

  subscribe(listener: (event: AtlasEvent) => void) {
    this.emitter.on("atlas-event", listener);
    return () => this.emitter.off("atlas-event", listener);
  }

  acknowledgeIncident(incidentId: string, actor: string) {
    const incident = this.snapshot.incidents.find((item) => item.id === incidentId);
    if (!incident || incident.status === "resolved") {
      return false;
    }

    incident.status = "acked";
    incident.ackedBy = actor;
    incident.updatedAt = now();
    incident.timeline.unshift({
      at: now(),
      message: `Incident acknowledged by ${actor}.`
    });
    this.pushEvent({
      id: `evt-${Date.now()}`,
      type: "incident_acked",
      timestamp: now(),
      payload: {
        incidentId,
        action: "acknowledged",
        actor
      }
    });
    this.refreshSummary();
    return true;
  }

  resolveIncident(incidentId: string, actor: string) {
    const incident = this.snapshot.incidents.find((item) => item.id === incidentId);
    if (!incident || incident.status === "resolved") {
      return false;
    }

    incident.status = "resolved";
    incident.updatedAt = now();
    incident.timeline.unshift({
      at: now(),
      message: `Incident resolved by ${actor}.`
    });
    this.pushEvent({
      id: `evt-${Date.now()}`,
      type: "incident_resolved",
      timestamp: now(),
      payload: {
        incidentId,
        action: "resolved",
        actor
      }
    });
    this.refreshSummary();
    return true;
  }

  createManualIncident(input: {
    severity: IncidentSeverity;
    category: AtlasIncident["category"];
    sourceRef: string;
    summary: string;
  }) {
    const incident: AtlasIncident = {
      id: `inc-${Date.now()}`,
      severity: input.severity,
      category: input.category,
      sourceRef: input.sourceRef,
      summary: input.summary,
      status: "open",
      startedAt: now(),
      updatedAt: now(),
      notifyChannels: ["feishu", "email", "webhook"],
      timeline: [
        {
          at: now(),
          message: "Incident created by CLI/operator."
        }
      ]
    };

    this.snapshot.incidents.unshift(incident);
    this.snapshot.incidents = this.snapshot.incidents.slice(0, 8);
    this.pushEvent({
      id: `evt-${Date.now()}`,
      type: "incident_opened",
      timestamp: now(),
      payload: {
        incidentId: incident.id,
        severity: incident.severity,
        category: incident.category,
        sourceRef: incident.sourceRef
      }
    });
    this.refreshSummary();
    return incident;
  }

  setNodeHealth(nodeId: string, health: NodeHealth) {
    const node = this.snapshot.nodes.find((item) => item.id === nodeId);
    if (!node) {
      return false;
    }

    const previous = node.health;
    node.health = health;
    node.lastSeenAt = now();
    this.pushEvent({
      id: `evt-${Date.now()}`,
      type: health === "healthy" ? "node_recovered" : "node_degraded",
      timestamp: now(),
      payload: {
        node: node.name,
        nodeId: node.id,
        previousHealth: previous,
        health
      }
    });
    this.refreshSummary();
    return true;
  }

  setWorkloadStatus(workloadId: string, status: WorkloadStatus) {
    const workload = this.snapshot.workloads.find((item) => item.id === workloadId);
    if (!workload) {
      return false;
    }

    workload.status = status;
    this.pushEvent({
      id: `evt-${Date.now()}`,
      type: "workload_rollout_changed",
      timestamp: now(),
      payload: {
        workloadId: workload.id,
        name: workload.name,
        status
      }
    });
    this.refreshSummary();
    return true;
  }

  ingestAlertmanagerNotification(payload: Record<string, unknown>) {
    const alert = Array.isArray(payload.alerts) ? payload.alerts[0] : undefined;
    const labels = (alert?.labels as Record<string, string> | undefined) ?? {};
    const annotations = (alert?.annotations as Record<string, string> | undefined) ?? {};
    const incident: AtlasIncident = {
      id: `inc-${Date.now()}`,
      severity:
        labels.severity === "P1" || labels.severity === "P2" || labels.severity === "P3"
          ? labels.severity
          : "P4",
      category: "control-plane",
      sourceRef: labels.instance ?? labels.job ?? "alertmanager",
      summary: annotations.summary ?? labels.alertname ?? "External alert ingested",
      status: payload.status === "resolved" ? "resolved" : "open",
      startedAt: now(),
      updatedAt: now(),
      notifyChannels: ["feishu", "email", "webhook"],
      timeline: [
        {
          at: now(),
          message: `Alertmanager forwarded ${labels.alertname ?? "unnamed"} to Atlas API.`
        }
      ]
    };

    this.snapshot.incidents.unshift(incident);
    this.snapshot.incidents = this.snapshot.incidents.slice(0, 8);
    this.pushEvent({
      id: `evt-${Date.now()}`,
      type: incident.status === "resolved" ? "incident_resolved" : "incident_opened",
      timestamp: now(),
      payload: {
        incidentId: incident.id,
        alertname: labels.alertname ?? "external-alert",
        severity: incident.severity
      }
    });
    this.refreshSummary();
  }

  dispose() {
    clearInterval(this.ticker);
    this.persist();
  }

  private generateSnapshot(): AtlasSnapshot {
    const persisted = this.readPersistedState();
    const nodes = persisted?.nodes?.length ? persisted.nodes : initialNodes();
    const workloads = persisted?.workloads?.length ? persisted.workloads : initialWorkloads();
    const links = initialLinks();
    const incidents = persisted?.incidents?.length ? persisted.incidents : initialIncidents();
    const events: AtlasEvent[] = persisted?.events?.length
      ? persisted.events
      : [
          {
            id: "evt-boot-1",
            type: "node_joined",
            timestamp: now(),
            payload: { node: "atlas-aliyun-edge-01", region: "Aliyun / Hangzhou" }
          },
          {
            id: "evt-boot-2",
            type: "workload_rollout_changed",
            timestamp: now(),
            payload: { workload: "bge-small-embedder", status: "rolling" }
          }
        ];

    const snapshot: AtlasSnapshot = {
      generatedAt: now(),
      summary: {
        activeRegions: 3,
        connectedNodes: 2,
        openIncidents: incidents.filter((item) => item.status === "open").length,
        edgeLoad: 41,
        ingressLatencyMs: 124,
        modelCapacity: 63
      },
      metricCards: [
        {
          label: "Overlay Reachability",
          value: "99.94%",
          delta: "+0.03%",
          tone: "good"
        },
        {
          label: "Global Ingress RTT",
          value: "124 ms",
          delta: "-9 ms",
          tone: "good"
        },
        {
          label: "Control Plane Load",
          value: "61%",
          delta: "+8%",
          tone: "warning"
        },
        {
          label: "Tiny Model Capacity",
          value: "63%",
          delta: "+11%",
          tone: "neutral"
        }
      ],
      nodes,
      workloads,
      links,
      incidents,
      events
    };
    this.recomputeSummary(snapshot);
    return snapshot;
  }

  private tick() {
    const previousAliyunState = this.snapshot.nodes.find(
      (node) => node.id === "node-aliyun-edge-01"
    )?.health;

    this.snapshot.generatedAt = now();
    this.snapshot.nodes = this.snapshot.nodes.map((node) => ({
      ...node,
      lastSeenAt: now(),
      resourceSnapshot: {
        cpu: clamp(node.resourceSnapshot.cpu + random(-6, 7), 8, 92),
        memory: clamp(node.resourceSnapshot.memory + random(-4, 5), 12, 94),
        disk: clamp(node.resourceSnapshot.disk + random(-1, 2), 18, 91),
        pods: clamp(node.resourceSnapshot.pods + Math.round(random(-1, 1)), 1, 24)
      }
    }));

    this.snapshot.links = this.snapshot.links.map((link) => ({
      ...link,
      latencyMs: clamp(link.latencyMs + random(-12, 12), 18, 240),
      packetLoss: clamp(link.packetLoss + random(-0.3, 0.4), 0, 4.2),
      throughputMbps: clamp(link.throughputMbps + random(-18, 20), 22, 500),
      status:
        link.packetLoss > 1.4 || link.latencyMs > 185
          ? "unstable"
          : link.latencyMs > 120
            ? "watch"
            : "optimal"
    }));

    const degradedLink = this.snapshot.links.find((link) => link.status === "unstable");
    const aliNode = this.snapshot.nodes.find((node) => node.id === "node-aliyun-edge-01");
    if (aliNode) {
      aliNode.health = degradedLink ? "degraded" : "healthy";
      if (previousAliyunState && previousAliyunState !== aliNode.health) {
        this.pushEvent({
          id: `evt-${Date.now()}`,
          type: aliNode.health === "healthy" ? "node_recovered" : "node_degraded",
          timestamp: now(),
          payload: { node: aliNode.name, health: aliNode.health, region: aliNode.region }
        });
      }
    }

    if (Math.random() > 0.68) {
      this.createOrResolveIncident();
    }

    this.recomputeSummary(this.snapshot);

    this.snapshot.metricCards = [
      {
        label: "Overlay Reachability",
        value: `${(99.7 + Math.random() * 0.25).toFixed(2)}%`,
        delta: `${Math.random() > 0.5 ? "+" : "-"}${(Math.random() * 0.09).toFixed(2)}%`,
        tone: "good"
      },
      {
        label: "Global Ingress RTT",
        value: `${this.snapshot.summary.ingressLatencyMs} ms`,
        delta: `${Math.random() > 0.5 ? "+" : "-"}${Math.round(random(1, 12))} ms`,
        tone: this.snapshot.summary.ingressLatencyMs > 155 ? "warning" : "good"
      },
      {
        label: "Control Plane Load",
        value: `${this.snapshot.nodes[0]?.resourceSnapshot.memory ?? 0}%`,
        delta: `${Math.random() > 0.5 ? "+" : "-"}${Math.round(random(1, 9))}%`,
        tone: (this.snapshot.nodes[0]?.resourceSnapshot.memory ?? 0) > 76 ? "warning" : "neutral"
      },
      {
        label: "Tiny Model Capacity",
        value: `${this.snapshot.summary.modelCapacity}%`,
        delta: `${Math.random() > 0.5 ? "+" : "-"}${Math.round(random(1, 10))}%`,
        tone: this.snapshot.summary.modelCapacity < 30 ? "critical" : "neutral"
      }
    ];
    this.persist();
  }

  private createOrResolveIncident() {
    const openIncident = this.snapshot.incidents.find((item) => item.status === "open");
    if (openIncident && Math.random() > 0.52) {
      openIncident.status = "resolved";
      openIncident.updatedAt = now();
      openIncident.timeline.unshift({
        at: now(),
        message: "Atlas auto-remediation closed the incident."
      });
      this.pushEvent({
        id: `evt-${Date.now()}`,
        type: "incident_resolved",
        timestamp: now(),
        payload: { incidentId: openIncident.id, severity: openIncident.severity }
      });
      return;
    }

    const incident: AtlasIncident = {
      id: `inc-${Date.now()}`,
      severity: Math.random() > 0.5 ? "P3" : "P2",
      category: Math.random() > 0.5 ? "node" : "network",
      sourceRef: Math.random() > 0.5 ? "atlas-aliyun-edge-01" : "Azure / West Europe",
      summary:
        Math.random() > 0.5
          ? "Edge worker taint-blocked rollout queued for manual release window."
          : "Overlay loss crossed threshold on inter-region relay path.",
      status: "open",
      startedAt: now(),
      updatedAt: now(),
      notifyChannels: ["feishu", "email", "webhook"],
      timeline: [
        { at: now(), message: "Incident created by Atlas policy engine." },
        { at: now(), message: "Notification fan-out dispatched." }
      ]
    };
    this.snapshot.incidents.unshift(incident);
    this.snapshot.incidents = this.snapshot.incidents.slice(0, 8);
    this.pushEvent({
      id: `evt-${Date.now()}`,
      type: "incident_opened",
      timestamp: now(),
      payload: { incidentId: incident.id, severity: incident.severity, category: incident.category }
    });
    this.refreshSummary();
  }

  private pushEvent(event: AtlasEvent) {
    this.snapshot.events.unshift(event);
    this.snapshot.events = this.snapshot.events.slice(0, 24);
    this.persist();
    this.emitter.emit("atlas-event", event);
  }

  private recomputeSummary(target: AtlasSnapshot) {
    target.summary = {
      activeRegions: new Set(target.nodes.map((node) => node.region)).size,
      connectedNodes: target.nodes.filter((node) => node.health !== "offline").length,
      openIncidents: target.incidents.filter((item) => item.status === "open").length,
      edgeLoad:
        target.nodes
          .filter((node) => node.roles.includes("edge"))
          .reduce((sum, node) => sum + node.resourceSnapshot.cpu, 0) /
        Math.max(
          1,
          target.nodes.filter((node) => node.roles.includes("edge")).length
        ),
      ingressLatencyMs: Math.round(
        target.links.reduce((sum, link) => sum + link.latencyMs, 0) / target.links.length
      ),
      modelCapacity: clamp(
        100 -
          target.workloads
            .filter((item) => item.kind === "model")
            .reduce((sum, item) => sum + (item.status === "rolling" ? 37 : 18), 0),
        12,
        88
      )
    };
  }

  private refreshSummary() {
    this.recomputeSummary(this.snapshot);
    this.persist();
  }

  private readPersistedState(): PersistedState | null {
    try {
      if (!existsSync(this.stateFile)) {
        return null;
      }

      const raw = readFileSync(this.stateFile, "utf8");
      return JSON.parse(raw) as PersistedState;
    } catch {
      return null;
    }
  }

  private persist() {
    try {
      const directory = dirname(this.stateFile);
      mkdirSync(directory, { recursive: true });
      writeFileSync(
        this.stateFile,
        JSON.stringify(
          {
            nodes: this.snapshot.nodes,
            workloads: this.snapshot.workloads,
            incidents: this.snapshot.incidents,
            events: this.snapshot.events
          } satisfies PersistedState,
          null,
          2
        )
      );
    } catch {
      // Ignore persistence failures so the control plane stays available.
    }
  }
}

const clamp = (value: number, min: number, max: number) =>
  Math.min(Math.max(Math.round(value * 10) / 10, min), max);

const controlPlane = new AtlasControlPlane();

const app = Fastify({ logger: true });

await app.register(cors, {
  origin: true
});

const staticDir = process.env.ATLAS_STATIC_DIR;
if (staticDir) {
  await app.register(fastifyStatic, {
    root: staticDir,
    prefix: "/",
    wildcard: false
  });
}

app.get("/healthz", async () => ({ status: "ok", generatedAt: now() }));
app.get("/api/overview", async () => controlPlane.getSnapshot());
app.get("/api/nodes", async () => controlPlane.getSnapshot().nodes);
app.get("/api/workloads", async () => controlPlane.getSnapshot().workloads);
app.get("/api/links", async () => controlPlane.getSnapshot().links);
app.get("/api/incidents", async () => controlPlane.getSnapshot().incidents);

app.patch<{ Params: { nodeId: string }; Body: { health: NodeHealth } }>(
  "/api/nodes/:nodeId/health",
  async (request, reply) => {
    const allowed: NodeHealth[] = ["healthy", "degraded", "offline", "provisioning"];
    if (!allowed.includes(request.body?.health)) {
      return reply.code(400).send({ message: "Invalid node health value" });
    }

    const ok = controlPlane.setNodeHealth(request.params.nodeId, request.body.health);
    if (!ok) {
      return reply.code(404).send({ message: "Node not found" });
    }

    return { ok: true };
  }
);

app.patch<{ Params: { workloadId: string }; Body: { status: WorkloadStatus } }>(
  "/api/workloads/:workloadId/status",
  async (request, reply) => {
    const allowed: WorkloadStatus[] = ["stable", "rolling", "degraded"];
    if (!allowed.includes(request.body?.status)) {
      return reply.code(400).send({ message: "Invalid workload status value" });
    }

    const ok = controlPlane.setWorkloadStatus(request.params.workloadId, request.body.status);
    if (!ok) {
      return reply.code(404).send({ message: "Workload not found" });
    }

    return { ok: true };
  }
);

app.post<{
  Body: {
    severity: IncidentSeverity;
    category: AtlasIncident["category"];
    sourceRef: string;
    summary: string;
  };
}>("/api/incidents", async (request, reply) => {
  const allowedSeverity: IncidentSeverity[] = ["P1", "P2", "P3", "P4"];
  if (!allowedSeverity.includes(request.body?.severity)) {
    return reply.code(400).send({ message: "Invalid incident severity value" });
  }

  if (!request.body?.summary || !request.body?.sourceRef || !request.body?.category) {
    return reply.code(400).send({ message: "Missing incident fields" });
  }

  const incident = controlPlane.createManualIncident({
    severity: request.body.severity,
    category: request.body.category,
    sourceRef: request.body.sourceRef,
    summary: request.body.summary
  });
  return reply.code(201).send(incident);
});

app.post<{ Params: { incidentId: string } }>(
  "/api/incidents/:incidentId/ack",
  async (request, reply) => {
    const ok = controlPlane.acknowledgeIncident(request.params.incidentId, "atlas-admin");
    if (!ok) {
      return reply.code(404).send({ message: "Incident not found" });
    }

    return { ok: true };
  }
);

app.post<{ Params: { incidentId: string } }>(
  "/api/incidents/:incidentId/resolve",
  async (request, reply) => {
    const ok = controlPlane.resolveIncident(request.params.incidentId, "atlas-admin");
    if (!ok) {
      return reply.code(404).send({ message: "Incident not found" });
    }

    return { ok: true };
  }
);

app.post<{ Body: Record<string, unknown> }>("/api/notify/alertmanager", async (request) => {
  controlPlane.ingestAlertmanagerNotification(request.body ?? {});
  return { ok: true };
});

app.get("/api/stream", async (request, reply) => {
  reply.hijack();
  reply.raw.setHeader("Content-Type", "text/event-stream");
  reply.raw.setHeader("Cache-Control", "no-cache, no-transform");
  reply.raw.setHeader("Connection", "keep-alive");
  reply.raw.flushHeaders();

  const send = (event: AtlasEvent) => {
    reply.raw.write(`event: atlas-event\n`);
    reply.raw.write(`data: ${JSON.stringify(event)}\n\n`);
  };

  reply.raw.write(`event: snapshot\n`);
  reply.raw.write(`data: ${JSON.stringify(controlPlane.getSnapshot())}\n\n`);

  const unsubscribe = controlPlane.subscribe(send);
  const snapshotInterval = setInterval(() => {
    reply.raw.write(`event: snapshot\n`);
    reply.raw.write(`data: ${JSON.stringify(controlPlane.getSnapshot())}\n\n`);
  }, 3000);
  const heartbeat = setInterval(() => {
    reply.raw.write(`event: heartbeat\ndata: {"at":"${now()}"}\n\n`);
  }, 15000);

  request.raw.on("close", () => {
    clearInterval(snapshotInterval);
    clearInterval(heartbeat);
    unsubscribe();
  });
});

if (staticDir) {
  app.get("/*", async (request, reply) => {
    if (String(request.url).startsWith("/api/")) {
      return reply.code(404).send({ message: "Not found" });
    }

    return reply.sendFile("index.html");
  });
}

const port = Number(process.env.PORT ?? 8787);
const host = process.env.HOST ?? "0.0.0.0";

app.listen({ port, host }).catch((error) => {
  app.log.error(error);
  controlPlane.dispose();
  process.exit(1);
});
