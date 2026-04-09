import { useEffect, useMemo, useState } from "react";
import type {
  AtlasEvent,
  AtlasIncident,
  AtlasNode,
  AtlasRegionLink,
  AtlasSnapshot,
  AtlasWorkload
} from "@atlasai/contracts";
import { Panel } from "./components/Panel";
import { GlobeMesh } from "./components/GlobeMesh";

const apiBase = import.meta.env.VITE_ATLAS_API_BASE_URL ?? "";

const stagePoints: Record<string, { x: number; y: number }> = {
  "Azure / West Europe": { x: 24, y: 29 },
  "Frankfurt Edge": { x: 28, y: 31 },
  "Aliyun / Hangzhou": { x: 73, y: 41 }
};

const sectionOrder = [
  "Overview",
  "Network",
  "Cluster",
  "Deployments",
  "Models",
  "Alerts",
  "Policies"
] as const;

type Section = (typeof sectionOrder)[number];

const toneClass = (value: "neutral" | "good" | "warning" | "critical") =>
  ({
    neutral: "tone-neutral",
    good: "tone-good",
    warning: "tone-warning",
    critical: "tone-critical"
  })[value];

const healthClass = (health: string) =>
  ({
    healthy: "tone-good",
    provisioning: "tone-neutral",
    degraded: "tone-warning",
    offline: "tone-critical",
    stable: "tone-good",
    rolling: "tone-warning",
    open: "tone-critical",
    acked: "tone-warning",
    resolved: "tone-good",
    optimal: "tone-good",
    watch: "tone-warning",
    unstable: "tone-critical"
  })[health] ?? "tone-neutral";

async function fetchSnapshot(): Promise<AtlasSnapshot> {
  const response = await fetch(`${apiBase}/api/overview`);
  if (!response.ok) {
    throw new Error(`Failed to load Atlas snapshot (${response.status})`);
  }
  return (await response.json()) as AtlasSnapshot;
}

