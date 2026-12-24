package daemon

import (
	"bytes"
	"context"
	"encoding/json"
	"net"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"sync"
	"testing"
	"time"

	"efekta-cli/pkg/protocol"
	"efekta-cli/pkg/version"
	"github.com/gorilla/websocket"
)

func TestIsAllowedWSOrigin(t *testing.T) {
	allowed := []string{
		"",
		"chrome-extension://abcdefghijklmnop",
		"moz-extension://12345678-1234-1234-1234-1234567890ab",
		"safari-web-extension://abcdef",
	}
	for _, orig := range allowed {
		if !IsAllowedWSOrigin(orig) {
			t.Errorf("expected origin %q to be allowed", orig)
		}
	}

	blocked := []string{
		"https://evil.com",
		"http://localhost:3000",
		"http://127.0.0.1:8080",
		"null",
		"chrome-extension://",
		"chrome-extension://abcdef/path",
		"moz-extension://user@id",
	}
	for _, orig := range blocked {
		if IsAllowedWSOrigin(orig) {
			t.Errorf("expected origin %q to be blocked", orig)
		}
	}
}

func TestIsAllowedAPIRequest(t *testing.T) {
	// Valid CLI request
	reqValid := httptest.NewRequest(http.MethodPost, "/api/exec", nil)
	reqValid.Header.Set(ClientHeader, ClientValue)
	if !IsAllowedAPIRequest(reqValid) {
		t.Fatal("expected valid CLI request to be allowed")
	}

	// Missing X-Efekta-Client header
	reqNoHeader := httptest.NewRequest(http.MethodPost, "/api/exec", nil)
	if IsAllowedAPIRequest(reqNoHeader) {
		t.Fatal("expected request without X-Efekta-Client header to be rejected")
	}

	// Browser request with Origin header (CSRF attempt)
	reqOrigin := httptest.NewRequest(http.MethodPost, "/api/exec", nil)
	reqOrigin.Header.Set(ClientHeader, ClientValue)
	reqOrigin.Header.Set("Origin", "https://evil.com")
	if IsAllowedAPIRequest(reqOrigin) {
		t.Fatal("expected request with Origin header to be rejected")
	}

	// Browser request with Sec-Fetch-Site: cross-site
	reqSecFetch := httptest.NewRequest(http.MethodPost, "/api/exec", nil)
	reqSecFetch.Header.Set(ClientHeader, ClientValue)
	reqSecFetch.Header.Set("Sec-Fetch-Site", "cross-site")
	if IsAllowedAPIRequest(reqSecFetch) {
		t.Fatal("expected request with Sec-Fetch-Site: cross-site to be rejected")
	}
}

func TestConcurrentWebSocketCommandsAndMultiBrowserRouting(t *testing.T) {
	srv := NewServer()
	ts := httptest.NewServer(srv.NewMux())
	defer ts.Close()

	wsURL := "ws" + strings.TrimPrefix(ts.URL, "http") + "/ws"
	dialer := websocket.Dialer{
		NetDialContext: (&http.Transport{}).DialContext,
	}
	testHTTPClient := &http.Client{
		Transport: &http.Transport{},
	}

	// Connect Browser 1 (no Efekta tab open)
	header := http.Header{}
	header.Set("Origin", "chrome-extension://browser1")
	conn1, _, err := dialer.Dial(wsURL, header)
	if err != nil {
		t.Fatalf("failed to connect browser 1: %v", err)
	}
	defer conn1.Close()

	_ = conn1.WriteJSON(protocol.Response{
		Type:         "hello",
		HasEfektaTab: false,
	})

	// Connect Browser 2 (has Efekta tab open!)
	header2 := http.Header{}
	header2.Set("Origin", "moz-extension://browser2")
	conn2, _, err := dialer.Dial(wsURL, header2)
	if err != nil {
		t.Fatalf("failed to connect browser 2: %v", err)
	}
	defer conn2.Close()

	_ = conn2.WriteJSON(protocol.Response{
		Type:         "hello",
		HasEfektaTab: true,
		TabURL:       "https://learn.better.efekta.com/lesson/1",
	})

	// Mock responder on Browser 2
	go func() {
		for {
			var cmd protocol.Command
			if err := conn2.ReadJSON(&cmd); err != nil {
				return
			}
			_ = conn2.WriteJSON(protocol.Response{
				ID:      cmd.ID,
				Success: true,
				Message: "Handled by Browser 2: " + cmd.Action,
			})
		}
	}()

	// Wait briefly for hello registration
	time.Sleep(50 * time.Millisecond)

	// Fire 20 concurrent requests to verify thread-safe WebSocket writes & routing
	const workers = 20
	var wg sync.WaitGroup
	wg.Add(workers)
	errCh := make(chan error, workers)

	for i := 0; i < workers; i++ {
		go func(idx int) {
			defer wg.Done()
			body, _ := json.Marshal(protocol.Command{
				Action: "click",
				Target: "opt-1",
			})
			req, _ := http.NewRequest(http.MethodPost, ts.URL+"/api/exec", bytes.NewReader(body))
			req.Header.Set("Content-Type", "application/json")
			req.Header.Set(ClientHeader, ClientValue)
			req.Header.Set(TokenHeader, srv.SessionToken())

			resp, err := testHTTPClient.Do(req)
			if err != nil {
				errCh <- err
				return
			}
			defer resp.Body.Close()

			var pResp protocol.Response
			if err := json.NewDecoder(resp.Body).Decode(&pResp); err != nil {
				errCh <- err
				return
			}
			if !pResp.Success || !strings.Contains(pResp.Message, "Handled by Browser 2") {
				t.Errorf("unexpected response: %+v", pResp)
			}
		}(i)
	}

	wg.Wait()
	close(errCh)
	for err := range errCh {
		t.Fatalf("concurrent request failed: %v", err)
	}
}

