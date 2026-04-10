package main

import (
	"bytes"
	"context"
	"crypto/hmac"
	"crypto/sha256"
	"crypto/subtle"
	"embed"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"io/fs"
	"log"
	"net"
	"net/http"
	"os"
	"path/filepath"
	"runtime"
	"strconv"
	"strings"
	"sync"
	"syscall"
	"time"
)

//go:embed static/*
var embeddedStatic embed.FS

type contextKey string

const (
	authContextKey    contextKey = "atlasai-authenticated-user"
	sessionCookieName            = "atlasai_status_session"
	pbkdf2Iterations             = 240000
	pbkdf2KeyLength              = 32
)

type Config struct {
	ListenHost       string
	ListenPort       int
	CheckInterval    time.Duration
	DataDir          string
	StateFile        string
	Domain           string
	FeishuWebhook    string
	AzureHost        string
	AzureHTTPHost    string
	AuthUser         string
	AuthSalt         []byte
	AuthHash         []byte
	SessionKey       []byte
	SessionHours     int
	CookieSecure     bool
	PublicPanelURL   string
	AllowHealthzAnon bool
}

type ProbeResult struct {
	Label      string  `json:"label"`
	Target     string  `json:"target"`
	OK         bool    `json:"ok"`
	LatencyMS  float64 `json:"latency_ms"`
	Detail     string  `json:"detail"`
	StatusCode int     `json:"status_code,omitempty"`
}

type SystemMetrics struct {
	Hostname          string    `json:"hostname,omitempty"`
	DiskTotalBytes    uint64    `json:"disk_total_bytes,omitempty"`
	DiskFreeBytes     uint64    `json:"disk_free_bytes,omitempty"`
	DiskUsedBytes     uint64    `json:"disk_used_bytes,omitempty"`
	DiskUsedPct       float64   `json:"disk_used_pct,omitempty"`
	MemTotalBytes     uint64    `json:"mem_total_bytes,omitempty"`
	MemAvailableBytes uint64    `json:"mem_available_bytes,omitempty"`
	MemUsedBytes      uint64    `json:"mem_used_bytes,omitempty"`
	MemUsedPct        float64   `json:"mem_used_pct,omitempty"`
	UptimeSeconds     int64     `json:"uptime_seconds,omitempty"`
	LoadAverage       []float64 `json:"load_average,omitempty"`
	ObservedFrom      string    `json:"observed_from,omitempty"`
}

type ServerMeta struct {
	Domain      string `json:"domain,omitempty"`
	TailscaleIP string `json:"tailscale_ip"`
	PublicIP    string `json:"public_ip"`
	Region      string `json:"region"`
}

type ServerState struct {
	Slug      string        `json:"slug"`
	Name      string        `json:"name"`
	Status    string        `json:"status"`
	CheckedAt string        `json:"checked_at"`
	Summary   string        `json:"summary"`
	Metrics   SystemMetrics `json:"metrics"`
	Meta      ServerMeta    `json:"meta"`
	Probes    []ProbeResult `json:"probes"`
	Changed   bool          `json:"changed"`
}

type Incident struct {
	ID                 string `json:"id"`
	Server             string `json:"server"`
	ServerName         string `json:"server_name"`
	StartedAt          string `json:"started_at"`
	ResolvedAt         string `json:"resolved_at,omitempty"`
	Status             string `json:"status"`
	MaxStatus          string `json:"max_status"`
	Reason             string `json:"reason"`
	AlertedAt          string `json:"alerted_at,omitempty"`
	RecoveredAlertedAt string `json:"recovered_alerted_at,omitempty"`
	Resolution         string `json:"resolution,omitempty"`
	DurationSeconds    int64  `json:"duration_seconds,omitempty"`
}

type Snapshot struct {
	UpdatedAt       string                 `json:"updated_at"`
	Servers         map[string]ServerState `json:"servers"`
	Incidents       []Incident             `json:"incidents"`
	ActiveIncidents map[string]string      `json:"active_incidents"`
	Alerts          []AlertRecord          `json:"alerts"`
}

type AlertRecord struct {
	Type       string `json:"type"`
	IncidentID string `json:"incident_id"`
	Server     string `json:"server"`
	Time       string `json:"time"`
}

type AlertEnvelope struct {
	Type     string
	Incident Incident
	Server   ServerState
}

type Store struct {
	mu    sync.RWMutex
	path  string
	state Snapshot
}

type LoginAttempt struct {
	Failures  int
	BlockedTo time.Time
}

type App struct {
	cfg            Config
	store          *Store
	static         fs.FS
	httpClient     *http.Client
	monitorStop    chan struct{}
	loginAttemptMu sync.Mutex
	loginAttempts  map[string]LoginAttempt
}

type LoginPageData struct {
	Error string
}

func main() {
	if strings.EqualFold(strings.TrimSpace(os.Getenv("ATLASAI_MODE")), "heartbeat") {
		runHeartbeatServer()
		return
	}

	cfg, err := loadConfig()
	if err != nil {
		log.Fatalf("load config: %v", err)
	}
	if err := os.MkdirAll(cfg.DataDir, 0o755); err != nil {
		log.Fatalf("create data dir: %v", err)
	}

	store, err := NewStore(cfg.StateFile)
	if err != nil {
		log.Fatalf("load state: %v", err)
	}

	staticFS, err := fs.Sub(embeddedStatic, "static")
	if err != nil {
		log.Fatalf("static fs: %v", err)
	}

	app := &App{
		cfg:           cfg,
		store:         store,
		static:        staticFS,
		httpClient:    &http.Client{Timeout: 6 * time.Second},
		monitorStop:   make(chan struct{}),
		loginAttempts: map[string]LoginAttempt{},
	}

	mux := http.NewServeMux()
	mux.Handle("/static/", http.StripPrefix("/static/", http.FileServer(http.FS(staticFS))))
	mux.HandleFunc("/healthz", app.handleHealth)
	mux.HandleFunc("/login", app.handleLogin)
	mux.HandleFunc("/logout", app.handleLogout)
	mux.Handle("/", app.withAuth(http.HandlerFunc(app.handleIndex)))
	mux.Handle("/api/status", app.withAuth(http.HandlerFunc(app.handleStatus)))

	server := &http.Server{
		Addr:              net.JoinHostPort(cfg.ListenHost, strconv.Itoa(cfg.ListenPort)),
		Handler:           loggingMiddleware(mux),
		ReadHeaderTimeout: 5 * time.Second,
	}

	app.startMonitor()
	log.Printf("AtlasAI Status listening on %s", server.Addr)
	if err := server.ListenAndServe(); err != nil && err != http.ErrServerClosed {
		log.Fatalf("listen: %v", err)
	}
}

