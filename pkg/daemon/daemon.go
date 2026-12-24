package daemon

import (
	"context"
	"crypto/rand"
	"crypto/subtle"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log"
	"math"
	"net"
	"net/http"
	"net/url"
	"os"
	"os/signal"
	"path/filepath"
	"runtime"
	"strconv"
	"strings"
	"sync"
	"sync/atomic"
	"syscall"
	"time"

	"efekta-cli/pkg/protocol"
	"efekta-cli/pkg/version"
	"github.com/gorilla/websocket"
)

const (
	DefaultPort  = 8765
	WsPort       = "8765"
	ClientHeader = "X-Efekta-Client"
	ClientValue  = "efekta-cli"
	TokenHeader  = "X-Efekta-Token"
)

func normalizePort(port string) string {
	p := strings.TrimSpace(port)
	if p == "" {
		return WsPort
	}
	n, err := strconv.Atoi(p)
	if err != nil || n < 1024 || n > 65535 {
		return WsPort
	}
	return strconv.Itoa(n)
}

// GetPort returns the configured daemon port from EFEKTA_PORT (1024..65535),
// falling back to DefaultPort ("8765") when unset or invalid.
func GetPort() string {
	return normalizePort(os.Getenv("EFEKTA_PORT"))
}

// IsAllowedHost protects against DNS rebinding attacks by allowing only loopback Host headers.
func IsAllowedHost(host string) bool {
	h := strings.TrimSpace(strings.ToLower(host))
	if h == "" {
		return false
	}
	if stripped, _, err := net.SplitHostPort(h); err == nil {
		h = stripped
	}
	h = strings.Trim(h, "[]")
	return h == "127.0.0.1" || h == "localhost" || h == "::1"
}

// isAllowedEfektaTabURL validates that reported tab URLs from browser sessions point to Efekta HTTPS origins.
func isAllowedEfektaTabURL(rawURL string) bool {
	parsed, err := url.Parse(strings.TrimSpace(rawURL))
	if err != nil || parsed.Scheme != "https" {
		return false
	}
	h := strings.ToLower(parsed.Hostname())
	return h == "efekta.com" || strings.HasSuffix(h, ".efekta.com")
}

// IsAllowedWSOrigin prevents malicious web pages (http:// / https://) from hijacking the local WebSocket.
// Only browser extensions (chrome-extension://, moz-extension://, safari-web-extension://) or local tools with no Origin are allowed.
func IsAllowedWSOrigin(origin string) bool {
	origin = strings.TrimSpace(origin)
	if origin == "" {
		return true
	}
	parsed, err := url.Parse(origin)
	if err != nil || parsed.Host == "" || parsed.User != nil || parsed.Path != "" || parsed.RawQuery != "" || parsed.Fragment != "" {
		return false
	}
	switch strings.ToLower(parsed.Scheme) {
	case "chrome-extension", "moz-extension", "safari-web-extension":
		return true
	default:
		return false
	}
}

// IsAllowedAPIRequest protects /api/exec against browser-based CSRF / SSRF attacks.
func IsAllowedAPIRequest(r *http.Request) bool {
	if r.Header.Get("Origin") != "" {
		return false
	}
	if secSite := strings.ToLower(strings.TrimSpace(r.Header.Get("Sec-Fetch-Site"))); secSite != "" && secSite != "none" {
		return false
	}
	return r.Header.Get(ClientHeader) == ClientValue
}

var upgrader = websocket.Upgrader{
	CheckOrigin: func(r *http.Request) bool {
		return IsAllowedHost(r.Host) && IsAllowedWSOrigin(r.Header.Get("Origin"))
	},
}

// ClientSession represents a connected browser extension instance with serialized writes
type ClientSession struct {
	conn         *websocket.Conn
	writeMu      sync.Mutex
	hasEfektaTab bool
	tabURL       string
	userAgent    string
	lastSeen     time.Time
}

func (c *ClientSession) WriteJSONBytes(payload []byte) error {
	c.writeMu.Lock()
	defer c.writeMu.Unlock()
	_ = c.conn.SetWriteDeadline(time.Now().Add(15 * time.Second))
	return c.conn.WriteMessage(websocket.TextMessage, payload)
}