func TestSplitTextChunks(t *testing.T) {
	chunks := splitTextChunks("I've thought about it. It's time for a change.", 25)
	if len(chunks) != 2 {
		t.Fatalf("expected 2 chunks, got %d: %v", len(chunks), chunks)
	}

	// Oversized single word must be split cleanly without exceeding maxLen
	longWord := strings.Repeat("a", 55)
	longChunks := splitTextChunks(longWord, 20)
	if len(longChunks) != 3 || len(longChunks[0]) != 20 || len(longChunks[1]) != 20 || len(longChunks[2]) != 15 {
		t.Fatalf("unexpected oversized word chunks: %v", longChunks)
	}

	// Non-positive maxLen falls back safely to default 180
	fallback := splitTextChunks("hello world", 0)
	if len(fallback) != 1 || fallback[0] != "hello world" {
		t.Fatalf("unexpected fallback chunks: %v", fallback)
	}
}

func TestValidateTTSLangAndLengthGuard(t *testing.T) {
	for _, valid := range []string{"", "en", "en-US", "en-GB", "pt-BR", "zh-CN"} {
		if _, err := validateTTSLang(valid); err != nil {
			t.Errorf("expected valid lang %q, got error: %v", valid, err)
		}
	}
	for _, invalid := range []string{"--output=/tmp/x", "-f", "en;rm -rf /", "english_long", "../etc"} {
		if _, err := validateTTSLang(invalid); err == nil {
			t.Errorf("expected invalid lang %q to be rejected", invalid)
		}
	}
	if _, err := SynthesizeTTS(strings.Repeat("a", maxTTSRunes+1), "en"); err == nil {
		t.Error("expected oversized TTS text to be rejected")
	}
	if _, err := SynthesizeTTS("hello", "--output=/tmp/evil"); err == nil {
		t.Error("expected flag-like lang to be rejected")
	}
}

func TestIsAllowedAudioResponse(t *testing.T) {
	allowed := [][2]string{
		{"https://cdn.efekta.com/clip", "audio/mpeg"},
		{"https://cdn.efekta.com/clip", "audio/ogg; charset=binary"},
		{"https://cdn.efekta.com/clip", "application/ogg"},
		{"https://cdn.efekta.com/clip.mp3", "application/octet-stream"},
		{"https://cdn.efekta.com/clip.wav?token=1", ""},
		{"https://cdn.efekta.com/video", "video/mp4"},
	}
	for _, tc := range allowed {
		if !isAllowedAudioResponse(tc[0], tc[1]) {
			t.Errorf("expected (%q, %q) to be allowed", tc[0], tc[1])
		}
	}

	blocked := [][2]string{
		{"https://cdn.efekta.com/api/me", "application/json"},
		{"https://cdn.efekta.com/index.html", "text/html; charset=utf-8"},
		{"https://cdn.efekta.com/script.js", "application/javascript"},
		{"https://cdn.efekta.com/secret.txt", "text/plain"},
		{"https://cdn.efekta.com/api/secret", "application/octet-stream"},
		{"https://cdn.efekta.com/api/secret", ""},
	}
	for _, tc := range blocked {
		if isAllowedAudioResponse(tc[0], tc[1]) {
			t.Errorf("expected (%q, %q) to be blocked", tc[0], tc[1])
		}
	}
}

func TestCommandTimeoutLongMacros(t *testing.T) {
	if got := CommandTimeout(protocol.Command{Action: "autopilot"}); got < 300*time.Second {
		t.Errorf("autopilot timeout too short: %v", got)
	}
	if got := CommandTimeout(protocol.Command{Action: "auto"}); got < 300*time.Second {
		t.Errorf("auto alias timeout too short: %v", got)
	}
	if got := CommandTimeout(protocol.Command{Action: "speak"}); got != 120*time.Second {
		t.Errorf("speak timeout should be 120s, got %v", got)
	}
	for _, action := range []string{"solve_gaps", "solve_sort", "solve_pair", "solve_order", "solve_sentence", "solve_auto"} {
		if got := CommandTimeout(protocol.Command{Action: action}); got != 120*time.Second {
			t.Errorf("%s timeout should be 120s, got %v", action, got)
		}
		batchSolver := protocol.Command{Action: "batch", Commands: []protocol.BatchSubCommand{{Action: action}, {Action: "next"}}}
		if got := CommandTimeout(batchSolver); got != 120*time.Second {
			t.Errorf("batch %s timeout should be 120s, got %v", action, got)
		}
	}
	batch := protocol.Command{Action: "batch", Commands: []protocol.BatchSubCommand{{Action: "pick"}, {Action: "dialogue"}}}
	if got := CommandTimeout(batch); got < 300*time.Second {
		t.Errorf("batch with dialogue timeout too short: %v", got)
	}
	speakBatch := protocol.Command{Action: "batch", Commands: []protocol.BatchSubCommand{{Action: "speak"}, {Action: "next"}}}
	if got := CommandTimeout(speakBatch); got != 120*time.Second {
		t.Errorf("batch with speak timeout should be 120s, got %v", got)
	}
	if got := CommandTimeout(protocol.Command{Action: "status"}); got != 25*time.Second {
		t.Errorf("status timeout should be 25s, got %v", got)
	}
}