func loadConfig() (Config, error) {
	dataDir := getEnv("ATLASAI_STATUS_DATA_DIR", "./data")
	authUser := getEnv("ATLASAI_STATUS_AUTH_USER", "")
	authSaltB64 := getEnv("ATLASAI_STATUS_AUTH_SALT_B64", "")
	authHashB64 := getEnv("ATLASAI_STATUS_AUTH_HASH_B64", "")
	sessionKeyB64 := getEnv("ATLASAI_STATUS_SESSION_KEY_B64", "")

	if authUser == "" || authSaltB64 == "" || authHashB64 == "" || sessionKeyB64 == "" {
		return Config{}, errors.New("auth env vars are required")
	}

	authSalt, err := base64.StdEncoding.DecodeString(authSaltB64)
	if err != nil {
		return Config{}, fmt.Errorf("decode auth salt: %w", err)
	}
	authHash, err := base64.StdEncoding.DecodeString(authHashB64)
	if err != nil {
		return Config{}, fmt.Errorf("decode auth hash: %w", err)
	}
	sessionKey, err := base64.StdEncoding.DecodeString(sessionKeyB64)
	if err != nil {
		return Config{}, fmt.Errorf("decode session key: %w", err)
	}
	if len(sessionKey) < 32 {
		return Config{}, errors.New("session key must be at least 32 bytes")
	}

	publicURL := strings.TrimSpace(os.Getenv("ATLASAI_STATUS_PUBLIC_URL"))
	if publicURL == "" {
		publicURL = "https://" + getEnv("ATLASAI_STATUS_DOMAIN", "status.zxy.one")
	}

	return Config{
		ListenHost:       getEnv("ATLASAI_STATUS_HOST", "0.0.0.0"),
		ListenPort:       getEnvInt("ATLASAI_STATUS_PORT", 8080),
		CheckInterval:    time.Duration(getEnvInt("ATLASAI_STATUS_INTERVAL", 15)) * time.Second,
		DataDir:          dataDir,
		StateFile:        filepath.Join(dataDir, "state.json"),
		Domain:           getEnv("ATLASAI_STATUS_DOMAIN", "status.zxy.one"),
		FeishuWebhook:    strings.TrimSpace(os.Getenv("ATLASAI_STATUS_FEISHU_WEBHOOK")),
		AzureHost:        getEnv("ATLASAI_STATUS_AZURE_HOST", "20.48.90.157"),
		AzureHTTPHost:    getEnv("ATLASAI_STATUS_AZURE_HTTP_HOST", "20.48.90.157"),
		AuthUser:         authUser,
		AuthSalt:         authSalt,
		AuthHash:         authHash,
		SessionKey:       sessionKey,
		SessionHours:     getEnvInt("ATLASAI_STATUS_SESSION_HOURS", 12),
		CookieSecure:     getEnvBool("ATLASAI_STATUS_COOKIE_SECURE", false),
		PublicPanelURL:   publicURL,
		AllowHealthzAnon: true,
	}, nil
}

func NewStore(path string) (*Store, error) {
	store := &Store{
		path: path,
		state: Snapshot{
			Servers:         map[string]ServerState{},
			Incidents:       []Incident{},
			ActiveIncidents: map[string]string{},
			Alerts:          []AlertRecord{},
		},
	}
	data, err := os.ReadFile(path)
	if err != nil {
		if os.IsNotExist(err) {
			return store, nil
		}
		return nil, err
	}
	if len(data) == 0 {
		return store, nil
	}
	if err := json.Unmarshal(data, &store.state); err != nil {
		return nil, err
	}
	if store.state.Servers == nil {
		store.state.Servers = map[string]ServerState{}
	}
	if store.state.ActiveIncidents == nil {
		store.state.ActiveIncidents = map[string]string{}
	}
	return store, nil
}

func (s *Store) Snapshot() Snapshot {
	s.mu.RLock()
	defer s.mu.RUnlock()
	return cloneSnapshot(s.state)
}