type pendingRequest struct {
	ch      chan protocol.Response
	session *ClientSession
}

// ServerOptions configures a daemon Server instance.
type ServerOptions struct {
	Port         string
	TokenPath    string
	PIDPath      string
	SessionToken string
}

type Server struct {
	mu           sync.Mutex
	clients      map[*ClientSession]bool
	pendingReqs  map[string]pendingRequest
	reqCounter   uint64
	port         string
	tokenPath    string
	pidPath      string
	sessionToken string
}

func NewServerWithOptions(opts ServerOptions) *Server {
	port := GetPort()
	if strings.TrimSpace(opts.Port) != "" {
		port = normalizePort(opts.Port)
	}
	tokenPath := strings.TrimSpace(opts.TokenPath)
	if tokenPath == "" {
		tokenPath = GetSessionTokenPathForPort(port)
	}
	pidPath := strings.TrimSpace(opts.PIDPath)
	if pidPath == "" {
		pidPath = GetPIDFilePathForPort(port)
	}
	token := strings.TrimSpace(opts.SessionToken)
	if token == "" {
		generated, err := GenerateSessionToken()
		if err != nil {
			panic(fmt.Sprintf("daemon: failed to generate session token: %v", err))
		}
		token = generated
	}
	return &Server{
		clients:      make(map[*ClientSession]bool),
		pendingReqs:  make(map[string]pendingRequest),
		port:         port,
		tokenPath:    tokenPath,
		pidPath:      pidPath,
		sessionToken: token,
	}
}

func NewServer() *Server {
	return NewServerWithOptions(ServerOptions{})
}

func (s *Server) Port() string {
	return s.port
}

func (s *Server) SessionToken() string {
	return s.sessionToken
}

func (s *Server) hasValidSessionToken(r *http.Request) bool {
	if s.sessionToken == "" {
		return true
	}
	provided := strings.TrimSpace(r.Header.Get(TokenHeader))
	if provided == "" {
		return false
	}
	return subtle.ConstantTimeCompare([]byte(provided), []byte(s.sessionToken)) == 1
}

func (s *Server) nextID() string {
	val := atomic.AddUint64(&s.reqCounter, 1)
	return fmt.Sprintf("req-%d-%d", time.Now().UnixNano(), val)
}

// selectActiveClient returns the connected browser session that currently has an Efekta tab open,
// falling back to the most recently active extension session.
func (s *Server) selectActiveClient() *ClientSession {
	s.mu.Lock()
	defer s.mu.Unlock()

	var bestWithTab *ClientSession
	var bestAny *ClientSession

	for c := range s.clients {
		if c.hasEfektaTab {
			if bestWithTab == nil || c.lastSeen.After(bestWithTab.lastSeen) {
				bestWithTab = c
			}
		}
		if bestAny == nil || c.lastSeen.After(bestAny.lastSeen) {
			bestAny = c
		}
	}

	if bestWithTab != nil {
		return bestWithTab
	}
	return bestAny
}