func TestPendingRequestFailsImmediatelyOnWSDisconnect(t *testing.T) {
	srv := NewServer()
	ts := httptest.NewServer(srv.NewMux())
	defer ts.Close()

	wsURL := "ws" + strings.TrimPrefix(ts.URL, "http") + "/ws"
	dialer := websocket.Dialer{NetDialContext: (&http.Transport{}).DialContext}
	header := http.Header{}
	header.Set("Origin", "chrome-extension://disconnecttest")
	conn, _, err := dialer.Dial(wsURL, header)
	if err != nil {
		t.Fatalf("failed to connect: %v", err)
	}

	_ = conn.WriteJSON(protocol.Response{
		Type:         "hello",
		HasEfektaTab: true,
		TabURL:       "https://learn.better.efekta.com/lesson/1",
	})
	time.Sleep(30 * time.Millisecond)

	// Read the dispatched command and close the socket without answering
	go func() {
		var cmd protocol.Command
		if err := conn.ReadJSON(&cmd); err == nil {
			_ = conn.Close()
		}
	}()

	start := time.Now()
	resp, err := srv.SendCommand(protocol.Command{Action: "autopilot"}, 30*time.Second)
	elapsed := time.Since(start)
	if err != nil {
		t.Fatalf("expected structured failure response, got transport error: %v", err)
	}
	if resp.Success || !strings.Contains(resp.Error, "disconnected") {
		t.Fatalf("expected disconnect error response, got: %+v", resp)
	}
	if elapsed > 2*time.Second {
		t.Fatalf("expected immediate failure on disconnect, took %v", elapsed)
	}
}

func TestSendCommandContextCancelCleansPending(t *testing.T) {
	srv := NewServer()
	ts := httptest.NewServer(srv.NewMux())
	defer ts.Close()

	wsURL := "ws" + strings.TrimPrefix(ts.URL, "http") + "/ws"
	dialer := websocket.Dialer{NetDialContext: (&http.Transport{}).DialContext}
	header := http.Header{}
	header.Set("Origin", "chrome-extension://canceltest")
	conn, _, err := dialer.Dial(wsURL, header)
	if err != nil {
		t.Fatalf("failed to connect: %v", err)
	}
	defer conn.Close()

	_ = conn.WriteJSON(protocol.Response{Type: "hello", HasEfektaTab: true, TabURL: "https://learn.better.efekta.com/"})
	time.Sleep(30 * time.Millisecond)

	ctx, cancel := context.WithTimeout(context.Background(), 60*time.Millisecond)
	defer cancel()

	_, err = srv.SendCommandContext(ctx, protocol.Command{Action: "status"}, 10*time.Second)
	if err == nil || !strings.Contains(err.Error(), "canceled") {
		t.Fatalf("expected cancellation error, got: %v", err)
	}

	srv.mu.Lock()
	remaining := len(srv.pendingReqs)
	srv.mu.Unlock()
	if remaining != 0 {
		t.Fatalf("expected 0 pendingReqs after cancel, got %d", remaining)
	}
}

func TestHandleHealthMethodAndOriginProtection(t *testing.T) {
	srv := NewServer()
	mux := srv.NewMux()

	// Valid GET without Origin
	rec := httptest.NewRecorder()
	req := httptest.NewRequest(http.MethodGet, "http://127.0.0.1:8765/api/health", nil)
	mux.ServeHTTP(rec, req)
	if rec.Code != http.StatusOK {
		t.Fatalf("expected 200 OK, got %d", rec.Code)
	}
	var health map[string]interface{}
	if err := json.Unmarshal(rec.Body.Bytes(), &health); err != nil {
		t.Fatalf("unmarshal health failed: %v", err)
	}
	if health["version"] != version.Version {
		t.Fatalf("expected health version %q, got %#v", version.Version, health["version"])
	}
	if health["port"] != srv.Port() {
		t.Fatalf("expected health port %q, got %#v", srv.Port(), health["port"])
	}

	// POST rejected
	recPost := httptest.NewRecorder()
	reqPost := httptest.NewRequest(http.MethodPost, "http://127.0.0.1:8765/api/health", nil)
	mux.ServeHTTP(recPost, reqPost)
	if recPost.Code != http.StatusMethodNotAllowed {
		t.Fatalf("expected 405 Method Not Allowed, got %d", recPost.Code)
	}

	// Web Origin rejected
	recOrig := httptest.NewRecorder()
	reqOrig := httptest.NewRequest(http.MethodGet, "http://127.0.0.1:8765/api/health", nil)
	reqOrig.Header.Set("Origin", "https://evil.com")
	mux.ServeHTTP(recOrig, reqOrig)
	if recOrig.Code != http.StatusForbidden {
		t.Fatalf("expected 403 Forbidden for web origin, got %d", recOrig.Code)
	}
}