func (s *Store) Update(serverStates map[string]ServerState) ([]AlertEnvelope, error) {
	s.mu.Lock()
	defer s.mu.Unlock()

	now := utcNow()
	previousServers := s.state.Servers
	if previousServers == nil {
		previousServers = map[string]ServerState{}
	}

	s.state.UpdatedAt = now
	s.state.Servers = serverStates

	var alerts []AlertEnvelope
	for slug, current := range serverStates {
		previous := previousServers[slug]
		activeID := s.state.ActiveIncidents[slug]
		currentStatus := current.Status
		current.Changed = previous.Status != currentStatus
		s.state.Servers[slug] = current

		switch {
		case currentStatus != "online" && activeID == "":
			incident := Incident{
				ID:         fmt.Sprintf("%s-%d", slug, time.Now().Unix()),
				Server:     slug,
				ServerName: current.Name,
				StartedAt:  now,
				Status:     currentStatus,
				MaxStatus:  currentStatus,
				Reason:     current.Summary,
			}
			s.state.Incidents = append([]Incident{incident}, s.state.Incidents...)
			s.state.ActiveIncidents[slug] = incident.ID
			s.state.Alerts = appendLimited(s.state.Alerts, AlertRecord{
				Type:       "incident_open",
				IncidentID: incident.ID,
				Server:     slug,
				Time:       now,
			}, 200)
			alerts = append(alerts, AlertEnvelope{Type: "incident_open", Incident: incident, Server: current})

		case currentStatus != "online" && activeID != "":
			for i := range s.state.Incidents {
				if s.state.Incidents[i].ID == activeID {
					s.state.Incidents[i].Status = currentStatus
					s.state.Incidents[i].Reason = current.Summary
					if statusRank(currentStatus) > statusRank(s.state.Incidents[i].MaxStatus) {
						s.state.Incidents[i].MaxStatus = currentStatus
					}
					break
				}
			}

		case currentStatus == "online" && activeID != "":
			for i := range s.state.Incidents {
				if s.state.Incidents[i].ID == activeID {
					s.state.Incidents[i].ResolvedAt = now
					s.state.Incidents[i].Resolution = current.Summary
					startedAt, err := time.Parse(time.RFC3339, s.state.Incidents[i].StartedAt)
					if err == nil {
						s.state.Incidents[i].DurationSeconds = int64(time.Since(startedAt).Seconds())
					}
					s.state.Alerts = appendLimited(s.state.Alerts, AlertRecord{
						Type:       "incident_resolved",
						IncidentID: activeID,
						Server:     slug,
						Time:       now,
					}, 200)
					alerts = append(alerts, AlertEnvelope{Type: "incident_resolved", Incident: s.state.Incidents[i], Server: current})
					break
				}
			}
			delete(s.state.ActiveIncidents, slug)
		}
	}

	s.state.Incidents = trimIncidents(s.state.Incidents, 200)
	return alerts, writeAtomically(s.path, s.state)
}

func (s *Store) MarkAlertSent(incidentID string, field string) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	for i := range s.state.Incidents {
		if s.state.Incidents[i].ID != incidentID {
			continue
		}
		switch field {
		case "alerted_at":
			s.state.Incidents[i].AlertedAt = utcNow()
		case "recovered_alerted_at":
			s.state.Incidents[i].RecoveredAlertedAt = utcNow()
		}
		break
	}
	return writeAtomically(s.path, s.state)
}

func (a *App) startMonitor() {
	go func() {
		time.Sleep(2 * time.Second)
		a.runChecks()
		ticker := time.NewTicker(a.cfg.CheckInterval)
		defer ticker.Stop()
		for {
			select {
			case <-ticker.C:
				a.runChecks()
			case <-a.monitorStop:
				return
			}
		}
	}()
}

func (a *App) runChecks() {
	serverStates := a.collect()
	alerts, err := a.store.Update(serverStates)
	if err != nil {
		log.Printf("store update failed: %v", err)
		return
	}
	for _, alert := range alerts {
		a.sendFeishu(alert)
	}
}

func (a *App) collect() map[string]ServerState {
	now := utcNow()
	aliyunPublicIP := "47.253.201.206"
	azurePublicIP := "20.48.90.157"
	aliyunHTTPHost := a.cfg.Domain
	if strings.TrimSpace(aliyunHTTPHost) == "" {
		aliyunHTTPHost = aliyunPublicIP
	}

	aliyunProbes := []ProbeResult{
		tcpProbe("SSH 22", aliyunPublicIP, 22),
		httpProbe("HTTP 80", aliyunHTTPHost, 80, "/healthz", ""),
		tcpProbe("HTTPS 443", aliyunHTTPHost, 443),
		heartbeatProbe(aliyunPublicIP),
	}
	azureProbes := []ProbeResult{
		tcpProbe("SSH 22", azurePublicIP, 22),
		httpProbe("HTTP 80", azurePublicIP, 80, "/healthz", ""),
		tcpProbe("HTTPS 443", azurePublicIP, 443),
		heartbeatProbe(azurePublicIP),
	}

	return map[string]ServerState{
		"aliyun": {
			Slug:      "aliyun",
			Name:      "Atlas Aliyun",
			Status:    bucketStatus(aliyunProbes),
			CheckedAt: now,
			Summary:   summarize(aliyunProbes),
			Metrics:   readSystemMetrics(),
			Meta: ServerMeta{
				Domain:      a.cfg.Domain,
				TailscaleIP: "100.99.22.115",
				PublicIP:    "47.253.201.206",
				Region:      "Aliyun Alpine host",
			},
			Probes: aliyunProbes,
		},
		"azure": {
			Slug:      "azure",
			Name:      "Azure LinuxCenter",
			Status:    bucketStatus(azureProbes),
			CheckedAt: now,
			Summary:   summarize(azureProbes),
			Metrics: SystemMetrics{
				ObservedFrom: "Aliyun public internet egress",
			},
			Meta: ServerMeta{
				TailscaleIP: "100.65.3.94",
				PublicIP:    "20.48.90.157",
				Region:      "Azure Debian host",
			},
			Probes: azureProbes,
		},
	}
}

func (a *App) sendFeishu(alert AlertEnvelope) {
	if a.cfg.FeishuWebhook == "" {
		return
	}

	card := a.buildFeishuCard(alert)
	payload := map[string]any{
		"msg_type": "interactive",
		"card":     card,
	}
	bodyBytes, _ := json.Marshal(payload)
	req, err := http.NewRequest(http.MethodPost, a.cfg.FeishuWebhook, bytes.NewReader(bodyBytes))
	if err != nil {
		log.Printf("feishu request build failed: %v", err)
		return
	}
	req.Header.Set("Content-Type", "application/json; charset=utf-8")

	resp, err := a.httpClient.Do(req)
	if err != nil {
		log.Printf("feishu notify failed: %v", err)
		return
	}
	defer resp.Body.Close()
	io.Copy(io.Discard, resp.Body)
	if resp.StatusCode >= 300 {
		log.Printf("feishu notify returned %d", resp.StatusCode)
		return
	}

	field := "alerted_at"
	if alert.Type == "incident_resolved" {
		field = "recovered_alerted_at"
	}
	if err := a.store.MarkAlertSent(alert.Incident.ID, field); err != nil {
		log.Printf("mark alert sent failed: %v", err)
	}
}