// Handle WebSocket connection from browser extension(s)
func (s *Server) handleWS(w http.ResponseWriter, r *http.Request) {
	if !IsAllowedHost(r.Host) {
		http.Error(w, "Forbidden host", http.StatusForbidden)
		return
	}
	if strings.TrimSpace(r.Header.Get("Origin")) == "" && !s.hasValidSessionToken(r) {
		http.Error(w, "Unauthorized: missing or invalid session token", http.StatusUnauthorized)
		return
	}
	conn, err := upgrader.Upgrade(w, r, nil)
	if err != nil {
		log.Printf("[daemon] WS Upgrade rejected/failed: %v", err)
		return
	}
	conn.SetReadLimit(16 << 20)

	session := &ClientSession{
		conn:     conn,
		lastSeen: time.Now(),
	}

	s.mu.Lock()
	s.clients[session] = true
	s.mu.Unlock()

	log.Printf("[daemon] Extension connected from %s (Origin: %s)", conn.RemoteAddr(), r.Header.Get("Origin"))

	connCtx, cancelConn := context.WithCancel(context.Background())
	ttsSem := make(chan struct{}, 4)

	defer func() {
		cancelConn()
		s.mu.Lock()
		delete(s.clients, session)
		for id, req := range s.pendingReqs {
			if req.session == session {
				delete(s.pendingReqs, id)
				select {
				case req.ch <- protocol.Response{
					ID:      id,
					Success: false,
					Error:   "browser extension disconnected while executing command",
				}:
				default:
				}
			}
		}
		s.mu.Unlock()
		conn.Close()
		log.Printf("[daemon] Extension disconnected (%s)", conn.RemoteAddr())
	}()

	for {
		_, msgBytes, err := conn.ReadMessage()
		if err != nil {
			break
		}

		var resp protocol.Response
		if err := json.Unmarshal(msgBytes, &resp); err != nil {
			log.Printf("[daemon] Invalid JSON from extension: %v", err)
			continue
		}

		s.mu.Lock()
		session.lastSeen = time.Now()
		if resp.Type == "hello" || resp.Type == "ping" || resp.Type == "pong" {
			validTab := resp.HasEfektaTab && isAllowedEfektaTabURL(resp.TabURL)
			session.hasEfektaTab = validTab
			if validTab {
				session.tabURL = resp.TabURL
			} else {
				session.tabURL = ""
			}
			if resp.UserAgent != "" {
				session.userAgent = resp.UserAgent
			}
			s.mu.Unlock()
			continue
		}

		if resp.Type == "tts_request" {
			s.mu.Unlock()
			var req ttsRequest
			if err := json.Unmarshal(msgBytes, &req); err != nil {
				out, _ := json.Marshal(struct {
					Type string `json:"type"`
					ID   string `json:"id"`
					ttsResponse
				}{
					Type:        "tts_response",
					ID:          resp.ID,
					ttsResponse: ttsResponse{Success: false, Error: err.Error()},
				})
				_ = session.WriteJSONBytes(out)
				continue
			}
			reqID := resp.ID
			select {
			case ttsSem <- struct{}{}:
				go func(id string, ttsReq ttsRequest) {
					defer func() { <-ttsSem }()
					ttsCtx, cancel := context.WithTimeout(connCtx, 20*time.Second)
					defer cancel()
					result := processTTSRequest(ttsCtx, ttsReq)
					out, err := json.Marshal(struct {
						Type string `json:"type"`
						ID   string `json:"id"`
						ttsResponse
					}{
						Type:        "tts_response",
						ID:          id,
						ttsResponse: result,
					})
					if err == nil && connCtx.Err() == nil {
						_ = session.WriteJSONBytes(out)
					}
				}(reqID, req)
			default:
				out, _ := json.Marshal(struct {
					Type string `json:"type"`
					ID   string `json:"id"`
					ttsResponse
				}{
					Type:        "tts_response",
					ID:          reqID,
					ttsResponse: ttsResponse{Success: false, Error: "too many concurrent TTS requests"},
				})
				_ = session.WriteJSONBytes(out)
			}
			continue
		}

		if resp.ID != "" {
			if req, exists := s.pendingReqs[resp.ID]; exists && req.session == session {
				delete(s.pendingReqs, resp.ID)
				select {
				case req.ch <- resp:
				default:
				}
			}
		}
		s.mu.Unlock()
	}
}

// SendCommand dispatches a command to the active browser extension and waits for response
func (s *Server) SendCommand(cmd protocol.Command, timeout time.Duration) (*protocol.Response, error) {
	return s.SendCommandContext(context.Background(), cmd, timeout)
}

