// SnS Print Helper for Windows.
//
// A small background service that sends ESC/POS receipt jobs from SnS PoS to
// network thermal printers over raw TCP (port 9100 by default). It is the same
// protocol as agent/sns-print-agent.mjs, with no runtime dependency: a single
// signed-off .exe, built with:
//
//	CGO_ENABLED=0 GOOS=windows GOARCH=amd64 go build -trimpath \
//	  -ldflags "-s -w -H=windowsgui" -o SnS-Print-Helper.exe .
//
// Security:
//   - listens on 127.0.0.1 only, never on the network
//   - requires the pairing token in the X-Print-Token header
//   - rejects requests whose Origin is not in allowedOrigins, so other websites
//     open in the same browser cannot submit print commands
//   - de-duplicates by job id so a retried job never prints twice
//
// On first run it creates config.json with a random token next to the exe.
// Run with: SnS-Print-Helper.exe [--config path\to\config.json]
package main

import (
	"crypto/rand"
	"crypto/sha256"
	"crypto/subtle"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"errors"
	"flag"
	"fmt"
	"io"
	"log"
	"net"
	"net/http"
	"os"
	"path/filepath"
	"regexp"
	"strings"
	"sync"
	"time"
)

const (
	version            = "1.2.0"
	doneTTL            = 7 * 24 * time.Hour
	unknownTTL         = 10 * time.Minute
	maxJSON            = 256 * 1024
	maxPrintJSON       = 2 * 1024 * 1024
	defaultPort        = 17890
	defaultPrinterPort = 9100
)

var (
	jobIDRe   = regexp.MustCompile(`^[A-Za-z0-9-]{8,64}$`)
	hostRe    = regexp.MustCompile(`^[A-Za-z0-9.\-:\[\]]+$`)
	unreachRe = regexp.MustCompile(`(?i)not reachable|timed out|ECONNREFUSED|EHOSTUNREACH|ENETUNREACH|refused|unreachable`)
)

type Config struct {
	Host             string   `json:"host"`
	Port             int      `json:"port"`
	Token            string   `json:"token"`
	AllowedOrigins   []string `json:"allowedOrigins"`
	StateFile        string   `json:"stateFile"`
	PrinterTimeoutMs int      `json:"printerTimeoutMs"`
}

type jobRecord struct {
	Ts     int64  `json:"ts"`
	Status string `json:"status"`
}

type printer struct {
	Host string `json:"host"`
	Port int    `json:"port"`
}

type app struct {
	cfg       Config
	dir       string
	tokenHash [32]byte
	mu        sync.Mutex
	jobs      map[string]jobRecord
	startedAt time.Time
	logger    *log.Logger
}

func randomToken() string {
	b := make([]byte, 32)
	if _, err := rand.Read(b); err != nil {
		panic(err)
	}
	return hex.EncodeToString(b)
}

func exeDir() string {
	exe, err := os.Executable()
	if err != nil {
		return "."
	}
	if resolved, err := filepath.EvalSymlinks(exe); err == nil {
		exe = resolved
	}
	return filepath.Dir(exe)
}

func defaultConfig(dir string) Config {
	return Config{
		Host: "127.0.0.1",
		Port: defaultPort,
		AllowedOrigins: []string{
			"https://sns-pos.obiz.workers.dev",
			"http://localhost:3000",
			"http://127.0.0.1:3000",
		},
		StateFile:        filepath.Join(dir, "printed-jobs.json"),
		PrinterTimeoutMs: 8000,
	}
}

func loadConfig() (Config, string) {
	dir := exeDir()
	cfgPath := os.Getenv("SNS_AGENT_CONFIG")
	if cfgPath == "" {
		cfgPath = filepath.Join(dir, "config.json")
	}
	cfg := defaultConfig(dir)
	raw, err := os.ReadFile(cfgPath)
	if err == nil {
		_ = json.Unmarshal(raw, &cfg)
	}
	changed := false
	if len(cfg.Token) < 16 {
		cfg.Token = randomToken()
		changed = true
	}
	if cfg.Host == "" {
		cfg.Host = "127.0.0.1"
	}
	if cfg.Port == 0 {
		cfg.Port = defaultPort
	}
	if len(cfg.AllowedOrigins) == 0 {
		cfg.AllowedOrigins = defaultConfig(dir).AllowedOrigins
		changed = true
	}
	if cfg.StateFile == "" {
		cfg.StateFile = filepath.Join(dir, "printed-jobs.json")
		changed = true
	}
	if cfg.PrinterTimeoutMs <= 0 {
		cfg.PrinterTimeoutMs = 8000
	}
	if cfg.Host != "127.0.0.1" && cfg.Host != "localhost" && cfg.Host != "::1" {
		cfg.Host = "127.0.0.1"
		changed = true
	}
	if changed {
		if out, err := json.MarshalIndent(cfg, "", "  "); err == nil {
			if err := os.WriteFile(cfgPath, out, 0o600); err != nil {
				fmt.Fprintf(os.Stderr, "Cannot save config %s: %v\n", cfgPath, err)
			}
		}
	}
	return cfg, dir
}

