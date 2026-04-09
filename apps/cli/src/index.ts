#!/usr/bin/env node
import type {
  AtlasIncident,
  AtlasNode,
  AtlasSnapshot,
  AtlasWorkload,
  IncidentSeverity,
  NodeHealth,
  WorkloadStatus
} from "@atlasai/contracts";

const baseUrl = process.env.ATLAS_API_URL ?? "http://127.0.0.1:8787";
const args = process.argv.slice(2);

function print(value: unknown) {
  if (typeof value === "string") {
    process.stdout.write(`${value}\n`);
    return;
  }
  process.stdout.write(`${JSON.stringify(value, null, 2)}\n`);
}

async function request<T>(path: string, init?: RequestInit): Promise<T> {
  const hasBody = init?.body !== undefined;
  const response = await fetch(`${baseUrl}${path}`, {
    ...init,
    headers: {
      ...(hasBody ? { "content-type": "application/json" } : {}),
      ...(init?.headers ?? {})
    }
  });

  if (!response.ok) {
    const body = await response.text();
    throw new Error(`${response.status} ${response.statusText} ${body}`);
  }

  return (await response.json()) as T;
}

function usage() {
  print(`AtlasAI CLI

Usage:
  atlas health
  atlas overview
  atlas nodes list
  atlas nodes set-health <node-id> <healthy|degraded|offline|provisioning>
  atlas workloads list
  atlas workloads set-status <workload-id> <stable|rolling|degraded>
  atlas links list
  atlas incidents list
  atlas incidents create <P1|P2|P3|P4> <control-plane|node|network|deployment|model> <source-ref> <summary...>
  atlas incidents ack <incident-id>
  atlas incidents resolve <incident-id>
  atlas stream

Environment:
  ATLAS_API_URL (default: http://127.0.0.1:8787)
`);
}

function assertArg(value: string | undefined, message: string): string {
  if (!value) {
    throw new Error(message);
  }
  return value;
}

async function run() {
  const [command, subcommand, ...rest] = args;

  if (!command || command === "help" || command === "--help" || command === "-h") {
    usage();
    return;
  }

  if (command === "health") {
    const health = await request<Record<string, string>>("/healthz");
    print(health);
    return;
  }

  if (command === "overview") {
    const overview = await request<AtlasSnapshot>("/api/overview");
    print({
      generatedAt: overview.generatedAt,
      summary: overview.summary,
      metricCards: overview.metricCards
    });
    return;
  }

  if (command === "nodes" && subcommand === "list") {
    const nodes = await request<AtlasNode[]>("/api/nodes");
    print(
      nodes.map((node) => ({
        id: node.id,
        name: node.name,
        region: node.region,
        health: node.health,
        overlayIp: node.overlayIp,
        roles: node.roles.join(",")
      }))
    );
    return;
  }

  if (command === "nodes" && subcommand === "set-health") {
    const nodeId = assertArg(rest[0], "node-id is required");
    const health = assertArg(rest[1], "health is required") as NodeHealth;
    await request<{ ok: true }>(`/api/nodes/${nodeId}/health`, {
      method: "PATCH",
      body: JSON.stringify({ health })
    });
    print(`node ${nodeId} health updated to ${health}`);
    return;
  }

  if (command === "workloads" && subcommand === "list") {
    const workloads = await request<AtlasWorkload[]>("/api/workloads");
    print(
      workloads.map((item) => ({
        id: item.id,
        kind: item.kind,
        runtime: item.runtime,
        name: item.name,
        status: item.status,
        target: Object.entries(item.targetSelector)
          .map(([k, v]) => `${k}=${v}`)
          .join(",")
      }))
    );
    return;
  }

  if (command === "workloads" && subcommand === "set-status") {
    const workloadId = assertArg(rest[0], "workload-id is required");
    const status = assertArg(rest[1], "status is required") as WorkloadStatus;
    await request<{ ok: true }>(`/api/workloads/${workloadId}/status`, {
      method: "PATCH",
      body: JSON.stringify({ status })
    });
    print(`workload ${workloadId} status updated to ${status}`);
    return;
  }

  if (command === "links" && subcommand === "list") {
    const links = await request<Array<Record<string, string | number>>>("/api/links");
    print(links);
    return;
  }

  if (command === "incidents" && subcommand === "list") {
    const incidents = await request<AtlasIncident[]>("/api/incidents");
    print(
      incidents.map((item) => ({
        id: item.id,
        severity: item.severity,
        category: item.category,
        status: item.status,
        sourceRef: item.sourceRef,
        summary: item.summary
      }))
    );
    return;
  }

  if (command === "incidents" && subcommand === "create") {
    const severity = assertArg(rest[0], "severity is required") as IncidentSeverity;
    const category = assertArg(
      rest[1],
      "category is required"
    ) as AtlasIncident["category"];
    const sourceRef = assertArg(rest[2], "source-ref is required");
    const summary = assertArg(rest.slice(3).join(" "), "summary is required");
    const incident = await request<AtlasIncident>("/api/incidents", {
      method: "POST",
      body: JSON.stringify({
        severity,
        category,
        sourceRef,
        summary
      })
    });
    print(incident);
    return;
  }

  if (command === "incidents" && subcommand === "ack") {
    const incidentId = assertArg(rest[0], "incident-id is required");
    await request<{ ok: true }>(`/api/incidents/${incidentId}/ack`, {
      method: "POST"
    });
    print(`incident ${incidentId} acknowledged`);
    return;
  }

  if (command === "incidents" && subcommand === "resolve") {
    const incidentId = assertArg(rest[0], "incident-id is required");
    await request<{ ok: true }>(`/api/incidents/${incidentId}/resolve`, {
      method: "POST"
    });
    print(`incident ${incidentId} resolved`);
    return;
  }

  if (command === "stream") {
    const response = await fetch(`${baseUrl}/api/stream`);
    if (!response.ok || !response.body) {
      throw new Error(`unable to open stream: ${response.status}`);
    }

    const decoder = new TextDecoder();
    const reader = response.body.getReader();
    let buffer = "";
    while (true) {
      const chunk = await reader.read();
      if (chunk.done) {
        break;
      }

      buffer += decoder.decode(chunk.value, { stream: true });
      while (buffer.includes("\n\n")) {
        const idx = buffer.indexOf("\n\n");
        const packet = buffer.slice(0, idx).trim();
        buffer = buffer.slice(idx + 2);
        if (!packet) {
          continue;
        }
        print(packet);
      }
    }
    return;
  }

  throw new Error("unknown command");
}

run().catch((error) => {
  process.stderr.write(`atlas: ${error instanceof Error ? error.message : String(error)}\n`);
  usage();
  process.exit(1);
});