// SendCommandContext dispatches a command to the active browser extension and waits for response or cancellation
func (s *Server) SendCommandContext(ctx context.Context, cmd protocol.Command, timeout time.Duration) (*protocol.Response, error) {
	client := s.selectActiveClient()
	if client == nil {
		return nil, fmt.Errorf("no browser extension connected. Load the extension/ folder in your browser and open https://learn.better.efekta.com")
	}

	s.mu.Lock()
	if cmd.ID == "" {
		cmd.ID = s.nextID()
	}
	respChan := make(chan protocol.Response, 1)
	s.pendingReqs[cmd.ID] = pendingRequest{ch: respChan, session: client}
	s.mu.Unlock()

	payload, err := json.Marshal(cmd)
	if err != nil {
		s.mu.Lock()
		delete(s.pendingReqs, cmd.ID)
		s.mu.Unlock()
		return nil, err
	}

	if err := client.WriteJSONBytes(payload); err != nil {
		s.mu.Lock()
		delete(s.pendingReqs, cmd.ID)
		s.mu.Unlock()
		_ = client.conn.Close()
		return nil, fmt.Errorf("write to browser extension failed: %w", err)
	}

	timer := time.NewTimer(timeout)
	defer timer.Stop()

	select {
	case resp := <-respChan:
		return &resp, nil
	case <-ctx.Done():
		s.mu.Lock()
		delete(s.pendingReqs, cmd.ID)
		s.mu.Unlock()
		return nil, fmt.Errorf("request canceled while waiting for browser extension: %w", ctx.Err())
	case <-timer.C:
		s.mu.Lock()
		delete(s.pendingReqs, cmd.ID)
		s.mu.Unlock()
		return nil, fmt.Errorf("timeout (%v) waiting for browser extension response", timeout)
	}
}

// Handle HTTP API calls from CLI
func (s *Server) handleAPI(w http.ResponseWriter, r *http.Request) {
	if !IsAllowedHost(r.Host) {
		http.Error(w, "Forbidden host", http.StatusForbidden)
		return
	}
	if r.Method != http.MethodPost {
		http.Error(w, "Method not allowed", http.StatusMethodNotAllowed)
		return
	}

	if !IsAllowedAPIRequest(r) {
		http.Error(w, "Forbidden: invalid origin or missing client header", http.StatusForbidden)
		return
	}
	if !s.hasValidSessionToken(r) {
		http.Error(w, "Unauthorized: missing or invalid session token", http.StatusUnauthorized)
		return
	}

	var cmd protocol.Command
	if err := json.NewDecoder(io.LimitReader(r.Body, 1<<20)).Decode(&cmd); err != nil {
		http.Error(w, fmt.Sprintf("Bad JSON: %v", err), http.StatusBadRequest)
		return
	}
	// Always assign a fresh server-generated request ID for HTTP API calls to prevent ID collision/hijacking.
	cmd.ID = ""

	timeout := CommandTimeout(cmd)

	resp, err := s.SendCommandContext(r.Context(), cmd, timeout)
	w.Header().Set("Content-Type", "application/json")
	if err != nil {
		_ = json.NewEncoder(w).Encode(protocol.Response{
			Success: false,
			Error:   err.Error(),
		})
		return
	}

	_ = json.NewEncoder(w).Encode(resp)
}

// Health check endpoint
func (s *Server) handleHealth(w http.ResponseWriter, r *http.Request) {
	if !IsAllowedHost(r.Host) {
		http.Error(w, "Forbidden host", http.StatusForbidden)
		return
	}
	if r.Method != http.MethodGet {
		http.Error(w, "Method not allowed", http.StatusMethodNotAllowed)
		return
	}
	if !IsAllowedWSOrigin(r.Header.Get("Origin")) {
		http.Error(w, "Forbidden origin", http.StatusForbidden)
		return
	}
	if secSite := strings.ToLower(strings.TrimSpace(r.Header.Get("Sec-Fetch-Site"))); secSite != "" && secSite != "none" {
		http.Error(w, "Forbidden cross-site request", http.StatusForbidden)
		return
	}

	s.mu.Lock()
	clientCount := len(s.clients)
	var bestWithTab *ClientSession
	for c := range s.clients {
		if c.hasEfektaTab {
			if bestWithTab == nil || c.lastSeen.After(bestWithTab.lastSeen) {
				bestWithTab = c
			}
		}
	}
	hasEfektaTab := bestWithTab != nil
	tabURL := ""
	if bestWithTab != nil {
		tabURL = bestWithTab.tabURL
	}
	s.mu.Unlock()

	w.Header().Set("Content-Type", "application/json")
	_ = json.NewEncoder(w).Encode(map[string]interface{}{
		"status":           "running",
		"version":          version.Version,
		"port":             s.port,
		"browserConnected": clientCount > 0,
		"connectedClients": clientCount,
		"hasEfektaTab":     hasEfektaTab,
		"tabUrl":           tabURL,
		"time":             time.Now().Unix(),
	})
}