export function App() {
  const [snapshot, setSnapshot] = useState<AtlasSnapshot | null>(null);
  const [activeSection, setActiveSection] = useState<Section>("Overview");
  const [lastEvent, setLastEvent] = useState<AtlasEvent | null>(null);

  useEffect(() => {
    let mounted = true;

    fetchSnapshot()
      .then((data) => {
        if (mounted) {
          setSnapshot(data);
        }
      })
      .catch((error) => {
        console.error(error);
      });

    const stream = new EventSource(`${apiBase}/api/stream`);
    stream.addEventListener("snapshot", (event) => {
      if (!mounted) {
        return;
      }

      const nextSnapshot = JSON.parse((event as MessageEvent).data) as AtlasSnapshot;
      setSnapshot(nextSnapshot);
    });
    stream.addEventListener("atlas-event", (event) => {
      const parsed = JSON.parse((event as MessageEvent).data) as AtlasEvent;
      setLastEvent(parsed);
      setSnapshot((current) =>
        current
          ? {
              ...current,
              events: [parsed, ...current.events].slice(0, 24)
            }
          : current
      );
    });

    return () => {
      mounted = false;
      stream.close();
    };
  }, []);

  const regions = useMemo(
    () =>
      Array.from(new Set((snapshot?.nodes ?? []).map((node) => node.region))).map((region) => ({
        name: region,
        nodes: snapshot?.nodes.filter((node) => node.region === region) ?? []
      })),
    [snapshot]
  );

  if (!snapshot) {
    return (
      <main className="loading-shell">
        <div className="loading-shell__core">
          <span className="loading-shell__pulse" />
          <p>Bootstrapping AtlasAI tactical surface...</p>
        </div>
      </main>
    );
  }

  return (
    <main className="app-shell">
      <div className="app-shell__grain" />
      <aside className="sidebar">
        <div>
          <p className="sidebar__eyebrow">AtlasAI / K3s Command Mesh</p>
          <h1>Encrypted Global Infrastructure</h1>
          <p className="sidebar__lede">
            K3s control plane on Azure. Edge ingress and relay posture anchored in Hangzhou.
          </p>
        </div>
        <nav className="section-nav">
          {sectionOrder.map((section) => (
            <button
              key={section}
              className={section === activeSection ? "section-nav__item is-active" : "section-nav__item"}
              onClick={() => setActiveSection(section)}
              type="button"
            >
              {section}
            </button>
          ))}
        </nav>
        <div className="sidebar__foot">
          <span className="status-pill tone-good">Overlay Secured</span>
          <span className="status-pill tone-neutral">K3s Single-Server</span>
          <span className="status-pill tone-warning">Edge Watch</span>
        </div>
      </aside>

      <section className="viewport">
        <header className="topbar">
          <div>
            <p className="eyebrow">Global War Room</p>
            <h2>{activeSection}</h2>
          </div>
          <div className="topbar__meta">
            <span>{new Date(snapshot.generatedAt).toLocaleString()}</span>
            <span>{snapshot.summary.connectedNodes} active nodes</span>
            <span>{snapshot.summary.openIncidents} open incidents</span>
            {lastEvent ? <span className="topbar__event">Last event: {lastEvent.type}</span> : null}
          </div>
        </header>

        <section className="metric-strip">
          {snapshot.metricCards.map((card) => (
            <article key={card.label} className={`metric-card ${toneClass(card.tone)}`}>
              <p>{card.label}</p>
              <strong>{card.value}</strong>
              <span>{card.delta}</span>
            </article>
          ))}
        </section>

        <section className="hero-grid">
          <Panel eyebrow="Global Surface" title="Overlay Theater" action="WireGuard / NetBird">
            <div className="stage">
              <svg className="stage__mesh" viewBox="0 0 100 60" preserveAspectRatio="none">
                <defs>
                  <linearGradient id="link" x1="0%" x2="100%">
                    <stop offset="0%" stopColor="#49e6c9" stopOpacity="0.2" />
                    <stop offset="50%" stopColor="#9ef6ff" stopOpacity="0.95" />
                    <stop offset="100%" stopColor="#49e6c9" stopOpacity="0.2" />
                  </linearGradient>
                </defs>
                {snapshot.links.map((link) => {
                  const source = stagePoints[link.sourceRegion];
                  const target = stagePoints[link.targetRegion];

                  if (!source || !target) {
                    return null;
                  }

                  return (
                    <line
                      key={`${link.sourceRegion}-${link.targetRegion}`}
                      className={`stage__line stage__line--${link.status}`}
                      x1={source.x}
                      x2={target.x}
                      y1={source.y}
                      y2={target.y}
                    />
                  );
                })}
                {regions.map((region) => {
                  const point = stagePoints[region.name];
                  if (!point) {
                    return null;
                  }

                  return (
                    <g key={region.name}>
                      <circle className="stage__pulse" cx={point.x} cy={point.y} r="3.1" />
                      <circle className="stage__core" cx={point.x} cy={point.y} r="1.2" />
                    </g>
                  );
                })}
              </svg>
              <div className="stage__legend">
                {regions.map((region) => (
                  <div key={region.name} className="stage__legend-row">
                    <div>
                      <strong>{region.name}</strong>
                      <span>{region.nodes.length} node(s)</span>
                    </div>
                    <div className="stage__legend-stats">
                      <span>CPU {Math.round(average(region.nodes.map((node) => node.resourceSnapshot.cpu)))}%</span>
                      <span>
                        Health {region.nodes.filter((node) => node.health === "healthy").length}/
                        {region.nodes.length}
                      </span>
                    </div>
                  </div>
                ))}
              </div>
            </div>
          </Panel>

          <Panel eyebrow="Live Incident Flow" title="Priority Escalation" action="Feishu / Email / Webhook" tone="critical">
            <div className="incident-stream">
              {snapshot.incidents.map((incident) => (
                <article key={incident.id} className="incident-card">
                  <div className="incident-card__head">
                    <span className={`status-pill ${healthClass(incident.status)}`}>{incident.status}</span>
                    <strong>{incident.severity}</strong>
                  </div>
                  <h4>{incident.summary}</h4>
                  <p>{incident.sourceRef}</p>
                  <footer>
                    <span>{incident.category}</span>
                    <span>{incident.notifyChannels.join(" · ")}</span>
                  </footer>
                </article>
              ))}
            </div>
          </Panel>
        </section>

        <section className="workspace-grid">
          <div className="workspace-grid__main">
            {activeSection === "Overview" ? (
              <OverviewSection snapshot={snapshot} />
            ) : activeSection === "Network" ? (
              <NetworkSection links={snapshot.links} nodes={snapshot.nodes} />
            ) : activeSection === "Cluster" ? (
              <ClusterSection nodes={snapshot.nodes} />
            ) : activeSection === "Deployments" ? (
              <WorkloadSection title="Deployment Matrix" workloads={snapshot.workloads} filter="service" />
            ) : activeSection === "Models" ? (
              <WorkloadSection title="Model Runtime Grid" workloads={snapshot.workloads} filter="model" />
            ) : activeSection === "Alerts" ? (
              <AlertsSection incidents={snapshot.incidents} />
            ) : (
              <PoliciesSection />
            )}
          </div>
          <div className="workspace-grid__rail">
            <Panel eyebrow="Realtime Feed" title="Control Events" action={`${snapshot.events.length} retained`}>
              <div className="feed">
                {snapshot.events.map((event) => (
                  <article key={event.id} className="feed__event">
                    <span
                      className={`feed__type ${healthClass(
                        event.type.includes("incident") ? "open" : "stable"
                      )}`}
                    >
                      {event.type}
                    </span>
                    <p>{Object.entries(event.payload).map(([key, value]) => `${key}: ${value}`).join(" · ")}</p>
                    <time>{new Date(event.timestamp).toLocaleTimeString()}</time>
                  </article>
                ))}
              </div>
            </Panel>
            <Panel eyebrow="Ingress Heat" title="Regional Latency Bands" action={`${snapshot.summary.ingressLatencyMs} ms`}>
              <div className="latency-bars">
                {snapshot.links.map((link) => (
                  <div key={`${link.sourceRegion}-${link.targetRegion}`} className="latency-bars__row">
                    <p>
                      {link.sourceRegion} <span>to</span> {link.targetRegion}
                    </p>
                    <div className="latency-bars__track">
                      <div
                        className={`latency-bars__fill latency-bars__fill--${link.status}`}
                        style={{ width: `${Math.min((link.latencyMs / 240) * 100, 100)}%` }}
                      />
                    </div>
                    <strong>{link.latencyMs} ms</strong>
                  </div>
                ))}
              </div>
            </Panel>
          </div>
        </section>
      </section>
    </main>
  );
}