func TestIsAllowedHost(t *testing.T) {
	allowed := []string{
		"127.0.0.1:8765",
		"127.0.0.1",
		"localhost:8765",
		"LOCALHOST",
		"[::1]:8765",
		"::1",
	}
	for _, h := range allowed {
		if !IsAllowedHost(h) {
			t.Errorf("expected Host %q to be allowed", h)
		}
	}

	blocked := []string{
		"",
		"evil.com:8765",
		"127.0.0.1.evil.com:8765",
		"localhost.evil.com",
		"192.168.1.10:8765",
	}
	for _, h := range blocked {
		if IsAllowedHost(h) {
			t.Errorf("expected Host %q to be blocked", h)
		}
	}
}

func TestIsAllowedEfektaTabURL(t *testing.T) {
	if !isAllowedEfektaTabURL("https://learn.better.efekta.com/gap/ui/self-study") {
		t.Error("expected learn.better.efekta.com HTTPS URL to be allowed")
	}
	for _, bad := range []string{
		"",
		"http://learn.better.efekta.com/",
		"https://evil.com/efekta.com",
		"https://efekta.com.evil.com/login",
	} {
		if isAllowedEfektaTabURL(bad) {
			t.Errorf("expected tab URL %q to be rejected", bad)
		}
	}
}

func TestValidateRemoteAudioURLBlocksSSRF(t *testing.T) {
	blockedURLs := []string{
		"http://cdn.efekta.com/audio.mp3",
		"file:///etc/passwd",
		"https://127.0.0.1/secret.mp3",
		"https://169.254.169.254/latest/meta-data/",
		"https://10.0.0.1/internal.mp3",
		"https://172.16.0.5/internal.mp3",
		"https://192.168.1.1/router.mp3",
		"https://100.64.0.1/cgnat.mp3",
		"https://0.0.0.0/zero.mp3",
		"https://192.0.0.1/ietf.mp3",
		"https://192.0.2.1/testnet1.mp3",
		"https://198.18.0.1/bench.mp3",
		"https://198.51.100.1/testnet2.mp3",
		"https://203.0.113.1/testnet3.mp3",
		"https://240.0.0.1/reserved.mp3",
		"https://255.255.255.255/broadcast.mp3",
		"https://[::1]/loopback.mp3",
		"https://[::127.0.0.1]/ipv4compat.mp3",
		"https://[::ffff:127.0.0.1]/mapped.mp3",
		"https://[64:ff9b::127.0.0.1]/nat64.mp3",
		"https://[64:ff9b:1::1]/nat64local.mp3",
		"https://[100::1]/discard.mp3",
		"https://[2001::1]/teredo.mp3",
		"https://[2001:db8::1]/doc.mp3",
		"https://[2002:7f00:1::1]/6to4.mp3",
		"https://[fec0::1]/sitelocal.mp3",
		"https://[fe80::1]/linklocal.mp3",
		"https://localhost:8765/api/health",
		"https://internal.service.local/audio.mp3",
		"https://user:pass@8.8.8.8/audio.mp3",
	}
	for _, u := range blockedURLs {
		if _, err := validateRemoteAudioURL(context.Background(), u); err == nil {
			t.Errorf("expected SSRF URL %q to be blocked", u)
		}
	}

	if !isPublicIP(net.ParseIP("8.8.8.8")) {
		t.Error("expected public IP 8.8.8.8 to pass isPublicIP")
	}
	if !isPublicIP(net.ParseIP("2606:4700:4700::1111")) {
		t.Error("expected public IPv6 2606:4700:4700::1111 to pass isPublicIP")
	}
	if _, err := validateRemoteAudioURL(context.Background(), "https://8.8.8.8/audio.mp3"); err != nil {
		t.Errorf("expected public HTTPS IP URL to pass validation, got: %v", err)
	}
}

func TestPIDLifecycleRemoveOwnAndForceRemove(t *testing.T) {
	pidPath := filepath.Join(t.TempDir(), ".efekta-daemon.pid")

	if err := writePIDAt(pidPath, 4242); err != nil {
		t.Fatalf("writePIDAt failed: %v", err)
	}
	// removeOwnPIDAt with another PID (e.g. CLI PID) must NOT remove a running daemon's PID file
	removeOwnPIDAt(pidPath, 9999)
	if _, err := os.Stat(pidPath); err != nil {
		t.Fatalf("expected PID file to remain when selfPID does not match: %v", err)
	}

	// forceRemovePIDAt with mismatched expectedPID must NOT delete a newer daemon's PID file
	forceRemovePIDAt(pidPath, 1111)
	if _, err := os.Stat(pidPath); err != nil {
		t.Fatalf("expected PID file to remain when expectedPID does not match: %v", err)
	}

	// forceRemovePIDAt with matching expectedPID MUST remove stale/stopped daemon PID file
	forceRemovePIDAt(pidPath, 4242)
	if _, err := os.Stat(pidPath); !os.IsNotExist(err) {
		t.Fatalf("expected PID file to be removed by forceRemovePIDAt, got err=%v", err)
	}

	// Corrupted/invalid PID file cleaned up with expectedPID=0
	if err := os.WriteFile(pidPath, []byte("not-a-pid"), 0600); err != nil {
		t.Fatalf("write corrupted pid: %v", err)
	}
	forceRemovePIDAt(pidPath, 0)
	if _, err := os.Stat(pidPath); !os.IsNotExist(err) {
		t.Fatalf("expected corrupted PID file to be removed, got err=%v", err)
	}

	// removeOwnPIDAt with matching selfPID removes file cleanly
	if err := writePIDAt(pidPath, 7777); err != nil {
		t.Fatalf("writePIDAt failed: %v", err)
	}
	removeOwnPIDAt(pidPath, 7777)
	if _, err := os.Stat(pidPath); !os.IsNotExist(err) {
		t.Fatalf("expected PID file to be removed by matching removeOwnPIDAt, got err=%v", err)
	}
}