func GetPIDFilePathForPort(port string) string {
	p := normalizePort(port)
	homeName := ".efekta-daemon.pid"
	tmpName := "efekta-daemon.pid"
	if p != WsPort {
		homeName = fmt.Sprintf(".efekta-daemon-%s.pid", p)
		tmpName = fmt.Sprintf("efekta-daemon-%s.pid", p)
	}
	home, err := os.UserHomeDir()
	if err != nil || home == "" {
		return filepath.Join(os.TempDir(), tmpName)
	}
	return filepath.Join(home, homeName)
}

func GetPIDFilePath() string {
	return GetPIDFilePathForPort(GetPort())
}

// GetLogFilePathForPort returns a user-private path for daemon startup logs to avoid shared /tmp symlink races.
func GetLogFilePathForPort(port string) string {
	p := normalizePort(port)
	cacheName := "daemon.log"
	homeName := ".efekta-daemon.log"
	tmpName := "efekta-daemon.log"
	if p != WsPort {
		cacheName = fmt.Sprintf("daemon-%s.log", p)
		homeName = fmt.Sprintf(".efekta-daemon-%s.log", p)
		tmpName = fmt.Sprintf("efekta-daemon-%s.log", p)
	}
	if cacheDir, err := os.UserCacheDir(); err == nil && cacheDir != "" {
		dir := filepath.Join(cacheDir, "efekta")
		if err := os.MkdirAll(dir, 0700); err == nil {
			return filepath.Join(dir, cacheName)
		}
	}
	if home, err := os.UserHomeDir(); err == nil && home != "" {
		return filepath.Join(home, homeName)
	}
	return filepath.Join(os.TempDir(), tmpName)
}

// GetLogFilePath returns a user-private path for daemon startup logs to avoid shared /tmp symlink races.
func GetLogFilePath() string {
	return GetLogFilePathForPort(GetPort())
}

// GetSessionTokenPathForPort returns the session token file path for the given port,
// honoring EFEKTA_TOKEN_PATH when set.
func GetSessionTokenPathForPort(port string) string {
	if override := strings.TrimSpace(os.Getenv("EFEKTA_TOKEN_PATH")); override != "" {
		return override
	}
	p := normalizePort(port)
	cacheName := "session.token"
	homeName := ".efekta-session.token"
	tmpName := "efekta-session.token"
	if p != WsPort {
		cacheName = fmt.Sprintf("session-%s.token", p)
		homeName = fmt.Sprintf(".efekta-session-%s.token", p)
		tmpName = fmt.Sprintf("efekta-session-%s.token", p)
	}
	if cacheDir, err := os.UserCacheDir(); err == nil && cacheDir != "" {
		dir := filepath.Join(cacheDir, "efekta")
		if err := os.MkdirAll(dir, 0700); err == nil {
			return filepath.Join(dir, cacheName)
		}
	}
	if home, err := os.UserHomeDir(); err == nil && home != "" {
		return filepath.Join(home, homeName)
	}
	return filepath.Join(os.TempDir(), tmpName)
}

func GetSessionTokenPath() string {
	return GetSessionTokenPathForPort(GetPort())
}

// GenerateSessionToken returns a 32-byte cryptographically random hex token.
func GenerateSessionToken() (string, error) {
	buf := make([]byte, 32)
	if _, err := rand.Read(buf); err != nil {
		return "", err
	}
	return hex.EncodeToString(buf), nil
}

// WriteSessionToken atomically writes token to tokenPath with 0600 permissions (on Unix)
// inside a 0700 parent directory.
func WriteSessionToken(tokenPath, token string) error {
	tokenPath = strings.TrimSpace(tokenPath)
	token = strings.TrimSpace(token)
	if tokenPath == "" {
		return fmt.Errorf("empty session token path")
	}
	if token == "" {
		return fmt.Errorf("empty session token")
	}
	dir := filepath.Dir(tokenPath)
	if err := os.MkdirAll(dir, 0700); err != nil {
		return err
	}
	tmp, err := os.CreateTemp(dir, ".session-token-*.tmp")
	if err != nil {
		return err
	}
	tmpPath := tmp.Name()
	success := false
	defer func() {
		if !success {
			_ = os.Remove(tmpPath)
		}
	}()
	if runtime.GOOS != "windows" {
		if err := tmp.Chmod(0600); err != nil {
			_ = tmp.Close()
			return err
		}
	}
	if _, err := tmp.Write([]byte(token)); err != nil {
		_ = tmp.Close()
		return err
	}
	if err := tmp.Close(); err != nil {
		return err
	}
	if err := os.Rename(tmpPath, tokenPath); err != nil {
		return err
	}
	success = true
	return nil
}