func (a *App) buildFeishuCard(alert AlertEnvelope) map[string]any {
	template := "red"
	headline := fmt.Sprintf("AtlasAI Status · %s %s", alert.Server.Name, incidentStatusText(alert.Incident.Status))
	statusLabel := incidentStatusText(alert.Incident.Status)
	if alert.Type == "incident_resolved" {
		template = "green"
		headline = fmt.Sprintf("AtlasAI Status · %s 已恢复", alert.Server.Name)
		statusLabel = "已恢复"
	} else if alert.Server.Status == "degraded" {
		template = "orange"
	}

	failingProbes := make([]string, 0, len(alert.Server.Probes))
	for _, probe := range alert.Server.Probes {
		if !probe.OK {
			failingProbes = append(failingProbes, feishuProbeSummary(probe))
		}
	}
	if len(failingProbes) == 0 {
		failingProbes = append(failingProbes, "当前所有监测探针均正常。")
	}

	secondaryLine := feishuSummaryLine(alert)
	if alert.Type == "incident_resolved" && alert.Server.Summary != "" {
		secondaryLine = feishuSummaryLine(alert)
	}

	fields := []map[string]any{
		{
			"is_short": true,
			"text": map[string]any{
				"tag":     "lark_md",
				"content": fmt.Sprintf("**服务**\n%s", alert.Server.Name),
			},
		},
		{
			"is_short": true,
			"text": map[string]any{
				"tag":     "lark_md",
				"content": fmt.Sprintf("**状态**\n%s", statusLabel),
			},
		},
		{
			"is_short": true,
			"text": map[string]any{
				"tag":     "lark_md",
				"content": fmt.Sprintf("**开始时间**\n%s", alert.Incident.StartedAt),
			},
		},
		{
			"is_short": true,
			"text": map[string]any{
				"tag":     "lark_md",
				"content": fmt.Sprintf("**主机**\n%s", alert.Server.Meta.Region),
			},
		},
	}

	if alert.Type == "incident_resolved" {
		fields = append(fields,
			map[string]any{
				"is_short": true,
				"text": map[string]any{
					"tag":     "lark_md",
					"content": fmt.Sprintf("**恢复时间**\n%s", alert.Incident.ResolvedAt),
				},
			},
			map[string]any{
				"is_short": true,
				"text": map[string]any{
					"tag":     "lark_md",
					"content": fmt.Sprintf("**持续时长**\n%s", formatDurationChinese(alert.Incident.DurationSeconds)),
				},
			},
		)
	}

	return map[string]any{
		"config": map[string]any{
			"wide_screen_mode": true,
			"enable_forward":   true,
		},
		"header": map[string]any{
			"template": template,
			"title": map[string]any{
				"tag":     "plain_text",
				"content": headline,
			},
		},
		"elements": []map[string]any{
			{
				"tag": "div",
				"text": map[string]any{
					"tag": "lark_md",
					"content": fmt.Sprintf(
						"**摘要**\n%s\n\n**影响范围**\n%s",
						secondaryLine,
						strings.Join(failingProbes, "\n"),
					),
				},
			},
			{
				"tag":    "div",
				"fields": fields,
			},
			{
				"tag": "action",
				"actions": []map[string]any{
					{
						"tag":  "button",
						"type": "primary",
						"text": map[string]any{
							"tag":     "plain_text",
							"content": "打开 AtlasAI Status",
						},
						"url": a.cfg.PublicPanelURL,
					},
				},
			},
			{
				"tag": "note",
				"elements": []map[string]any{
					{
						"tag":     "plain_text",
						"content": "AtlasAI 全球基础设施监控",
					},
				},
			},
		},
	}
}

func incidentStatusText(status string) string {
	switch status {
	case "offline":
		return "中断"
	case "degraded":
		return "降级"
	default:
		return "正常"
	}
}

func feishuSummaryLine(alert AlertEnvelope) string {
	if alert.Type == "incident_resolved" {
		return fmt.Sprintf("%s 已恢复，当前关键探针已回到预期状态。", alert.Server.Name)
	}
	switch alert.Server.Status {
	case "offline":
		return fmt.Sprintf("%s 当前不可用，请尽快检查公网链路与主机状态。", alert.Server.Name)
	case "degraded":
		return fmt.Sprintf("%s 当前出现部分降级，至少有一项公网探针异常。", alert.Server.Name)
	default:
		return fmt.Sprintf("%s 当前运行正常。", alert.Server.Name)
	}
}

func feishuProbeSummary(probe ProbeResult) string {
	label := probe.Label
	switch {
	case strings.HasPrefix(probe.Detail, "HTTP "):
		return fmt.Sprintf("%s：返回状态 %d。", label, probe.StatusCode)
	case strings.HasPrefix(probe.Detail, "TCP ") && strings.Contains(probe.Detail, "reachable"):
		return fmt.Sprintf("%s：连接正常。", label)
	case probe.Detail == "heartbeat received":
		return fmt.Sprintf("%s：已收到心跳响应。", label)
	default:
		return fmt.Sprintf("%s：%s", label, probe.Detail)
	}
}

func (a *App) handleHealth(w http.ResponseWriter, r *http.Request) {
	writeJSON(w, http.StatusOK, map[string]any{
		"ok":   true,
		"time": utcNow(),
	})
}

