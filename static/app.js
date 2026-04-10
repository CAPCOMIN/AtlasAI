const REFRESH_MS = 15000;
const DAY_COUNT = 60;
const THEME_KEY = "atlasai-status-theme";
const SIDEBAR_KEY = "atlasai-status-sidebar-collapsed";

const VIEW_META = {
  overview: {
    kicker: "Global Summary",
    title: "概览",
    subtitle: "全局摘要与过去 60 天可用性。",
  },
  status: {
    kicker: "Service Availability",
    title: "系统状态",
    subtitle: "受监控主机的公网状态与最新通知。",
  },
  live: {
    kicker: "Live Probes",
    title: "实时探测",
    subtitle: "主机细节与公网探针矩阵。",
  },
  history: {
    kicker: "Incident Timeline",
    title: "事件历史",
    subtitle: "中断与恢复时间线。",
  },
};

const refs = {
  appShell: document.getElementById("app-shell"),
  sidebarToggle: document.getElementById("sidebar-toggle"),
  sidebarToggleMobile: document.getElementById("sidebar-toggle-mobile"),
  sidebarBackdrop: document.getElementById("sidebar-backdrop"),
  themeToggle: document.getElementById("theme-toggle"),
  refreshButton: document.getElementById("refresh-button"),
  sidebarOverall: document.getElementById("sidebar-overall"),
  topbarHealthPill: document.getElementById("topbar-health-pill"),
  topbarKicker: document.getElementById("topbar-kicker"),
  topbarTitle: document.getElementById("topbar-title"),
  topbarSubtitle: document.getElementById("topbar-subtitle"),
  overviewStatusLine: document.getElementById("overview-status-line"),
  overviewStrip: document.getElementById("overview-strip"),
  overviewSystems: document.getElementById("overview-systems"),
  overviewLastUpdated: document.getElementById("overview-last-updated"),
  statusHosts: document.getElementById("status-hosts"),
  statusAlerts: document.getElementById("status-alerts"),
  liveServers: document.getElementById("live-servers"),
  liveProbes: document.getElementById("live-probes"),
  historyStrip: document.getElementById("history-strip"),
  historyList: document.getElementById("history-list"),
  views: Array.from(document.querySelectorAll(".view")),
  sidebarLinks: Array.from(document.querySelectorAll(".sidebar-link")),
};