// ReadSessionToken reads and trims the session token stored at tokenPath.
func ReadSessionToken(tokenPath string) (string, error) {
	data, err := os.ReadFile(strings.TrimSpace(tokenPath))
	if err != nil {
		return "", err
	}
	return strings.TrimSpace(string(data)), nil
}

// RemoveOwnSessionToken removes tokenPath only when its trimmed content matches expectedToken.
func RemoveOwnSessionToken(tokenPath, expectedToken string) {
	expectedToken = strings.TrimSpace(expectedToken)
	if expectedToken == "" {
		return
	}
	data, err := os.ReadFile(strings.TrimSpace(tokenPath))
	if err != nil {
		return
	}
	actual := strings.TrimSpace(string(data))
	if subtle.ConstantTimeCompare([]byte(actual), []byte(expectedToken)) != 1 {
		return
	}
	_ = os.Remove(tokenPath)
}

func writePIDAt(pidPath string, pid int) error {
	return os.WriteFile(pidPath, []byte(strconv.Itoa(pid)), 0600)
}

func removeOwnPIDAt(pidPath string, selfPID int) {
	data, err := os.ReadFile(pidPath)
	if err == nil {
		if pid, convErr := strconv.Atoi(strings.TrimSpace(string(data))); convErr == nil && pid != selfPID {
			return
		}
	}
	_ = os.Remove(pidPath)
}

func forceRemovePIDAt(pidPath string, expectedPID int) {
	if expectedPID > 0 {
		data, err := os.ReadFile(pidPath)
		if err == nil {
			if pid, convErr := strconv.Atoi(strings.TrimSpace(string(data))); convErr == nil && pid != expectedPID {
				return
			}
		}
	}
	_ = os.Remove(pidPath)
}

func WritePID() error {
	return writePIDAt(GetPIDFilePath(), os.Getpid())
}

func RemovePID() {
	removeOwnPIDAt(GetPIDFilePath(), os.Getpid())
}

// ForceRemovePID removes the PID file from a CLI caller (stale cleanup or post-stop cleanup on Windows).
// When expectedPID > 0, it only removes the file if it still matches expectedPID (or holds non-numeric content).
func ForceRemovePID(expectedPID int) {
	forceRemovePIDAt(GetPIDFilePath(), expectedPID)
}

// NewMux returns the HTTP handler mux (used by both Run and unit tests)
func (s *Server) NewMux() *http.ServeMux {
	mux := http.NewServeMux()
	mux.HandleFunc("/ws", s.handleWS)
	mux.HandleFunc("/api/exec", s.handleAPI)
	mux.HandleFunc("/api/tts", s.handleTTS)
	mux.HandleFunc("/api/health", s.handleHealth)
	return mux
}

// closeAllClients closes all connected extension WebSockets during graceful shutdown
func (s *Server) closeAllClients() {
	s.mu.Lock()
	conns := make([]*websocket.Conn, 0, len(s.clients))
	for c := range s.clients {
		conns = append(conns, c.conn)
	}
	s.mu.Unlock()
	for _, conn := range conns {
		_ = conn.Close()
	}
}