func (a *App) handleLogin(w http.ResponseWriter, r *http.Request) {
	switch r.Method {
	case http.MethodGet:
		if _, ok := a.authenticatedUser(r); ok {
			http.Redirect(w, r, "/", http.StatusSeeOther)
			return
		}
		a.renderLogin(w, http.StatusOK, LoginPageData{})
	case http.MethodPost:
		if err := r.ParseForm(); err != nil {
			a.renderLogin(w, http.StatusBadRequest, LoginPageData{Error: "Unable to read credentials."})
			return
		}
		ip := clientIP(r)
		if blocked, remaining := a.isLoginBlocked(ip); blocked {
			a.renderLogin(w, http.StatusTooManyRequests, LoginPageData{
				Error: fmt.Sprintf("Too many attempts. Try again in %s.", remaining.Round(time.Second)),
			})
			return
		}

		username := strings.TrimSpace(r.FormValue("username"))
		password := r.FormValue("password")
		if subtle.ConstantTimeCompare([]byte(username), []byte(a.cfg.AuthUser)) != 1 || !a.verifyPassword(password) {
			a.recordLoginFailure(ip)
			a.renderLogin(w, http.StatusUnauthorized, LoginPageData{Error: "Incorrect credentials."})
			return
		}

		a.clearLoginFailure(ip)
		a.setSessionCookie(w, username, r)
		http.Redirect(w, r, "/", http.StatusSeeOther)
	default:
		w.Header().Set("Allow", "GET, POST")
		http.Error(w, "method not allowed", http.StatusMethodNotAllowed)
	}
}

func (a *App) handleLogout(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPost && r.Method != http.MethodGet {
		w.Header().Set("Allow", "GET, POST")
		http.Error(w, "method not allowed", http.StatusMethodNotAllowed)
		return
	}
	http.SetCookie(w, &http.Cookie{
		Name:     sessionCookieName,
		Value:    "",
		Path:     "/",
		HttpOnly: true,
		SameSite: http.SameSiteLaxMode,
		MaxAge:   -1,
		Secure:   a.shouldUseSecureCookie(r),
	})
	http.Redirect(w, r, "/login", http.StatusSeeOther)
}

func (a *App) handleIndex(w http.ResponseWriter, r *http.Request) {
	if r.URL.Path != "/" {
		http.NotFound(w, r)
		return
	}
	content, err := fs.ReadFile(a.static, "index.html")
	if err != nil {
		http.Error(w, "index unavailable", http.StatusInternalServerError)
		return
	}
	user, _ := a.authenticatedUser(r)
	page := string(content)
	page = strings.ReplaceAll(page, "{{CURRENT_USER}}", htmlEscape(user))
	page = strings.ReplaceAll(page, "{{RENDERED_AT}}", htmlEscape(time.Now().Format("2006-01-02 15:04 MST")))
	page = strings.ReplaceAll(page, "{{ASSET_VERSION}}", strconv.FormatInt(time.Now().Unix(), 10))
	writeBytes(w, http.StatusOK, "text/html; charset=utf-8", []byte(page))
}

func (a *App) handleStatus(w http.ResponseWriter, r *http.Request) {
	snapshot := a.store.Snapshot()
	writeJSON(w, http.StatusOK, buildPayload(snapshot))
}

func (a *App) withAuth(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		user, ok := a.authenticatedUser(r)
		if !ok {
			if strings.HasPrefix(r.URL.Path, "/api/") {
				writeJSON(w, http.StatusUnauthorized, map[string]any{"error": "unauthorized"})
				return
			}
			http.Redirect(w, r, "/login", http.StatusSeeOther)
			return
		}
		next.ServeHTTP(w, r.WithContext(context.WithValue(r.Context(), authContextKey, user)))
	})
}

func (a *App) authenticatedUser(r *http.Request) (string, bool) {
	cookie, err := r.Cookie(sessionCookieName)
	if err != nil || cookie.Value == "" {
		return "", false
	}
	value, err := base64.RawURLEncoding.DecodeString(cookie.Value)
	if err != nil {
		return "", false
	}
	parts := strings.Split(string(value), "|")
	if len(parts) != 3 {
		return "", false
	}
	user := parts[0]
	expiresAt, err := strconv.ParseInt(parts[1], 10, 64)
	if err != nil {
		return "", false
	}
	if time.Now().Unix() >= expiresAt {
		return "", false
	}
	payload := parts[0] + "|" + parts[1]
	expectedMAC := signHMAC(a.cfg.SessionKey, payload)
	actualMAC, err := base64.RawURLEncoding.DecodeString(parts[2])
	if err != nil {
		return "", false
	}
	if subtle.ConstantTimeCompare(actualMAC, expectedMAC) != 1 {
		return "", false
	}
	if subtle.ConstantTimeCompare([]byte(user), []byte(a.cfg.AuthUser)) != 1 {
		return "", false
	}
	return user, true
}

func (a *App) setSessionCookie(w http.ResponseWriter, username string, r *http.Request) {
	expiresAt := time.Now().Add(time.Duration(a.cfg.SessionHours) * time.Hour).Unix()
	payload := fmt.Sprintf("%s|%d", username, expiresAt)
	signature := base64.RawURLEncoding.EncodeToString(signHMAC(a.cfg.SessionKey, payload))
	value := base64.RawURLEncoding.EncodeToString([]byte(payload + "|" + signature))
	http.SetCookie(w, &http.Cookie{
		Name:     sessionCookieName,
		Value:    value,
		Path:     "/",
		HttpOnly: true,
		SameSite: http.SameSiteLaxMode,
		MaxAge:   a.cfg.SessionHours * 3600,
		Secure:   a.shouldUseSecureCookie(r),
	})
}

func (a *App) shouldUseSecureCookie(r *http.Request) bool {
	if a.cfg.CookieSecure {
		return true
	}
	return strings.EqualFold(r.Header.Get("X-Forwarded-Proto"), "https") || r.TLS != nil
}