func openLogger(dir string) *log.Logger {
	// Windows GUI builds have no console. Keep a small log next to the config.
	path := filepath.Join(dir, "helper.log")
	if info, err := os.Stat(path); err == nil && info.Size() > 512*1024 {
		_ = os.Remove(path)
	}
	f, err := os.OpenFile(path, os.O_CREATE|os.O_WRONLY|os.O_APPEND, 0o600)
	if err != nil {
		return log.New(io.Discard, "", 0)
	}
	return log.New(f, "", log.LstdFlags)
}

func (a *app) logf(format string, args ...any) {
	if a.logger != nil {
		a.logger.Printf(format, args...)
	}
}

func (a *app) loadJobs() {
	a.jobs = map[string]jobRecord{}
	raw, err := os.ReadFile(a.cfg.StateFile)
	if err != nil {
		return
	}
	saved := map[string]jobRecord{}
	if json.Unmarshal(raw, &saved) == nil {
		a.jobs = saved
	}
}

// saveJobsLocked writes immediately so a crash or power cut cannot forget a
// completed job. Caller holds a.mu.
func (a *app) saveJobsLocked() {
	now := time.Now()
	for id, rec := range a.jobs {
		ts := time.UnixMilli(rec.Ts)
		if now.Sub(ts) > doneTTL || (rec.Status == "unknown" && now.Sub(ts) > unknownTTL) {
			delete(a.jobs, id)
		}
	}
	raw, err := json.Marshal(a.jobs)
	if err != nil {
		return
	}
	tmp := a.cfg.StateFile + ".tmp"
	if err := os.WriteFile(tmp, raw, 0o600); err != nil {
		a.logf("Cannot save job log: %v", err)
		return
	}
	_ = os.Rename(tmp, a.cfg.StateFile)
}

func (a *app) tokenOk(value string) bool {
	if value == "" {
		return false
	}
	given := sha256.Sum256([]byte(value))
	return subtle.ConstantTimeCompare(given[:], a.tokenHash[:]) == 1
}

func (a *app) originAllowed(origin string) bool {
	if origin == "" {
		return true // non-browser client; still needs the token
	}
	for _, o := range a.cfg.AllowedOrigins {
		if o == origin {
			return true
		}
	}
	return false
}

func validHost(host string) bool {
	return len(host) > 0 && len(host) <= 100 && hostRe.MatchString(host)
}

func validPort(port int) bool {
	return port >= 1 && port <= 65535
}

func writeJSON(w http.ResponseWriter, status int, data any, origin string, allowed bool, preflight bool) {
	headers := w.Header()
	headers.Set("content-type", "application/json; charset=utf-8")
	headers.Set("cache-control", "no-store")
	if origin != "" && allowed {
		headers.Set("access-control-allow-origin", origin)
		if preflight {
			headers.Set("access-control-allow-headers", "content-type, x-print-token, x-pair-request")
		} else {
			headers.Set("access-control-allow-headers", "content-type, x-print-token")
		}
		headers.Set("access-control-allow-methods", "GET, POST, OPTIONS")
		headers.Set("vary", "Origin")
	}
	w.WriteHeader(status)
	if preflight {
		return
	}
	_ = json.NewEncoder(w).Encode(data)
}

func readJSON(r *http.Request, limit int64) (map[string]any, error) {
	body, err := io.ReadAll(io.LimitReader(r.Body, limit+1))
	if err != nil {
		return nil, errors.New("Send JSON.")
	}
	if int64(len(body)) > limit {
		return nil, errors.New("Request is too large.")
	}
	out := map[string]any{}
	if len(strings.TrimSpace(string(body))) == 0 {
		return out, nil
	}
	if err := json.Unmarshal(body, &out); err != nil {
		return nil, errors.New("Send JSON.")
	}
	return out, nil
}