function escapeHtml(value) {
  return String(value ?? "")
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

function parseDate(value) {
  return value ? new Date(value) : null;
}

function startOfDay(date) {
  return new Date(date.getFullYear(), date.getMonth(), date.getDate());
}

function bytesToHuman(value) {
  if (value === undefined || value === null) return "n/a";
  const units = ["B", "KB", "MB", "GB", "TB"];
  let size = value;
  let index = 0;
  while (size >= 1024 && index < units.length - 1) {
    size /= 1024;
    index += 1;
  }
  return `${size.toFixed(size >= 10 || index === 0 ? 0 : 1)} ${units[index]}`;
}

function durationChinese(value) {
  if (value === undefined || value === null) return "n/a";
  const seconds = Math.floor(value);
  const days = Math.floor(seconds / 86400);
  const hours = Math.floor((seconds % 86400) / 3600);
  const minutes = Math.floor((seconds % 3600) / 60);
  const parts = [];
  if (days) parts.push(`${days}天`);
  if (hours) parts.push(`${hours}小时`);
  if (minutes) parts.push(`${minutes}分钟`);
  if (!parts.length) parts.push(`${seconds}秒`);
  return parts.join("");
}

function relativeTime(value) {
  if (!value) return "n/a";
  const deltaMinutes = Math.round((Date.now() - new Date(value).getTime()) / 60000);
  if (deltaMinutes <= 1) return "刚刚";
  if (deltaMinutes < 60) return `${deltaMinutes} 分钟前`;
  const hours = Math.round(deltaMinutes / 60);
  if (hours < 24) return `${hours} 小时前`;
  return `${Math.round(hours / 24)} 天前`;
}

function localizeText(value) {
  return String(value ?? "")
    .replaceAll("All health probes are passing.", "所有健康探针均正常。")
    .replaceAll("Partial reachability. Failed probes: ", "部分链路异常。失败探针：")
    .replaceAll("heartbeat received", "心跳已接收")
    .replaceAll("private heartbeat endpoint", "私有心跳端点")
    .replaceAll("TCP 22 reachable", "TCP 22 可达")
    .replaceAll("TCP 443 reachable", "TCP 443 可达")
    .replaceAll("Aliyun public internet egress", "阿里云公网出口观测");
}

function statusClass(status) {
  return status === "offline" || status === "degraded" ? status : "online";
}

function statusLabelChinese(status) {
  if (status === "offline") return "中断";
  if (status === "degraded") return "降级";
  return "正常";
}

function severityRank(status) {
  if (status === "offline") return 2;
  if (status === "degraded") return 1;
  return 0;
}

function overallStatus(servers) {
  if (servers.some((server) => server.status === "offline")) return "offline";
  if (servers.some((server) => server.status === "degraded")) return "degraded";
  return "online";
}

function overallHeadline(status) {
  if (status === "offline") return "存在明确中断";
  if (status === "degraded") return "存在局部降级";
  return "全部服务正常";
}

function overallDescription(status) {
  if (status === "offline") {
    return "至少一条公网入口或关键探针不可用，请优先查看受影响主机、探针结果与事件历史。";
  }
  if (status === "degraded") {
    return "部分公网链路存在异常，但核心服务仍保持可访问，请关注受影响探针与恢复记录。";
  }
  return "未发现影响 AtlasAI 全球网络的已知故障，所有关键探针与主机均处于预期状态。";
}

function averageLatency(servers) {
  const probes = servers.flatMap((server) => server.probes || []);
  if (!probes.length) return 0;
  const total = probes.reduce((sum, probe) => sum + (probe.latency_ms || 0), 0);
  return Math.round(total / probes.length);
}

function averageServerLatency(server) {
  const probes = server.probes || [];
  if (!probes.length) return 0;
  return Math.round(probes.reduce((sum, probe) => sum + (probe.latency_ms || 0), 0) / probes.length);
}

function failingProbeCount(servers) {
  return servers.flatMap((server) => server.probes || []).filter((probe) => !probe.ok).length;
}

function passedProbeCount(server) {
  return (server.probes || []).filter((probe) => probe.ok).length;
}

function uptimePercent(server, incidents) {
  const now = new Date();
  const windowStart = new Date(now.getTime() - DAY_COUNT * 24 * 60 * 60 * 1000);
  let impacted = 0;

  incidents
    .filter((incident) => incident.server === server.slug)
    .forEach((incident) => {
      const started = parseDate(incident.started_at);
      const ended = parseDate(incident.resolved_at) || now;
      if (!started || ended <= windowStart || started >= now) return;
      impacted += Math.max(
        0,
        Math.min(ended.getTime(), now.getTime()) - Math.max(started.getTime(), windowStart.getTime()),
      );
    });

  const total = now.getTime() - windowStart.getTime();
  return total > 0 ? Math.max(0, (1 - impacted / total) * 100) : 100;
}

function buildTimeline(server, incidents) {
  const today = startOfDay(new Date());
  const days = Array.from({ length: DAY_COUNT }, (_, index) => {
    const date = new Date(today);
    date.setDate(today.getDate() - (DAY_COUNT - index - 1));
    return { date, status: "online", reason: "无历史异常" };
  });

  incidents
    .filter((incident) => incident.server === server.slug)
    .forEach((incident) => {
      const started = parseDate(incident.started_at);
      const ended = parseDate(incident.resolved_at) || new Date();
      const severity = incident.max_status || incident.status;
      if (!started) return;
      days.forEach((day) => {
        const dayStart = startOfDay(day.date);
        const dayEnd = new Date(dayStart);
        dayEnd.setDate(dayEnd.getDate() + 1);
        const overlaps = started < dayEnd && ended >= dayStart;
        if (overlaps && severityRank(severity) >= severityRank(day.status)) {
          day.status = severity;
          day.reason = incident.reason || "存在异常";
        }
      });
    });

  return days;
}

function alertTypeLabel(type) {
  if (type === "incident_open") return "中断告警";
  if (type === "incident_resolved") return "恢复通知";
  return type;
}

function weekdayLabel(date) {
  return ["周日", "周一", "周二", "周三", "周四", "周五", "周六"][date.getDay()];
}

function groupIncidentsByMonth(incidents) {
  const sorted = incidents
    .slice()
    .sort((a, b) => new Date(b.started_at || 0).getTime() - new Date(a.started_at || 0).getTime());

  const groups = new Map();
  sorted.forEach((incident) => {
    const started = parseDate(incident.started_at);
    const key = started ? `${started.getFullYear()}年${started.getMonth() + 1}月` : "未知时间";
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(incident);
  });
  return groups;
}

function makeMetricStrip(items) {
  return items
    .map(
      (item) => `
        <div class="metric-item ${item.tone || ""}">
          <div class="metric-label">${escapeHtml(item.label)}</div>
          <div class="metric-value">${escapeHtml(item.value)}</div>
          <div class="metric-sub">${escapeHtml(item.sub)}</div>
        </div>
      `,
    )
    .join("");
}

function setStatusElement(element, baseClassName, status, text) {
  if (!element) return;
  element.className = `${baseClassName} ${statusClass(status)}`;
  element.textContent = text;
}

function normalizeView(value) {
  const view = String(value || "overview").replace(/^#/, "");
  return VIEW_META[view] ? view : "overview";
}

function setView(view) {
  const currentView = normalizeView(view);
  refs.views.forEach((section) => {
    const active = section.dataset.view === currentView;
    section.hidden = !active;
    section.classList.toggle("is-active", active);
  });

  refs.sidebarLinks.forEach((link) => {
    const active = link.dataset.view === currentView;
    link.classList.toggle("active", active);
    link.setAttribute("aria-current", active ? "page" : "false");
  });

  const meta = VIEW_META[currentView];
  refs.topbarKicker.textContent = meta.kicker;
  refs.topbarTitle.textContent = meta.title;
  refs.topbarSubtitle.textContent = meta.subtitle;
  refs.appShell.dataset.view = currentView;

  if (location.hash !== `#${currentView}`) {
    history.replaceState(null, "", `#${currentView}`);
  }

  window.scrollTo(0, 0);
  setSidebarOpen(false);
}

function setSidebarCollapsed(collapsed) {
  refs.appShell.classList.toggle("sidebar-collapsed", collapsed);
  localStorage.setItem(SIDEBAR_KEY, collapsed ? "1" : "0");
  if (refs.sidebarToggle) {
    refs.sidebarToggle.textContent = collapsed ? "›" : "‹";
    refs.sidebarToggle.setAttribute("aria-label", collapsed ? "展开侧边栏" : "收起侧边栏");
  }
}

function setSidebarOpen(open) {
  refs.appShell.classList.toggle("sidebar-open", open);
}

function currentTheme() {
  return localStorage.getItem(THEME_KEY) || "system";
}

function syncThemeButton() {
  const labels = {
    system: "主题 · 系统",
    dark: "主题 · 深色",
    light: "主题 · 浅色",
  };
  refs.themeToggle.textContent = labels[currentTheme()];
}

function setTheme(theme) {
  if (theme === "system") {
    document.documentElement.removeAttribute("data-theme");
    localStorage.removeItem(THEME_KEY);
  } else {
    document.documentElement.setAttribute("data-theme", theme);
    localStorage.setItem(THEME_KEY, theme);
  }
  syncThemeButton();
}

function cycleTheme() {
  const order = ["system", "dark", "light"];
  const next = order[(order.indexOf(currentTheme()) + 1) % order.length];
  setTheme(next);
}

function renderGlobal(payload) {
  const servers = Object.values(payload.servers || {});
  const overall = overallStatus(servers);
  setStatusElement(refs.sidebarOverall, "sidebar-overall", overall, overallHeadline(overall));
  setStatusElement(refs.topbarHealthPill, "topbar-health-pill", overall, overallHeadline(overall));
}

function renderOverview(payload) {
  const servers = Object.values(payload.servers || {});
  const incidents = payload.incidents || [];
  const overall = overallStatus(servers);
  const probeCount = servers.reduce((sum, server) => sum + (server.probes || []).length, 0);

  refs.overviewStatusLine.innerHTML = `
    <span class="status-pill ${statusClass(overall)}">${escapeHtml(overallHeadline(overall))}</span>
    <span class="summary-status-meta">${escapeHtml(overallDescription(overall))}</span>
    <span class="summary-status-meta">最新采样 ${payload.summary?.last_updated_at ? new Date(payload.summary.last_updated_at).toLocaleString("zh-CN") : "等待首次刷新"}</span>
  `;

  refs.overviewStrip.innerHTML = makeMetricStrip([
    {
      label: "当前态势",
      value: overallHeadline(overall),
      sub: overall === "online" ? "所有关键探针均正常" : overallDescription(overall),
      tone: `metric-item-status ${statusClass(overall)}`,
    },
    {
      label: "监控主机",
      value: `${servers.length}`,
      sub: "公网入口与核心主机",
    },
    {
      label: "公网探针",
      value: `${probeCount}`,
      sub: "SSH / HTTP / HTTPS / Heartbeat",
    },
    {
      label: "24h 事件",
      value: `${payload.summary?.incidents_24h ?? 0}`,
      sub: "近 24 小时新增记录",
    },
    {
      label: "平均延迟",
      value: `${averageLatency(servers)} ms`,
      sub: "所有探针平均响应时间",
    },
  ]);

  refs.overviewLastUpdated.textContent = payload.summary?.last_updated_at
    ? `最后刷新：${new Date(payload.summary.last_updated_at).toLocaleString("zh-CN")}`
    : "等待首次刷新";

  refs.overviewSystems.innerHTML = servers
    .map((server) => `
      <div class="system-row">
        <div class="system-head">
          <div>
            <div class="host-title-row">
              <span class="health-dot ${statusClass(server.status)}"></span>
              <div class="system-name">${escapeHtml(server.name)}</div>
            </div>
            <div class="system-meta">${escapeHtml(server.meta.region)} · ${(server.probes || []).length} 项公网探针 · ${escapeHtml(server.meta.public_ip || "n/a")}</div>
          </div>
          <div class="system-uptime">${uptimePercent(server, incidents).toFixed(2)}% uptime</div>
        </div>
        <div class="timeline-grid">
          ${buildTimeline(server, incidents)
            .map((day) => `
              <div class="timeline-bar ${statusClass(day.status)}" title="${day.date.toLocaleDateString("zh-CN")} · ${statusLabelChinese(day.status)} · ${escapeHtml(localizeText(day.reason))}"></div>
            `)
            .join("")}
        </div>
        <div class="system-foot">
          <span>${escapeHtml(localizeText(server.summary))}</span>
          <span>最后采样：${new Date(server.checked_at).toLocaleString("zh-CN")}</span>
        </div>
      </div>
    `)
    .join("");
}

function renderStatus(payload) {
  const servers = Object.values(payload.servers || {});
  const alerts = (payload.alerts || []).slice().reverse();

  refs.statusHosts.innerHTML = servers
    .map((server) => `
      <div class="host-summary-row">
        <div>
          <div class="host-title-row">
            <span class="health-dot ${statusClass(server.status)}"></span>
            <div class="host-name">${escapeHtml(server.name)}</div>
            <span class="status-pill ${statusClass(server.status)}">${statusLabelChinese(server.status)}</span>
          </div>
          <div class="host-subtitle">${escapeHtml(server.meta.region)} · ${escapeHtml(server.meta.public_ip || "n/a")} · ${(server.probes || []).length} 项公网探针</div>
          <div class="host-summary-note">${escapeHtml(localizeText(server.summary))}</div>
        </div>
        <div class="host-summary-meta">
          <div>${passedProbeCount(server)}/${(server.probes || []).length} 通过</div>
          <div>${averageServerLatency(server)} ms 平均延迟</div>
          <div>${relativeTime(server.checked_at)}</div>
        </div>
      </div>
    `)
    .join("");

  refs.statusAlerts.innerHTML = alerts.length
    ? alerts
        .slice(0, 8)
        .map((alert) => `
          <div class="ledger-row">
            <div>
              <div class="ledger-title">${escapeHtml(alert.server)} · ${alertTypeLabel(alert.type)}</div>
              <div class="ledger-meta">事件编号：${escapeHtml(alert.incident_id)}</div>
            </div>
            <div class="ledger-meta">${new Date(alert.time).toLocaleString("zh-CN")}</div>
          </div>
        `)
        .join("")
    : `<div class="empty-state">当前没有新的通知记录。</div>`;
}

function renderLive(payload) {
  const servers = Object.values(payload.servers || {});

  refs.liveServers.innerHTML = servers
    .map((server) => {
      const metrics = server.metrics || {};
      const details = [
        ["状态", statusLabelChinese(server.status), localizeText(server.summary)],
        ["区域", server.meta.region, server.meta.domain || "公网入口"],
        ["公网 IP", server.meta.public_ip || "n/a", "展示与探测均基于公网状态"],
        ["最近采样", relativeTime(server.checked_at), new Date(server.checked_at).toLocaleString("zh-CN")],
      ];

      if (server.slug === "aliyun") {
        details.push(
          ["磁盘", `${bytesToHuman(metrics.disk_used_bytes)} / ${bytesToHuman(metrics.disk_total_bytes)}`, `${(metrics.disk_used_pct || 0).toFixed(1)}% 已使用`],
          ["内存", `${bytesToHuman(metrics.mem_used_bytes)} / ${bytesToHuman(metrics.mem_total_bytes)}`, `${(metrics.mem_used_pct || 0).toFixed(1)}% 已使用`],
          ["负载", Array.isArray(metrics.load_average) && metrics.load_average.length ? metrics.load_average.join(" / ") : "n/a", `运行时长 ${durationChinese(metrics.uptime_seconds)}`],
        );
      } else {
        details.push(
          ["观测源", localizeText(metrics.observed_from || "公网观测"), "从阿里云侧发起 Internet 探测"],
          ["通过探针", `${passedProbeCount(server)}/${(server.probes || []).length}`, "SSH / HTTP / HTTPS / Heartbeat"],
        );
      }

      return `
        <div class="server-detail-card">
          <div class="server-detail-head">
            <div>
              <p class="eyebrow">${escapeHtml(server.meta.region)}</p>
              <div class="detail-name">${escapeHtml(server.name)}</div>
            </div>
            <span class="status-pill ${statusClass(server.status)}">${statusLabelChinese(server.status)}</span>
          </div>
          <div class="detail-grid">
            ${details
              .map(([key, value, sub]) => `
                <div class="detail-item">
                  <div class="detail-key">${escapeHtml(key)}</div>
                  <div class="detail-value">${escapeHtml(value)}</div>
                  <div class="detail-sub">${escapeHtml(sub)}</div>
                </div>
              `)
              .join("")}
          </div>
        </div>
      `;
    })
    .join("");

  const probeRows = servers.flatMap((server) =>
    (server.probes || []).map((probe) => ({
      server: server.name,
      label: probe.label,
      target: probe.target,
      detail: localizeText(probe.detail),
      latency: probe.latency_ms,
      status: probe.ok ? "online" : "offline",
    })),
  );

  refs.liveProbes.innerHTML = probeRows.length
    ? probeRows
        .map((probe) => `
          <div class="probe-row">
            <div>
              <div class="probe-name">${escapeHtml(probe.server)} · ${escapeHtml(probe.label)}</div>
              <div class="probe-meta">${escapeHtml(probe.detail)}</div>
            </div>
            <div class="probe-target">${escapeHtml(probe.target)}</div>
            <div class="probe-latency">${probe.latency} ms</div>
            <div class="probe-result">
              <strong><span class="health-dot ${statusClass(probe.status)}"></span>${probe.status === "online" ? "通过" : "异常"}</strong>
            </div>
          </div>
        `)
        .join("")
    : `<div class="empty-state">暂时没有探针数据。</div>`;
}

function renderHistory(payload) {
  const servers = Object.values(payload.servers || {});
  const incidents = payload.incidents || [];
  const alerts = payload.alerts || [];

  refs.historyStrip.innerHTML = makeMetricStrip([
    { label: "累计事件", value: `${payload.summary?.total_incidents ?? 0}`, sub: "持久化保存的历史记录" },
    { label: "24h 事件", value: `${payload.summary?.incidents_24h ?? 0}`, sub: "近 24 小时新增事件" },
    { label: "当前事件", value: `${payload.summary?.open_incidents ?? 0}`, sub: "当前仍在追踪的中断或降级" },
    { label: "通知记录", value: `${alerts.length}`, sub: `${servers.length} 台主机 · ${averageLatency(servers)} ms 平均延迟` },
  ]);

  if (!incidents.length) {
    refs.historyList.innerHTML = `<div class="empty-state">当前尚无历史中断事件，系统会在首次异常后自动积累时间线。</div>`;
    return;
  }

  const groups = groupIncidentsByMonth(incidents);
  refs.historyList.innerHTML = Array.from(groups.entries())
    .map(
      ([month, items]) => `
        <section class="history-group">
          <div class="history-group-title">${month}</div>
          ${items
            .map((incident) => {
              const started = parseDate(incident.started_at);
              const severity = statusClass(incident.max_status || incident.status);
              return `
                <article class="history-item">
                  <div class="history-date">
                    <div class="history-day">${started ? String(started.getDate()).padStart(2, "0") : "--"}</div>
                    <div class="history-weekday">${started ? weekdayLabel(started) : "未知"}</div>
                  </div>
                  <div>
                    <div class="history-title-row">
                      <span class="severity-line ${severity}"></span>
                      <div class="history-title">${escapeHtml(incident.server_name)} · ${escapeHtml(localizeText(incident.reason))}</div>
                    </div>
                    <div class="history-meta">
                      状态：${statusLabelChinese(incident.max_status || incident.status)}${incident.resolved_at ? " · 已恢复" : " · 处理中"}${incident.duration_seconds ? ` · 持续 ${durationChinese(incident.duration_seconds)}` : ""}
                      <br />
                      开始：${incident.started_at ? new Date(incident.started_at).toLocaleString("zh-CN") : "n/a"}
                      ${incident.resolved_at ? ` · 恢复：${new Date(incident.resolved_at).toLocaleString("zh-CN")}` : ""}
                      ${incident.resolution ? `<br />说明：${escapeHtml(localizeText(incident.resolution))}` : ""}
                    </div>
                  </div>
                  <div class="history-time">${started ? started.toLocaleTimeString("zh-CN", { hour: "2-digit", minute: "2-digit" }) : ""}</div>
                </article>
              `;
            })
            .join("")}
        </section>
      `,
    )
    .join("");
}

function render(payload) {
  renderGlobal(payload);
  renderOverview(payload);
  renderStatus(payload);
  renderLive(payload);
  renderHistory(payload);
}

async function refresh() {
  const response = await fetch("/api/status", { cache: "no-store" });
  if (response.status === 401) {
    window.location.href = "/login";
    return;
  }
  if (!response.ok) {
    throw new Error(`HTTP ${response.status}`);
  }
  const payload = await response.json();
  render(payload);
}

function wireNavigation() {
  refs.sidebarLinks.forEach((link) => {
    link.addEventListener("click", (event) => {
      event.preventDefault();
      setView(normalizeView(link.dataset.view));
    });
  });

  window.addEventListener("hashchange", () => {
    setView(normalizeView(location.hash));
  });

  setView(normalizeView(location.hash));
}

function wireSidebar() {
  setSidebarCollapsed(localStorage.getItem(SIDEBAR_KEY) === "1");

  refs.sidebarToggle?.addEventListener("click", () => {
    setSidebarCollapsed(!refs.appShell.classList.contains("sidebar-collapsed"));
  });

  refs.sidebarToggleMobile?.addEventListener("click", () => {
    setSidebarOpen(!refs.appShell.classList.contains("sidebar-open"));
  });

  refs.sidebarBackdrop?.addEventListener("click", () => {
    setSidebarOpen(false);
  });
}

function wireTheme() {
  const stored = currentTheme();
  if (stored !== "system") {
    document.documentElement.setAttribute("data-theme", stored);
  }
  syncThemeButton();
  refs.themeToggle?.addEventListener("click", cycleTheme);
}

function wireRefresh() {
  refs.refreshButton?.addEventListener("click", () => {
    refresh().catch((error) => {
      refs.overviewStatusLine.innerHTML = `<span class="summary-status-meta">刷新失败：${escapeHtml(error.message)}</span>`;
    });
  });
}

wireNavigation();
wireSidebar();
wireTheme();
wireRefresh();
window.setView = setView;

refresh().catch((error) => {
  refs.overviewStatusLine.innerHTML = `<span class="summary-status-meta">初始加载失败：${escapeHtml(error.message)}</span>`;
});

setInterval(() => {
  refresh().catch(() => {});
}, REFRESH_MS);