func TestHandleAPIOverwritesClientSuppliedID(t *testing.T) {
	srv := NewServer()
	ts := httptest.NewServer(srv.NewMux())
	defer ts.Close()

	wsURL := "ws" + strings.TrimPrefix(ts.URL, "http") + "/ws"
	dialer := websocket.Dialer{NetDialContext: (&http.Transport{}).DialContext}
	header := http.Header{}
	header.Set("Origin", "chrome-extension://idtest")
	conn, _, err := dialer.Dial(wsURL, header)
	if err != nil {
		t.Fatalf("dial failed: %v", err)
	}
	defer conn.Close()

	_ = conn.WriteJSON(protocol.Response{Type: "hello", HasEfektaTab: true, TabURL: "https://learn.better.efekta.com/"})
	time.Sleep(30 * time.Millisecond)

	seenID := make(chan string, 1)
	go func() {
		var cmd protocol.Command
		if err := conn.ReadJSON(&cmd); err == nil {
			seenID <- cmd.ID
			_ = conn.WriteJSON(protocol.Response{ID: cmd.ID, Success: true, Message: "ok"})
		}
	}()

	body, _ := json.Marshal(protocol.Command{ID: "spoofed-id", Action: "status"})
	req, _ := http.NewRequest(http.MethodPost, ts.URL+"/api/exec", bytes.NewReader(body))
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set(ClientHeader, ClientValue)
	req.Header.Set(TokenHeader, srv.SessionToken())
	resp, err := (&http.Client{Transport: &http.Transport{}}).Do(req)
	if err != nil {
		t.Fatalf("HTTP exec failed: %v", err)
	}
	defer resp.Body.Close()

	gotID := <-seenID
	if gotID == "" || gotID == "spoofed-id" {
		t.Fatalf("expected server-generated request ID, got %q", gotID)
	}
}

func TestCommandTimeoutExtendsForLongWait(t *testing.T) {
	if got := CommandTimeout(protocol.Command{Action: "wait", Target: "90s"}); got != 105*time.Second {
		t.Errorf("expected 105s timeout for wait 90s, got %v", got)
	}
	batch := protocol.Command{
		Action: "batch",
		Commands: []protocol.BatchSubCommand{
			{Action: "sleep", DelayMs: 100000, Target: "100000"},
			{Action: "next"},
		},
	}
	if got := CommandTimeout(batch); got != 115*time.Second {
		t.Errorf("expected 115s timeout for batch with 100s sleep, got %v", got)
	}
}

func TestHandleTTSAuthSSRFAndContextCancel(t *testing.T) {
	srv := NewServer()
	mux := srv.NewMux()

	// Missing client header rejected
	rec := httptest.NewRecorder()
	req := httptest.NewRequest(http.MethodPost, "http://127.0.0.1:8765/api/tts", strings.NewReader(`{"text":"hello"}`))
	mux.ServeHTTP(rec, req)
	if rec.Code != http.StatusForbidden {
		t.Fatalf("expected 403 without client header, got %d", rec.Code)
	}

	// SSRF audio URL rejected gracefully with JSON error
	recSSRF := httptest.NewRecorder()
	reqSSRF := httptest.NewRequest(http.MethodPost, "http://127.0.0.1:8765/api/tts", strings.NewReader(`{"url":"https://127.0.0.1/secret.mp3"}`))
	reqSSRF.Header.Set(ClientHeader, ClientValue)
	reqSSRF.Header.Set("Origin", "moz-extension://test-ext")
	mux.ServeHTTP(recSSRF, reqSSRF)
	if recSSRF.Code != http.StatusOK {
		t.Fatalf("expected 200 JSON error payload for blocked audio URL, got %d", recSSRF.Code)
	}
	var tResp ttsResponse
	if err := json.Unmarshal(recSSRF.Body.Bytes(), &tResp); err != nil || tResp.Success || !strings.Contains(tResp.Error, "blocked") {
		t.Fatalf("expected blocked SSRF JSON error, got: %s", recSSRF.Body.String())
	}

	// Canceled context fails immediately without network/process calls
	canceledCtx, cancel := context.WithCancel(context.Background())
	cancel()
	if _, err := SynthesizeTTSContext(canceledCtx, "hello", "en"); err == nil {
		t.Error("expected canceled context error from SynthesizeTTSContext")
	}
	if _, _, err := FetchRemoteAudioContext(canceledCtx, "https://8.8.8.8/a.mp3"); err == nil {
		t.Error("expected canceled context error from FetchRemoteAudioContext")
	}
}