function OverviewSection({ snapshot }: { snapshot: AtlasSnapshot }) {
  return (
    <div className="section-grid">
      <Panel eyebrow="Cluster Pulse" title="K3s Occupancy Matrix" action="single-server / edge worker">
        <div className="occupancy-grid">
          {snapshot.nodes.map((node) => (
            <article key={node.id} className="occupancy-card">
              <div className="occupancy-card__header">
                <h4>{node.name}</h4>
                <span className={`status-pill ${healthClass(node.health)}`}>{node.health}</span>
              </div>
              <div className="spark">
                {[node.resourceSnapshot.cpu, node.resourceSnapshot.memory, node.resourceSnapshot.disk].map(
                  (value, index) => (
                    <span key={index} style={{ height: `${value}%` }} />
                  )
                )}
              </div>
              <dl>
                <div>
                  <dt>CPU</dt>
                  <dd>{node.resourceSnapshot.cpu}%</dd>
                </div>
                <div>
                  <dt>Memory</dt>
                  <dd>{node.resourceSnapshot.memory}%</dd>
                </div>
                <div>
                  <dt>Pods</dt>
                  <dd>{node.resourceSnapshot.pods}</dd>
                </div>
              </dl>
            </article>
          ))}
        </div>
      </Panel>
      <Panel eyebrow="Runtime Inventory" title="Atlas Workload Surface" action={`${snapshot.workloads.length} workloads`}>
        <div className="table-stack">
          {snapshot.workloads.map((workload) => (
            <article key={workload.id} className="table-stack__row">
              <div>
                <h4>{workload.name}</h4>
                <p>{workload.image}</p>
              </div>
              <div className="table-stack__meta">
                <span>{workload.kind}</span>
                <span>{workload.runtime}</span>
                <span className={`status-pill ${healthClass(workload.status)}`}>{workload.status}</span>
              </div>
            </article>
          ))}
        </div>
      </Panel>
    </div>
  );
}

function NetworkSection({
  links,
  nodes
}: {
  links: AtlasRegionLink[];
  nodes: AtlasNode[];
}) {
  return (
    <div className="section-grid">
      <Panel eyebrow="Planetary Mesh" title="Globe Node and Link Surface" action="Node pulse / encrypted paths" tone="accent">
        <GlobeMesh links={links} nodes={nodes} />
      </Panel>
      <Panel eyebrow="Inter-Region Paths" title="Encrypted Transport Ledger" action="Overlay only">
        <div className="table-stack">
          {links.map((link) => (
            <article key={`${link.sourceRegion}-${link.targetRegion}`} className="table-stack__row">
              <div>
                <h4>
                  {link.sourceRegion} <span>→</span> {link.targetRegion}
                </h4>
                <p>
                  {link.throughputMbps} Mbps / {link.packetLoss}% loss
                </p>
              </div>
              <div className="table-stack__meta">
                <span>{link.latencyMs} ms</span>
                <span className={`status-pill ${healthClass(link.status)}`}>{link.status}</span>
              </div>
            </article>
          ))}
          {nodes.map((node) => (
            <article key={node.id} className="table-stack__row">
              <div>
                <h4>{node.name}</h4>
                <p>
                  {node.overlayIp} / {node.region}
                </p>
              </div>
              <div className="table-stack__meta">
                <span>{node.roles.join(" · ")}</span>
                <span className={`status-pill ${healthClass(node.health)}`}>{node.health}</span>
              </div>
            </article>
          ))}
        </div>
      </Panel>
    </div>
  );
}