// Run starts the daemon server listening for WS and HTTP
func (s *Server) Run() error {
	ln, err := net.Listen("tcp", "127.0.0.1:"+s.port)
	if err != nil {
		return err
	}

	if err := WriteSessionToken(s.tokenPath, s.sessionToken); err != nil {
		_ = ln.Close()
		return fmt.Errorf("failed to write session token %s: %w", s.tokenPath, err)
	}
	defer RemoveOwnSessionToken(s.tokenPath, s.sessionToken)

	if err := writePIDAt(s.pidPath, os.Getpid()); err != nil {
		log.Printf("[daemon] Warning: failed to write PID file %s: %v", s.pidPath, err)
	}
	defer removeOwnPIDAt(s.pidPath, os.Getpid())

	server := &http.Server{
		Addr:              "127.0.0.1:" + s.port,
		Handler:           s.NewMux(),
		ReadHeaderTimeout: 10 * time.Second,
	}

	sigCh := make(chan os.Signal, 1)
	signal.Notify(sigCh, os.Interrupt, syscall.SIGTERM)
	defer signal.Stop(sigCh)

	go func() {
		<-sigCh
		ctx, cancel := context.WithTimeout(context.Background(), 3*time.Second)
		defer cancel()
		s.closeAllClients()
		_ = server.Shutdown(ctx)
	}()

	log.Printf("[daemon] Efekta Bridge Daemon %s started on http://127.0.0.1:%s", version.Version, s.port)
	if err := server.Serve(ln); err != nil && !errors.Is(err, http.ErrServerClosed) {
		return err
	}
	return nil
}

func actionBaseTimeout(action string) time.Duration {
	switch strings.ToLower(action) {
	case "dialogue", "avatar", "autopilot", "auto":
		return 300 * time.Second
	case "speak", "say", "skip_speaking",
		"solve_gaps", "solve_sort", "solve_pair", "solve_order", "solve_sentence", "solve_auto":
		return 120 * time.Second
	case "skip", "solve_choice", "wait", "sleep", "next", "ff", "sort", "pair", "match", "gaps", "fill", "essay", "write", "sequence", "lesson", "unit":
		return 60 * time.Second
	}
	return 25 * time.Second
}

func waitDurationTimeout(delayMs int, rawTarget string) time.Duration {
	ms := delayMs
	if ms <= 0 && rawTarget != "" {
		s := strings.ToLower(strings.TrimSpace(rawTarget))
		if strings.HasSuffix(s, "ms") {
			if n, err := strconv.Atoi(strings.TrimSuffix(s, "ms")); err == nil && n > 0 {
				ms = n
			}
		} else if strings.HasSuffix(s, "s") {
			if f, err := strconv.ParseFloat(strings.TrimSuffix(s, "s"), 64); err == nil && !math.IsNaN(f) && !math.IsInf(f, 0) && f > 0 {
				ms = int(f * 1000)
			}
		} else if n, err := strconv.Atoi(s); err == nil && n > 0 {
			ms = n
		}
	}
	if ms <= 0 {
		return 0
	}
	t := time.Duration(ms)*time.Millisecond + 15*time.Second
	if t > 300*time.Second {
		return 300 * time.Second
	}
	return t
}

// CommandTimeout returns how long the daemon waits for the browser extension to answer a command.
// Long-running macros (dialogue, autopilot) legitimately take minutes: every avatar turn plays video and speech.
func CommandTimeout(cmd protocol.Command) time.Duration {
	if strings.EqualFold(cmd.Action, "batch") {
		timeout := 60 * time.Second
		for _, sub := range cmd.Commands {
			subTimeout := actionBaseTimeout(sub.Action)
			if (strings.EqualFold(sub.Action, "autopilot") || strings.EqualFold(sub.Action, "auto")) && protocol.HasHumanizeToken(sub.Target) {
				subTimeout = 360 * time.Second
			}
			if subTimeout > timeout {
				timeout = subTimeout
			}
			if strings.EqualFold(sub.Action, "wait") || strings.EqualFold(sub.Action, "sleep") {
				if wt := waitDurationTimeout(sub.DelayMs, sub.Target); wt > timeout {
					timeout = wt
				}
			}
		}
		return timeout
	}
	timeout := actionBaseTimeout(cmd.Action)
	if (strings.EqualFold(cmd.Action, "autopilot") || strings.EqualFold(cmd.Action, "auto")) && protocol.HasHumanizeToken(cmd.Target) {
		timeout = 360 * time.Second
	}
	if strings.EqualFold(cmd.Action, "wait") || strings.EqualFold(cmd.Action, "sleep") {
		if wt := waitDurationTimeout(cmd.DelayMs, cmd.Target); wt > timeout {
			timeout = wt
		}
	}
	return timeout
}