func TestHandleTTSCORSPreflightAndWebSocketRPC(t *testing.T) {
	srv := NewServer()
	mux := srv.NewMux()

	// Extension CORS preflight (Firefox/Zen MV3 + Chrome PNA) must succeed with exact Origin echo
	recPre := httptest.NewRecorder()
	reqPre := httptest.NewRequest(http.MethodOptions, "http://127.0.0.1:8765/api/tts", nil)
	reqPre.Header.Set("Origin", "moz-extension://1234-5678")
	reqPre.Header.Set("Access-Control-Request-Private-Network", "true")
	mux.ServeHTTP(recPre, reqPre)
	if recPre.Code != http.StatusNoContent {
		t.Fatalf("expected 204 for extension OPTIONS preflight, got %d", recPre.Code)
	}
	if got := recPre.Header().Get("Access-Control-Allow-Origin"); got != "moz-extension://1234-5678" {
		t.Fatalf("expected ACAO header echo, got %q", got)
	}
	if got := recPre.Header().Get("Access-Control-Allow-Private-Network"); got != "true" {
		t.Fatalf("expected ACAPN=true, got %q", got)
	}
	if !strings.Contains(recPre.Header().Get("Access-Control-Allow-Headers"), ClientHeader) {
		t.Fatalf("expected ACAH to include %s, got %q", ClientHeader, recPre.Header().Get("Access-Control-Allow-Headers"))
	}

	// Web origin preflight must remain strictly blocked (no ACAO header)
	recEvil := httptest.NewRecorder()
	reqEvil := httptest.NewRequest(http.MethodOptions, "http://127.0.0.1:8765/api/tts", nil)
	reqEvil.Header.Set("Origin", "https://evil.example")
	mux.ServeHTTP(recEvil, reqEvil)
	if recEvil.Code != http.StatusForbidden {
		t.Fatalf("expected 403 for web origin OPTIONS preflight, got %d", recEvil.Code)
	}
	if got := recEvil.Header().Get("Access-Control-Allow-Origin"); got != "" {
		t.Fatalf("web origin must not receive ACAO header, got %q", got)
	}

	// WebSocket TTS RPC handles tts_request -> tts_response (and enforces SSRF/validation guards)
	ts := httptest.NewServer(mux)
	defer ts.Close()
	wsURL := "ws" + strings.TrimPrefix(ts.URL, "http") + "/ws"
	dialer := websocket.Dialer{NetDialContext: (&http.Transport{}).DialContext}
	header := http.Header{}
	header.Set("Origin", "moz-extension://wsttstest")
	conn, _, err := dialer.Dial(wsURL, header)
	if err != nil {
		t.Fatalf("ws dial failed: %v", err)
	}
	defer conn.Close()

	// Seed cache so WS TTS succeeds deterministically without external network
	ttsCacheMu.Lock()
	ttsCache["en|hello ws test"] = []byte("fake-mp3-audio-payload")
	ttsCacheMu.Unlock()
	defer func() {
		ttsCacheMu.Lock()
		delete(ttsCache, "en|hello ws test")
		ttsCacheMu.Unlock()
	}()

	if err := conn.WriteJSON(map[string]string{
		"type": "tts_request",
		"id":   "tts-1",
		"text": "hello ws test",
		"lang": "en",
	}); err != nil {
		t.Fatalf("write tts_request failed: %v", err)
	}
	_ = conn.SetReadDeadline(time.Now().Add(3 * time.Second))
	var wsResp struct {
		Type        string `json:"type"`
		ID          string `json:"id"`
		Success     bool   `json:"success"`
		AudioBase64 string `json:"audioBase64"`
		Source      string `json:"source"`
		Error       string `json:"error"`
	}
	if err := conn.ReadJSON(&wsResp); err != nil {
		t.Fatalf("read tts_response failed: %v", err)
	}
	if wsResp.Type != "tts_response" || wsResp.ID != "tts-1" || !wsResp.Success || wsResp.AudioBase64 == "" {
		t.Fatalf("unexpected ws tts_response: %+v", wsResp)
	}

	// SSRF blocked over WS TTS RPC too
	if err := conn.WriteJSON(map[string]string{
		"type": "tts_request",
		"id":   "tts-ssrf",
		"url":  "https://127.0.0.1/secret.mp3",
	}); err != nil {
		t.Fatalf("write ssrf tts_request failed: %v", err)
	}
	if err := conn.ReadJSON(&wsResp); err != nil {
		t.Fatalf("read ssrf tts_response failed: %v", err)
	}
	if wsResp.Type != "tts_response" || wsResp.ID != "tts-ssrf" || wsResp.Success || !strings.Contains(wsResp.Error, "blocked") {
		t.Fatalf("expected SSRF block over WS, got: %+v", wsResp)
	}
}

func TestCommandTimeoutHumanizedAutopilot(t *testing.T) {
	if got := CommandTimeout(protocol.Command{Action: "autopilot", Target: "40"}); got != 300*time.Second {
		t.Fatalf("expected 300s for regular autopilot, got %v", got)
	}
	if got := CommandTimeout(protocol.Command{Action: "autopilot", Target: "humanize:slow"}); got != 360*time.Second {
		t.Fatalf("expected 360s for humanized autopilot, got %v", got)
	}
	batchCmd := protocol.Command{
		Action: "batch",
		Commands: []protocol.BatchSubCommand{
			{Action: "lesson", Target: "next"},
			{Action: "autopilot", Target: "--humanize=normal"},
		},
	}
	if got := CommandTimeout(batchCmd); got != 360*time.Second {
		t.Fatalf("expected 360s for humanized batch autopilot, got %v", got)
	}
}