function ClusterSection({ nodes }: { nodes: AtlasNode[] }) {
  return (
    <Panel eyebrow="Scheduling Envelope" title="Control and Edge Node Matrix" action="taints / selectors">
      <div className="cluster-matrix">
        {nodes.map((node) => (
          <article key={node.id} className="cluster-matrix__card">
            <header>
              <div>
                <p>{node.k8sNodeName}</p>
                <h4>{node.region}</h4>
              </div>
              <span className={`status-pill ${healthClass(node.health)}`}>{node.health}</span>
            </header>
            <div className="cluster-matrix__labels">
              {Object.entries(node.labels).map(([key, value]) => (
                <span key={key}>
                  {key}={value}
                </span>
              ))}
            </div>
            <footer>
              <strong>
                {node.capacity.cpu}c / {node.capacity.memoryGb}Gi
              </strong>
              <span>{node.roles.join(" · ")}</span>
            </footer>
          </article>
        ))}
      </div>
    </Panel>
  );
}

function WorkloadSection({
  title,
  workloads,
  filter
}: {
  title: string;
  workloads: AtlasWorkload[];
  filter: AtlasWorkload["kind"];
}) {
  const visible = workloads.filter((item) => item.kind === filter);

  return (
    <Panel eyebrow="Rollout Surface" title={title} action={`${visible.length} items`}>
      <div className="workload-grid">
        {visible.map((workload) => (
          <article key={workload.id} className="workload-card">
            <header>
              <h4>{workload.name}</h4>
              <span className={`status-pill ${healthClass(workload.status)}`}>{workload.status}</span>
            </header>
            <p>{workload.image}</p>
            <dl>
              <div>
                <dt>Namespace</dt>
                <dd>{workload.namespace}</dd>
              </div>
              <div>
                <dt>Exposure</dt>
                <dd>{workload.exposure}</dd>
              </div>
              <div>
                <dt>Target</dt>
                <dd>{Object.entries(workload.targetSelector).map(([key, value]) => `${key}=${value}`).join(", ")}</dd>
              </div>
            </dl>
          </article>
        ))}
      </div>
    </Panel>
  );
}

function AlertsSection({ incidents }: { incidents: AtlasIncident[] }) {
  return (
    <Panel eyebrow="Incident Ledger" title="Priority Channels and Acknowledgements" action="P1-P4">
      <div className="table-stack">
        {incidents.map((incident) => (
          <article key={incident.id} className="table-stack__row table-stack__row--rich">
            <div>
              <div className="inline-head">
                <span className={`status-pill ${healthClass(incident.status)}`}>{incident.status}</span>
                <strong>{incident.severity}</strong>
              </div>
              <h4>{incident.summary}</h4>
              <p>{incident.timeline[0]?.message}</p>
            </div>
            <div className="table-stack__meta">
              <span>{incident.category}</span>
              <span>{incident.notifyChannels.join(" · ")}</span>
            </div>
          </article>
        ))}
      </div>
    </Panel>
  );
}

function PoliciesSection() {
  return (
    <div className="section-grid">
      <Panel eyebrow="Access Model" title="Zero-Trust Routing" action="NetBird groups / step-ca mTLS">
        <div className="policy-list">
          <article>
            <strong>atlas-admins</strong>
            <p>Full overlay admin access to K3s API, SSH and diagnostics through private ingress only.</p>
          </article>
          <article>
            <strong>edge-workers</strong>
            <p>Only receive explicitly tolerated lightweight jobs, relay agents and health probes.</p>
          </article>
          <article>
            <strong>public-console</strong>
            <p>Web ingress terminates at Traefik and forwards into Authelia-protected Atlas Console.</p>
          </article>
        </div>
      </Panel>
      <Panel eyebrow="Operational Rulepack" title="Control Defaults" action="single-admin / RBAC-ready">
        <div className="policy-list">
          <article>
            <strong>Platform isolation</strong>
            <p>Core platform workloads target only control nodes via `tier=control` selectors.</p>
          </article>
          <article>
            <strong>Event-first logging</strong>
            <p>Diagnostic snapshots are on-demand. No heavy ELK or Loki stack in v1.</p>
          </article>
          <article>
            <strong>Overlay-bound cluster plane</strong>
            <p>K3s advertise and join addresses stay on the encrypted WireGuard overlay.</p>
          </article>
        </div>
      </Panel>
    </div>
  );
}

function average(values: number[]) {
  return values.reduce((sum, value) => sum + value, 0) / Math.max(values.length, 1);
}