func (a *App) verifyPassword(password string) bool {
	if password == "" {
		return false
	}
	derived := pbkdf2SHA256([]byte(password), a.cfg.AuthSalt, pbkdf2Iterations, pbkdf2KeyLength)
	return subtle.ConstantTimeCompare(derived, a.cfg.AuthHash) == 1
}

func (a *App) isLoginBlocked(ip string) (bool, time.Duration) {
	a.loginAttemptMu.Lock()
	defer a.loginAttemptMu.Unlock()
	attempt := a.loginAttempts[ip]
	if attempt.BlockedTo.IsZero() || time.Now().After(attempt.BlockedTo) {
		return false, 0
	}
	return true, time.Until(attempt.BlockedTo)
}

func (a *App) recordLoginFailure(ip string) {
	a.loginAttemptMu.Lock()
	defer a.loginAttemptMu.Unlock()
	attempt := a.loginAttempts[ip]
	attempt.Failures++
	if attempt.Failures >= 5 {
		attempt.BlockedTo = time.Now().Add(10 * time.Minute)
		attempt.Failures = 0
	}
	a.loginAttempts[ip] = attempt
}

func (a *App) clearLoginFailure(ip string) {
	a.loginAttemptMu.Lock()
	defer a.loginAttemptMu.Unlock()
	delete(a.loginAttempts, ip)
}

func (a *App) renderLogin(w http.ResponseWriter, status int, data LoginPageData) {
	content, err := fs.ReadFile(a.static, "login.html")
	if err != nil {
		http.Error(w, "login unavailable", http.StatusInternalServerError)
		return
	}
	page := strings.ReplaceAll(string(content), "{{ERROR_BLOCK}}", loginErrorBlock(data.Error))
	page = strings.ReplaceAll(page, "{{ASSET_VERSION}}", strconv.FormatInt(time.Now().Unix(), 10))
	writeBytes(w, status, "text/html; charset=utf-8", []byte(page))
}

func buildPayload(snapshot Snapshot) map[string]any {
	window := time.Now().UTC().Add(-24 * time.Hour)
	incidents24h := 0
	openIncidents := 0
	for _, incident := range snapshot.Incidents {
		if incident.ResolvedAt == "" {
			openIncidents++
		}
		startedAt, err := time.Parse(time.RFC3339, incident.StartedAt)
		if err == nil && startedAt.After(window) {
			incidents24h++
		}
	}
	return map[string]any{
		"updated_at": snapshot.UpdatedAt,
		"servers":    snapshot.Servers,
		"incidents":  snapshot.Incidents,
		"alerts":     snapshot.Alerts,
		"summary": map[string]any{
			"open_incidents":  openIncidents,
			"incidents_24h":   incidents24h,
			"total_incidents": len(snapshot.Incidents),
			"last_updated_at": snapshot.UpdatedAt,
		},
	}
}

func tcpProbe(label, host string, port int) ProbeResult {
	target := net.JoinHostPort(host, strconv.Itoa(port))
	started := time.Now()
	conn, err := net.DialTimeout("tcp", target, 2*time.Second)
	latency := float64(time.Since(started).Milliseconds())
	if err != nil {
		return ProbeResult{
			Label:     label,
			Target:    target,
			OK:        false,
			LatencyMS: latency,
			Detail:    err.Error(),
		}
	}
	conn.Close()
	return ProbeResult{
		Label:     label,
		Target:    target,
		OK:        true,
		LatencyMS: latency,
		Detail:    fmt.Sprintf("TCP %d reachable", port),
	}
}

func httpProbe(label, host string, port int, path, hostHeader string) ProbeResult {
	target := net.JoinHostPort(host, strconv.Itoa(port))
	url := fmt.Sprintf("http://%s%s", target, path)
	req, err := http.NewRequest(http.MethodGet, url, nil)
	if err != nil {
		return ProbeResult{Label: label, Target: target + path, Detail: err.Error()}
	}
	if hostHeader != "" {
		req.Host = hostHeader
	}
	req.Close = true
	client := &http.Client{
		Timeout: 5 * time.Second,
		Transport: &http.Transport{
			Proxy:                 nil,
			DisableKeepAlives:     true,
			ForceAttemptHTTP2:     false,
			MaxIdleConns:          0,
			MaxIdleConnsPerHost:   0,
			MaxConnsPerHost:       1,
			IdleConnTimeout:       0,
			ResponseHeaderTimeout: 4 * time.Second,
			ExpectContinueTimeout: 1 * time.Second,
			DialContext: (&net.Dialer{
				Timeout:   4 * time.Second,
				KeepAlive: -1,
			}).DialContext,
		},
	}
	started := time.Now()
	resp, err := client.Do(req)
	latency := float64(time.Since(started).Milliseconds())
	if err != nil {
		return ProbeResult{
			Label:     label,
			Target:    target + path,
			OK:        false,
			LatencyMS: latency,
			Detail:    err.Error(),
		}
	}
	defer resp.Body.Close()
	io.Copy(io.Discard, resp.Body)
	ok := resp.StatusCode >= 200 && resp.StatusCode < 400
	return ProbeResult{
		Label:      label,
		Target:     target + path,
		OK:         ok,
		LatencyMS:  latency,
		Detail:     fmt.Sprintf("HTTP %d", resp.StatusCode),
		StatusCode: resp.StatusCode,
	}
}