func TestAPIExecSessionTokenAuth(t *testing.T) {
	srv := NewServer()
	ts := httptest.NewServer(srv.NewMux())
	defer ts.Close()

	wsURL := "ws" + strings.TrimPrefix(ts.URL, "http") + "/ws"
	dialer := websocket.Dialer{NetDialContext: (&http.Transport{}).DialContext}
	header := http.Header{}
	header.Set("Origin", "chrome-extension://tokentest")
	conn, _, err := dialer.Dial(wsURL, header)
	if err != nil {
		t.Fatalf("extension ws dial failed: %v", err)
	}
	defer conn.Close()

	_ = conn.WriteJSON(protocol.Response{
		Type:         "hello",
		HasEfektaTab: true,
		TabURL:       "https://learn.better.efekta.com/",
	})
	go func() {
		for {
			var cmd protocol.Command
			if err := conn.ReadJSON(&cmd); err != nil {
				return
			}
			_ = conn.WriteJSON(protocol.Response{ID: cmd.ID, Success: true, Message: "ok"})
		}
	}()
	time.Sleep(30 * time.Millisecond)

	client := &http.Client{Transport: &http.Transport{}}
	doExec := func(token string) *http.Response {
		req, _ := http.NewRequest(http.MethodPost, ts.URL+"/api/exec", strings.NewReader(`{"action":"status"}`))
		req.Header.Set("Content-Type", "application/json")
		req.Header.Set(ClientHeader, ClientValue)
		if token != "" {
			req.Header.Set(TokenHeader, token)
		}
		resp, err := client.Do(req)
		if err != nil {
			t.Fatalf("HTTP exec failed: %v", err)
		}
		return resp
	}

	respMissing := doExec("")
	bodyMissing := make([]byte, 256)
	n, _ := respMissing.Body.Read(bodyMissing)
	respMissing.Body.Close()
	if respMissing.StatusCode != http.StatusUnauthorized {
		t.Fatalf("expected 401 for missing token, got %d (%s)", respMissing.StatusCode, string(bodyMissing[:n]))
	}
	if !strings.Contains(string(bodyMissing[:n]), "Unauthorized: missing or invalid session token") {
		t.Fatalf("unexpected 401 message: %s", string(bodyMissing[:n]))
	}

	respWrong := doExec("wrong-token")
	respWrong.Body.Close()
	if respWrong.StatusCode != http.StatusUnauthorized {
		t.Fatalf("expected 401 for wrong token, got %d", respWrong.StatusCode)
	}

	respValid := doExec(srv.SessionToken())
	defer respValid.Body.Close()
	if respValid.StatusCode != http.StatusOK {
		t.Fatalf("expected 200 for valid token, got %d", respValid.StatusCode)
	}
	var pResp protocol.Response
	if err := json.NewDecoder(respValid.Body).Decode(&pResp); err != nil || !pResp.Success {
		t.Fatalf("expected success response for valid token, got err=%v resp=%+v", err, pResp)
	}
}

func TestWSSessionTokenAuth(t *testing.T) {
	srv := NewServer()
	ts := httptest.NewServer(srv.NewMux())
	defer ts.Close()

	wsURL := "ws" + strings.TrimPrefix(ts.URL, "http") + "/ws"
	dialer := websocket.Dialer{NetDialContext: (&http.Transport{}).DialContext}

	// Empty Origin with no token -> 401
	_, respNoTok, err := dialer.Dial(wsURL, http.Header{})
	if err == nil {
		t.Fatal("expected empty-origin WS dial without token to fail")
	}
	if respNoTok == nil || respNoTok.StatusCode != http.StatusUnauthorized {
		t.Fatalf("expected 401 for empty-origin WS without token, got %v", respNoTok)
	}

	// Empty Origin with wrong token -> 401
	badHeader := http.Header{}
	badHeader.Set(TokenHeader, "bad-token")
	_, respBadTok, err := dialer.Dial(wsURL, badHeader)
	if err == nil {
		t.Fatal("expected empty-origin WS dial with wrong token to fail")
	}
	if respBadTok == nil || respBadTok.StatusCode != http.StatusUnauthorized {
		t.Fatalf("expected 401 for empty-origin WS with wrong token, got %v", respBadTok)
	}

	// Empty Origin with valid token -> upgrade succeeds
	goodHeader := http.Header{}
	goodHeader.Set(TokenHeader, srv.SessionToken())
	connGood, _, err := dialer.Dial(wsURL, goodHeader)
	if err != nil {
		t.Fatalf("expected empty-origin WS dial with valid token to succeed, got %v", err)
	}
	_ = connGood.Close()

	// Verified browser extension Origin without token -> upgrade succeeds
	extHeader := http.Header{}
	extHeader.Set("Origin", "chrome-extension://abcdefghijklmnop")
	connExt, _, err := dialer.Dial(wsURL, extHeader)
	if err != nil {
		t.Fatalf("expected chrome-extension WS dial without token to succeed, got %v", err)
	}
	_ = connExt.Close()
}