func describeDialError(err error) string {
	if err == nil {
		return ""
	}
	var netErr net.Error
	if errors.As(err, &netErr) && netErr.Timeout() {
		return "Printer connection timed out"
	}
	msg := strings.ToLower(err.Error())
	switch {
	case strings.Contains(msg, "refused"), strings.Contains(msg, "10061"):
		return "ECONNREFUSED: printer not reachable"
	case strings.Contains(msg, "unreachable"), strings.Contains(msg, "10051"), strings.Contains(msg, "10065"):
		return "EHOSTUNREACH: printer not reachable"
	}
	return err.Error()
}

func tcpProbe(host string, port int) (bool, string) {
	conn, err := net.DialTimeout("tcp", fmt.Sprintf("%s:%d", host, port), 3*time.Second)
	if err != nil {
		return false, describeDialError(err)
	}
	_ = conn.Close()
	return true, ""
}

func sendToPrinter(host string, port int, data []byte, timeout time.Duration) error {
	conn, err := net.DialTimeout("tcp", fmt.Sprintf("%s:%d", host, port), timeout)
	if err != nil {
		return errors.New(describeDialError(err))
	}
	defer conn.Close()
	_ = conn.SetDeadline(time.Now().Add(timeout))
	if _, err := conn.Write(data); err != nil {
		return errors.New(describeDialError(err))
	}
	// Give the printer a moment to drain its buffer before closing.
	time.Sleep(350 * time.Millisecond)
	if tcp, ok := conn.(*net.TCPConn); ok {
		_ = tcp.CloseWrite()
		time.Sleep(150 * time.Millisecond)
	}
	return nil
}

func asString(v any) string {
	if s, ok := v.(string); ok {
		return s
	}
	return ""
}

func asInt(v any) int {
	switch n := v.(type) {
	case float64:
		return int(n)
	case string:
		var out int
		_, _ = fmt.Sscanf(n, "%d", &out)
		return out
	}
	return 0
}

func (a *app) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	origin := r.Header.Get("Origin")
	allowed := a.originAllowed(origin)
	path := r.URL.Path
	if origin != "" && !allowed {
		writeJSON(w, http.StatusForbidden, map[string]any{"ok": false, "error": "Origin is not allowed."}, "", false, false)
		return
	}
	if r.Method == http.MethodOptions {
		writeJSON(w, http.StatusNoContent, nil, origin, allowed, true)
		return
	}

	if r.Method == http.MethodGet && path == "/health" {
		// Only the SnS Pos origin may ask for the local pairing token.
		canPair := origin != "" && allowed && r.Header.Get("X-Pair-Request") == "1"
		out := map[string]any{
			"ok":      true,
			"name":    "sns-print-agent",
			"version": version,
			"uptime":  int(time.Since(a.startedAt).Seconds()),
		}
		if canPair {
			out["pair_token"] = a.cfg.Token
		}
		writeJSON(w, http.StatusOK, out, origin, allowed, false)
		return
	}
	if !a.tokenOk(r.Header.Get("X-Print-Token")) {
		writeJSON(w, http.StatusUnauthorized, map[string]any{"ok": false, "error": "Bad or missing agent token."}, origin, allowed, false)
		return
	}
	if r.Method == http.MethodPost && path == "/pair" {
		writeJSON(w, http.StatusOK, map[string]any{"ok": true, "paired": true}, origin, allowed, false)
		return
	}
	if r.Method == http.MethodPost && path == "/probe" {
		body, err := readJSON(r, maxJSON)
		if err != nil {
			writeJSON(w, http.StatusBadRequest, map[string]any{"ok": false, "error": err.Error()}, origin, allowed, false)
			return
		}
		host := strings.TrimSpace(asString(body["host"]))
		port := asInt(body["port"])
		if !validHost(host) || !validPort(port) {
			writeJSON(w, http.StatusBadRequest, map[string]any{"ok": false, "error": "Invalid printer address."}, origin, allowed, false)
			return
		}
		ok, msg := tcpProbe(host, port)
		if ok {
			writeJSON(w, http.StatusOK, map[string]any{"ok": true}, origin, allowed, false)
		} else {
			writeJSON(w, http.StatusOK, map[string]any{"ok": false, "error": msg}, origin, allowed, false)
		}
		return
	}
	if r.Method == http.MethodPost && path == "/print" {
		a.handlePrint(w, r, origin, allowed)
		return
	}
	writeJSON(w, http.StatusNotFound, map[string]any{"ok": false, "error": "Unknown route."}, origin, allowed, false)
}

