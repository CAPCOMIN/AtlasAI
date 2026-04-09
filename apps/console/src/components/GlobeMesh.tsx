import type { AtlasNode, AtlasRegionLink } from "@atlasai/contracts";

const regionGeo: Record<string, { lat: number; lon: number }> = {
  "Azure / West Europe": { lat: 52.37, lon: 4.9 },
  "Aliyun / Hangzhou": { lat: 30.27, lon: 120.15 },
  "Frankfurt Edge": { lat: 50.11, lon: 8.68 }
};

function findGeo(region: string) {
  const direct = regionGeo[region];
  if (direct) {
    return direct;
  }

  const normalized = region.toLowerCase();
  if (normalized.includes("azure")) {
    return { lat: 52.37, lon: 4.9 };
  }
  if (normalized.includes("aliyun") || normalized.includes("hangzhou")) {
    return { lat: 30.27, lon: 120.15 };
  }
  if (normalized.includes("frankfurt")) {
    return { lat: 50.11, lon: 8.68 };
  }
  return { lat: 20, lon: 0 };
}

function project(region: string, offset = 0) {
  const { lat, lon } = findGeo(region);
  const latRad = (lat * Math.PI) / 180;
  const lonRad = ((lon + offset) * Math.PI) / 180;
  const x = 50 + 33 * Math.cos(latRad) * Math.sin(lonRad);
  const y = 50 - 30 * Math.sin(latRad);
  const front = Math.cos(latRad) * Math.cos(lonRad) > -0.1;
  return { x, y, front };
}

function linkPath(source: { x: number; y: number }, target: { x: number; y: number }) {
  const midX = (source.x + target.x) / 2;
  const midY = Math.min(source.y, target.y) - 11;
  return `M ${source.x} ${source.y} Q ${midX} ${midY} ${target.x} ${target.y}`;
}

export function GlobeMesh({
  nodes,
  links
}: {
  nodes: AtlasNode[];
  links: AtlasRegionLink[];
}) {
  const uniqueRegions = Array.from(new Set(nodes.map((node) => node.region)));
  const regionPoints = uniqueRegions.map((region, index) => ({
    region,
    ...project(region, index * 5 - 8)
  }));

  return (
    <div className="globe-theater">
      <div className="globe-shell">
        <div className="globe-shell__aura" />
        <div className="globe-sphere">
          <svg className="globe-sphere__overlay" viewBox="0 0 100 100" preserveAspectRatio="none">
            <defs>
              <linearGradient id="globe-link" x1="0%" x2="100%">
                <stop offset="0%" stopColor="#5ff1d1" stopOpacity="0.12" />
                <stop offset="50%" stopColor="#b7fbff" stopOpacity="0.98" />
                <stop offset="100%" stopColor="#5ff1d1" stopOpacity="0.12" />
              </linearGradient>
            </defs>
            {[22, 35, 50, 65, 78].map((x) => (
              <ellipse key={`lat-${x}`} cx="50" cy="50" rx={x / 2} ry="6" className="globe-grid" />
            ))}
            {[16, 32, 50, 68, 84].map((y) => (
              <ellipse key={`lon-${y}`} cx="50" cy="50" rx="7" ry={Math.max(8, Math.abs(y - 50) / 2 + 8)} className="globe-grid globe-grid--vertical" />
            ))}
            {links.map((link) => {
              const source = project(link.sourceRegion);
              const target = project(link.targetRegion);
              return (
                <path
                  key={`${link.sourceRegion}-${link.targetRegion}`}
                  d={linkPath(source, target)}
                  className={`globe-link globe-link--${link.status}`}
                />
              );
            })}
            {regionPoints.map((point) => (
              <g key={point.region} className={point.front ? "globe-node" : "globe-node globe-node--rear"}>
                <circle cx={point.x} cy={point.y} r="1.05" className="globe-node__core" />
                <circle cx={point.x} cy={point.y} r="2.5" className="globe-node__pulse" />
              </g>
            ))}
          </svg>
        </div>
      </div>
      <div className="globe-legend">
        {regionPoints.map((point) => (
          <article key={point.region} className="globe-legend__item">
            <strong>{point.region}</strong>
            <span>
              {nodes.filter((node) => node.region === point.region).length} nodes ·{" "}
              {Math.round(
                nodes
                  .filter((node) => node.region === point.region)
                  .reduce((sum, node) => sum + node.resourceSnapshot.cpu, 0) /
                  Math.max(1, nodes.filter((node) => node.region === point.region).length)
              )}
              % cpu
            </span>
          </article>
        ))}
      </div>
    </div>
  );
}