func TestPortConfigAndPortScopedPaths(t *testing.T) {
	t.Setenv("EFEKTA_TOKEN_PATH", "")
	for _, tc := range []struct {
		env  string
		want string
	}{
		{"", "8765"},
		{"1023", "8765"},
		{"65536", "8765"},
		{"abc", "8765"},
		{" 8775 ", "8775"},
		{"1024", "1024"},
		{"65535", "65535"},
	} {
		t.Setenv("EFEKTA_PORT", tc.env)
		if got := GetPort(); got != tc.want {
			t.Errorf("EFEKTA_PORT=%q: expected %q, got %q", tc.env, tc.want, got)
		}
	}

	// Default port preserves backwards-compatible filenames
	if got := filepath.Base(GetPIDFilePathForPort("8765")); got != ".efekta-daemon.pid" && got != "efekta-daemon.pid" {
		t.Errorf("unexpected default PID filename: %q", got)
	}
	if got := filepath.Base(GetLogFilePathForPort("8765")); got != "daemon.log" && got != ".efekta-daemon.log" && got != "efekta-daemon.log" {
		t.Errorf("unexpected default log filename: %q", got)
	}
	if got := filepath.Base(GetSessionTokenPathForPort("8765")); got != "session.token" && got != ".efekta-session.token" && got != "efekta-session.token" {
		t.Errorf("unexpected default token filename: %q", got)
	}

	// Custom port produces port-scoped filenames
	if got := filepath.Base(GetPIDFilePathForPort("8775")); !strings.Contains(got, "8775") {
		t.Errorf("expected custom port in PID filename, got %q", got)
	}
	if got := filepath.Base(GetLogFilePathForPort("8775")); !strings.Contains(got, "8775") {
		t.Errorf("expected custom port in log filename, got %q", got)
	}
	if got := filepath.Base(GetSessionTokenPathForPort("8775")); !strings.Contains(got, "8775") {
		t.Errorf("expected custom port in token filename, got %q", got)
	}

	// EFEKTA_TOKEN_PATH override takes precedence
	customToken := filepath.Join(t.TempDir(), "custom.token")
	t.Setenv("EFEKTA_TOKEN_PATH", customToken)
	if got := GetSessionTokenPathForPort("8775"); got != customToken {
		t.Errorf("expected EFEKTA_TOKEN_PATH override %q, got %q", customToken, got)
	}

	// GetPort() integrates with ServerOptions defaults
	t.Setenv("EFEKTA_PORT", "8775")
	srv := NewServer()
	if srv.Port() != "8775" {
		t.Errorf("expected server port 8775, got %q", srv.Port())
	}
	if srv.tokenPath != customToken {
		t.Errorf("expected server tokenPath %q, got %q", customToken, srv.tokenPath)
	}
	if len(srv.SessionToken()) != 64 {
		t.Errorf("expected 64-char hex session token, got len=%d", len(srv.SessionToken()))
	}
}

func TestSessionTokenLifecycle(t *testing.T) {
	dir := filepath.Join(t.TempDir(), "nested")
	tokenPath := filepath.Join(dir, "session.token")

	tok1, err := GenerateSessionToken()
	if err != nil || len(tok1) != 64 {
		t.Fatalf("GenerateSessionToken failed: tok=%q err=%v", tok1, err)
	}
	tok2, err := GenerateSessionToken()
	if err != nil || tok2 == tok1 {
		t.Fatalf("expected distinct random tokens, got tok1=%q tok2=%q err=%v", tok1, tok2, err)
	}

	if err := WriteSessionToken(tokenPath, tok1); err != nil {
		t.Fatalf("WriteSessionToken failed: %v", err)
	}
	if runtime.GOOS != "windows" {
		info, err := os.Stat(tokenPath)
		if err != nil {
			t.Fatalf("stat tokenPath: %v", err)
		}
		if info.Mode().Perm() != 0600 {
			t.Fatalf("expected token file mode 0600, got %o", info.Mode().Perm())
		}
	}

	got, err := ReadSessionToken(tokenPath)
	if err != nil || got != tok1 {
		t.Fatalf("ReadSessionToken got (%q, %v), want %q", got, err, tok1)
	}

	// Overwrite atomically
	if err := WriteSessionToken(tokenPath, tok2); err != nil {
		t.Fatalf("overwrite WriteSessionToken failed: %v", err)
	}

	// Mismatched RemoveOwnSessionToken must NOT remove file
	RemoveOwnSessionToken(tokenPath, tok1)
	if _, err := os.Stat(tokenPath); err != nil {
		t.Fatalf("expected token file to remain on mismatch: %v", err)
	}
	RemoveOwnSessionToken(tokenPath, "")
	if _, err := os.Stat(tokenPath); err != nil {
		t.Fatalf("expected token file to remain on empty expectedToken: %v", err)
	}

	// Matching RemoveOwnSessionToken removes file cleanly
	RemoveOwnSessionToken(tokenPath, tok2)
	if _, err := os.Stat(tokenPath); !os.IsNotExist(err) {
		t.Fatalf("expected token file to be removed, got err=%v", err)
	}
}