func heartbeatProbe(host string) ProbeResult {
	const heartbeatPort = 694
	const displayTarget = "private heartbeat endpoint"

	started := time.Now()
	conn, err := net.DialTimeout("tcp", net.JoinHostPort(host, strconv.Itoa(heartbeatPort)), 4*time.Second)
	latency := float64(time.Since(started).Milliseconds())
	if err != nil {
		return ProbeResult{
			Label:     "Heartbeat",
			Target:    displayTarget,
			OK:        false,
			LatencyMS: latency,
			Detail:    err.Error(),
		}
	}
	defer conn.Close()

	if err := conn.SetDeadline(time.Now().Add(4 * time.Second)); err != nil {
		return ProbeResult{
			Label:     "Heartbeat",
			Target:    displayTarget,
			OK:        false,
			LatencyMS: latency,
			Detail:    err.Error(),
		}
	}

	buffer := make([]byte, 64)
	n, err := conn.Read(buffer)
	if err != nil || n == 0 {
		if err == nil {
			err = io.EOF
		}
		return ProbeResult{
			Label:     "Heartbeat",
			Target:    displayTarget,
			OK:        false,
			LatencyMS: latency,
			Detail:    err.Error(),
		}
	}

	return ProbeResult{
		Label:     "Heartbeat",
		Target:    displayTarget,
		OK:        true,
		LatencyMS: latency,
		Detail:    "heartbeat received",
	}
}

func runHeartbeatServer() {
	listenHost := getEnv("ATLASAI_HEARTBEAT_HOST", "0.0.0.0")
	listenPort := getEnvInt("ATLASAI_HEARTBEAT_PORT", 694)
	interval := time.Duration(getEnvInt("ATLASAI_HEARTBEAT_INTERVAL", 10)) * time.Second
	addr := net.JoinHostPort(listenHost, strconv.Itoa(listenPort))

	listener, err := net.Listen("tcp", addr)
	if err != nil {
		log.Fatalf("heartbeat listen: %v", err)
	}
	defer listener.Close()

	log.Printf("AtlasAI heartbeat listening on %s", addr)
	for {
		conn, err := listener.Accept()
		if err != nil {
			log.Printf("heartbeat accept failed: %v", err)
			continue
		}
		go handleHeartbeatConn(conn, interval)
	}
}

func handleHeartbeatConn(conn net.Conn, interval time.Duration) {
	defer conn.Close()

	send := func() error {
		if err := conn.SetWriteDeadline(time.Now().Add(3 * time.Second)); err != nil {
			return err
		}
		_, err := io.WriteString(conn, fmt.Sprintf("atlasai heartbeat ok %s\n", utcNow()))
		return err
	}

	if err := send(); err != nil {
		return
	}

	ticker := time.NewTicker(interval)
	defer ticker.Stop()
	for range ticker.C {
		if err := send(); err != nil {
			return
		}
	}
}

func readSystemMetrics() SystemMetrics {
	hostname, _ := os.Hostname()
	metrics := SystemMetrics{Hostname: hostname}
	if runtime.GOOS != "linux" {
		return metrics
	}

	var info syscall.Statfs_t
	if err := syscall.Statfs("/", &info); err == nil {
		total := info.Blocks * uint64(info.Bsize)
		free := info.Bavail * uint64(info.Bsize)
		used := total - free
		metrics.DiskTotalBytes = total
		metrics.DiskFreeBytes = free
		metrics.DiskUsedBytes = used
		if total > 0 {
			metrics.DiskUsedPct = float64(used) / float64(total) * 100
		}
	}

	meminfo := parseMeminfo()
	totalMem := meminfo["MemTotal"]
	availableMem := meminfo["MemAvailable"]
	if availableMem == 0 {
		availableMem = meminfo["MemFree"]
	}
	usedMem := totalMem - availableMem
	metrics.MemTotalBytes = totalMem
	metrics.MemAvailableBytes = availableMem
	metrics.MemUsedBytes = usedMem
	if totalMem > 0 {
		metrics.MemUsedPct = float64(usedMem) / float64(totalMem) * 100
	}

	if data, err := os.ReadFile("/proc/uptime"); err == nil {
		fields := strings.Fields(string(data))
		if len(fields) > 0 {
			if value, err := strconv.ParseFloat(fields[0], 64); err == nil {
				metrics.UptimeSeconds = int64(value)
			}
		}
	}
	if data, err := os.ReadFile("/proc/loadavg"); err == nil {
		fields := strings.Fields(string(data))
		for i := 0; i < 3 && i < len(fields); i++ {
			value, err := strconv.ParseFloat(fields[i], 64)
			if err == nil {
				metrics.LoadAverage = append(metrics.LoadAverage, value)
			}
		}
	}
	return metrics
}

func parseMeminfo() map[string]uint64 {
	result := map[string]uint64{}
	data, err := os.ReadFile("/proc/meminfo")
	if err != nil {
		return result
	}
	lines := strings.Split(string(data), "\n")
	for _, line := range lines {
		parts := strings.SplitN(line, ":", 2)
		if len(parts) != 2 {
			continue
		}
		fields := strings.Fields(parts[1])
		if len(fields) == 0 {
			continue
		}
		value, err := strconv.ParseUint(fields[0], 10, 64)
		if err != nil {
			continue
		}
		result[parts[0]] = value * 1024
	}
	return result
}

func summarize(probes []ProbeResult) string {
	failures := make([]string, 0, len(probes))
	okCount := 0
	for _, probe := range probes {
		if probe.OK {
			okCount++
			continue
		}
		failures = append(failures, probe.Label)
	}
	switch {
	case okCount == len(probes):
		return "All health probes are passing."
	case okCount == 0:
		return "All health probes failed."
	default:
		return "Partial reachability. Failed probes: " + strings.Join(failures, ", ")
	}
}

func bucketStatus(probes []ProbeResult) string {
	successes := 0
	for _, probe := range probes {
		if probe.OK {
			successes++
		}
	}
	if successes == len(probes) {
		return "online"
	}
	if successes == 0 {
		return "offline"
	}
	return "degraded"
}

func statusRank(status string) int {
	switch status {
	case "offline":
		return 2
	case "degraded":
		return 1
	default:
		return 0
	}
}

func trimIncidents(incidents []Incident, limit int) []Incident {
	if len(incidents) <= limit {
		return incidents
	}
	return incidents[:limit]
}

func appendLimited[T any](items []T, value T, limit int) []T {
	items = append(items, value)
	if len(items) <= limit {
		return items
	}
	return items[len(items)-limit:]
}