func (a *app) handlePrint(w http.ResponseWriter, r *http.Request, origin string, allowed bool) {
	body, err := readJSON(r, maxPrintJSON)
	if err != nil {
		writeJSON(w, http.StatusBadRequest, map[string]any{"ok": false, "error": err.Error()}, origin, allowed, false)
		return
	}
	jobID := asString(body["job_id"])
	if !jobIDRe.MatchString(jobID) {
		writeJSON(w, http.StatusBadRequest, map[string]any{"ok": false, "error": "Invalid job id."}, origin, allowed, false)
		return
	}
	pr := printer{}
	if raw, ok := body["printer"].(map[string]any); ok {
		pr.Host = strings.TrimSpace(asString(raw["host"]))
		pr.Port = defaultPrinterPort
		if raw["port"] != nil {
			if p := asInt(raw["port"]); p != 0 {
				pr.Port = p
			}
		}
	}
	if !validHost(pr.Host) || !validPort(pr.Port) {
		writeJSON(w, http.StatusBadRequest, map[string]any{"ok": false, "error": "Invalid printer address."}, origin, allowed, false)
		return
	}

	now := time.Now().UnixMilli()
	a.mu.Lock()
	prior, hasPrior := a.jobs[jobID]
	a.mu.Unlock()
	if hasPrior && prior.Status == "done" {
		writeJSON(w, http.StatusOK, map[string]any{"ok": true, "duplicate": true, "printed": false, "message": "Job was already printed."}, origin, allowed, false)
		return
	}
	if hasPrior && prior.Status == "unknown" && time.Duration(now-prior.Ts)*time.Millisecond < unknownTTL {
		writeJSON(w, http.StatusConflict, map[string]any{"ok": false, "error": "The previous attempt may have printed. Check the printer before retrying."}, origin, allowed, false)
		return
	}
	bytes, err := base64.StdEncoding.DecodeString(asString(body["bytes_base64"]))
	if err != nil || len(bytes) == 0 {
		msg := "Empty print data."
		if err != nil {
			msg = err.Error()
		}
		writeJSON(w, http.StatusBadRequest, map[string]any{"ok": false, "error": "Cannot prepare receipt: " + msg}, origin, allowed, false)
		return
	}
	a.mu.Lock()
	a.jobs[jobID] = jobRecord{Ts: time.Now().UnixMilli(), Status: "unknown"}
	a.saveJobsLocked()
	a.mu.Unlock()

	timeout := time.Duration(a.cfg.PrinterTimeoutMs) * time.Millisecond
	if err := sendToPrinter(pr.Host, pr.Port, bytes, timeout); err != nil {
		message := err.Error()
		a.logf("print job %s failed: %s", jobID, message)
		a.mu.Lock()
		// The socket never confirmed a write, so the printer most likely did not
		// print. A connection error clears the entry so a retry can run; a partial
		// write keeps the "unknown" marker so the agent cannot print it twice.
		if unreachRe.MatchString(message) {
			delete(a.jobs, jobID)
		} else {
			a.jobs[jobID] = jobRecord{Ts: time.Now().UnixMilli(), Status: "unknown"}
		}
		a.saveJobsLocked()
		a.mu.Unlock()
		writeJSON(w, http.StatusBadGateway, map[string]any{"ok": false, "error": message}, origin, allowed, false)
		return
	}
	a.mu.Lock()
	a.jobs[jobID] = jobRecord{Ts: time.Now().UnixMilli(), Status: "done"}
	a.saveJobsLocked()
	a.mu.Unlock()
	a.logf("print job %s sent to %s:%d (%d bytes)", jobID, pr.Host, pr.Port, len(bytes))
	writeJSON(w, http.StatusOK, map[string]any{"ok": true, "printed": true, "bytes": len(bytes)}, origin, allowed, false)
}

func main() {
	cfgFlag := flag.String("config", "", "path to config.json")
	flag.Parse()
	if *cfgFlag != "" {
		_ = os.Setenv("SNS_AGENT_CONFIG", *cfgFlag)
	}
	cfg, dir := loadConfig()
	a := &app{
		cfg:       cfg,
		dir:       dir,
		tokenHash: sha256.Sum256([]byte(cfg.Token)),
		startedAt: time.Now(),
		logger:    openLogger(dir),
	}
	a.loadJobs()
	addr := net.JoinHostPort(cfg.Host, fmt.Sprintf("%d", cfg.Port))
	a.logf("SnS Print Helper v%s listening on http://%s", version, addr)
	a.logf("Allowed origins: %s", strings.Join(cfg.AllowedOrigins, ", "))
	server := &http.Server{Addr: addr, Handler: a, ReadHeaderTimeout: 10 * time.Second}
	if err := server.ListenAndServe(); err != nil && !errors.Is(err, http.ErrServerClosed) {
		a.logf("Helper cannot start: %v", err)
		os.Exit(1)
	}
}