func writeAtomically(path string, payload any) error {
	data, err := json.MarshalIndent(payload, "", "  ")
	if err != nil {
		return err
	}
	if err := os.MkdirAll(filepath.Dir(path), 0o755); err != nil {
		return err
	}
	tmpFile := path + ".tmp"
	if err := os.WriteFile(tmpFile, data, 0o644); err != nil {
		return err
	}
	return os.Rename(tmpFile, path)
}

func cloneSnapshot(snapshot Snapshot) Snapshot {
	data, _ := json.Marshal(snapshot)
	var cloned Snapshot
	json.Unmarshal(data, &cloned)
	if cloned.Servers == nil {
		cloned.Servers = map[string]ServerState{}
	}
	if cloned.ActiveIncidents == nil {
		cloned.ActiveIncidents = map[string]string{}
	}
	return cloned
}

func writeJSON(w http.ResponseWriter, status int, payload any) {
	data, err := json.Marshal(payload)
	if err != nil {
		http.Error(w, "json encode failed", http.StatusInternalServerError)
		return
	}
	writeBytes(w, status, "application/json; charset=utf-8", data)
}

func writeBytes(w http.ResponseWriter, status int, contentType string, data []byte) {
	w.Header().Set("Content-Type", contentType)
	w.Header().Set("Cache-Control", "no-store")
	w.WriteHeader(status)
	w.Write(data)
}

func loggingMiddleware(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		started := time.Now()
		next.ServeHTTP(w, r)
		log.Printf("%s %s %s", r.Method, r.URL.Path, time.Since(started).Round(time.Millisecond))
	})
}

func loginErrorBlock(message string) string {
	if message == "" {
		return ""
	}
	return `<div class="login-error">` + htmlEscape(message) + `</div>`
}

func pbkdf2SHA256(password, salt []byte, iterations, keyLen int) []byte {
	hLen := 32
	numBlocks := (keyLen + hLen - 1) / hLen
	var derived []byte
	for block := 1; block <= numBlocks; block++ {
		derived = append(derived, pbkdf2Block(password, salt, iterations, block)...)
	}
	return derived[:keyLen]
}

func pbkdf2Block(password, salt []byte, iterations, blockNum int) []byte {
	mac := hmac.New(sha256.New, password)
	mac.Write(salt)
	mac.Write([]byte{byte(blockNum >> 24), byte(blockNum >> 16), byte(blockNum >> 8), byte(blockNum)})
	u := mac.Sum(nil)
	out := make([]byte, len(u))
	copy(out, u)

	for i := 1; i < iterations; i++ {
		mac = hmac.New(sha256.New, password)
		mac.Write(u)
		u = mac.Sum(nil)
		for j := range out {
			out[j] ^= u[j]
		}
	}
	return out
}

func signHMAC(secret []byte, payload string) []byte {
	mac := hmac.New(sha256.New, secret)
	mac.Write([]byte(payload))
	return mac.Sum(nil)
}

func clientIP(r *http.Request) string {
	if forwarded := strings.TrimSpace(strings.Split(r.Header.Get("X-Forwarded-For"), ",")[0]); forwarded != "" {
		return forwarded
	}
	host, _, err := net.SplitHostPort(r.RemoteAddr)
	if err != nil {
		return r.RemoteAddr
	}
	return host
}

func htmlEscape(value string) string {
	replacer := strings.NewReplacer(
		"&", "&amp;",
		"<", "&lt;",
		">", "&gt;",
		`"`, "&quot;",
		"'", "&#39;",
	)
	return replacer.Replace(value)
}

func utcNow() string {
	return time.Now().UTC().Format(time.RFC3339)
}

func formatDuration(seconds int64) string {
	if seconds < 0 {
		seconds = 0
	}
	days := seconds / 86400
	hours := (seconds % 86400) / 3600
	minutes := (seconds % 3600) / 60
	secs := seconds % 60
	parts := make([]string, 0, 4)
	if days > 0 {
		parts = append(parts, fmt.Sprintf("%dd", days))
	}
	if hours > 0 {
		parts = append(parts, fmt.Sprintf("%dh", hours))
	}
	if minutes > 0 {
		parts = append(parts, fmt.Sprintf("%dm", minutes))
	}
	if secs > 0 || len(parts) == 0 {
		parts = append(parts, fmt.Sprintf("%ds", secs))
	}
	return strings.Join(parts, " ")
}

func formatDurationChinese(seconds int64) string {
	if seconds < 0 {
		seconds = 0
	}
	days := seconds / 86400
	hours := (seconds % 86400) / 3600
	minutes := (seconds % 3600) / 60
	secs := seconds % 60
	parts := make([]string, 0, 4)
	if days > 0 {
		parts = append(parts, fmt.Sprintf("%d天", days))
	}
	if hours > 0 {
		parts = append(parts, fmt.Sprintf("%d小时", hours))
	}
	if minutes > 0 {
		parts = append(parts, fmt.Sprintf("%d分钟", minutes))
	}
	if secs > 0 || len(parts) == 0 {
		parts = append(parts, fmt.Sprintf("%d秒", secs))
	}
	return strings.Join(parts, " ")
}

func getEnv(key, fallback string) string {
	value := strings.TrimSpace(os.Getenv(key))
	if value == "" {
		return fallback
	}
	return value
}

func getEnvInt(key string, fallback int) int {
	value := strings.TrimSpace(os.Getenv(key))
	if value == "" {
		return fallback
	}
	parsed, err := strconv.Atoi(value)
	if err != nil {
		return fallback
	}
	return parsed
}

func getEnvBool(key string, fallback bool) bool {
	value := strings.TrimSpace(strings.ToLower(os.Getenv(key)))
	if value == "" {
		return fallback
	}
	return value == "1" || value == "true" || value == "yes" || value == "on"
}
