package main

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"testing"

	"efekta-cli/pkg/daemon"
	"efekta-cli/pkg/protocol"
	"efekta-cli/pkg/version"
	"efekta-cli/skills"
)

func TestVersionPayloadJSON(t *testing.T) {
	t.Setenv("EFEKTA_PORT", "9123")
	payload := versionPayload()
	raw, err := json.Marshal(payload)
	if err != nil {
		t.Fatalf("marshal version payload: %v", err)
	}
	var got map[string]interface{}
	if err := json.Unmarshal(raw, &got); err != nil {
		t.Fatalf("unmarshal version payload: %v", err)
	}
	if got["version"] != version.Version {
		t.Errorf("version = %v, want %q", got["version"], version.Version)
	}
	if got["goVersion"] != runtime.Version() {
		t.Errorf("goVersion = %v, want %q", got["goVersion"], runtime.Version())
	}
	if got["os"] != runtime.GOOS || got["arch"] != runtime.GOARCH {
		t.Errorf("unexpected os/arch: %v/%v", got["os"], got["arch"])
	}
	if got["port"] != "9123" {
		t.Errorf("port = %v, want 9123", got["port"])
	}
}

func TestPortURLHelpers(t *testing.T) {
	t.Setenv("EFEKTA_PORT", "9456")
	if got := getAPIURL(); got != "http://127.0.0.1:9456/api/exec" {
		t.Errorf("getAPIURL() = %q, want http://127.0.0.1:9456/api/exec", got)
	}
	if got := getHealthURL(); got != "http://127.0.0.1:9456/api/health" {
		t.Errorf("getHealthURL() = %q, want http://127.0.0.1:9456/api/health", got)
	}

	t.Setenv("EFEKTA_PORT", "invalid")
	if got := getAPIURL(); got != "http://127.0.0.1:8765/api/exec" {
		t.Errorf("fallback getAPIURL() = %q, want port 8765", got)
	}
	if got := getHealthURL(); got != "http://127.0.0.1:8765/api/health" {
		t.Errorf("fallback getHealthURL() = %q, want port 8765", got)
	}
}

func TestSendCommandHTTPContextForwardsSessionToken(t *testing.T) {
	tmpDir := t.TempDir()
	tokenPath := filepath.Join(tmpDir, "session.token")
	const wantToken = "secret-session-token-12345"
	if err := os.WriteFile(tokenPath, []byte(wantToken+"\n"), 0600); err != nil {
		t.Fatalf("write token file: %v", err)
	}
	t.Setenv("EFEKTA_TOKEN_PATH", tokenPath)

	var gotToken, gotClient string
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		gotToken = r.Header.Get(daemon.TokenHeader)
		gotClient = r.Header.Get(daemon.ClientHeader)
		w.Header().Set("Content-Type", "application/json")
		_, _ = w.Write([]byte(`{"success":true,"message":"ok"}`))
	}))
	defer srv.Close()

	resp, err := sendCommandHTTPContext(context.Background(), srv.URL, protocol.Command{Action: "status"})
	if err != nil {
		t.Fatalf("sendCommandHTTPContext error: %v", err)
	}
	if !resp.Success {
		t.Fatalf("expected success=true, got %+v", resp)
	}
	if gotClient != daemon.ClientValue {
		t.Errorf("%s = %q, want %q", daemon.ClientHeader, gotClient, daemon.ClientValue)
	}
	if gotToken != wantToken {
		t.Errorf("%s = %q, want %q", daemon.TokenHeader, gotToken, wantToken)
	}
}

func TestSkillMarkdownNonEmpty(t *testing.T) {
	if strings.TrimSpace(skills.SkillMarkdown) == "" {
		t.Fatal("skills.SkillMarkdown must not be empty")
	}
	if !strings.Contains(skills.SkillMarkdown, "efekta") {
		t.Errorf("expected skills.SkillMarkdown to mention efekta")
	}
}

func TestDoctorChecks(t *testing.T) {
	findCheck := func(r doctorReport, name string) doctorCheck {
		t.Helper()
		for _, c := range r.Checks {
			if c.Name == name {
				return c
			}
		}
		t.Fatalf("missing doctor check %q in %+v", name, r.Checks)
		return doctorCheck{}
	}

	tmpDir := t.TempDir()
	binDir := filepath.Join(tmpDir, "bin")
	if err := os.MkdirAll(binDir, 0755); err != nil {
		t.Fatalf("mkdir bin: %v", err)
	}
	tokenPath := filepath.Join(tmpDir, "session.token")
	if err := os.WriteFile(tokenPath, []byte("abc"), 0600); err != nil {
		t.Fatalf("write token: %v", err)
	}
	logPath := filepath.Join(tmpDir, "daemon.log")

	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		_ = json.NewEncoder(w).Encode(map[string]interface{}{
			"status":           "running",
			"version":          "1.2.3",
			"browserConnected": true,
			"hasEfektaTab":     true,
			"tabUrl":           "https://learn.better.efekta.com",
		})
	}))
	defer srv.Close()

	report := runDoctorChecks(doctorOptions{
		ExePath:    filepath.Join(binDir, "efekta"),
		PathEnv:    binDir,
		HomeDir:    tmpDir,
		Port:       "18765",
		HealthURL:  srv.URL,
		TokenPath:  tokenPath,
		LogPath:    logPath,
		CLIVersion: "1.2.3",
		GOOS:       runtime.GOOS,
	})
	if !report.OK {
		t.Fatalf("expected report.OK=true, got %+v", report)
	}
	for _, name := range []string{"binary_path", "daemon_health", "daemon_version", "session_token", "browser_extension", "daemon_log"} {
		if c := findCheck(report, name); c.Status != "ok" {
			t.Errorf("check %s = %q (%s), want ok", name, c.Status, c.Detail)
		}
	}

	// Version mismatch should warn.
	mismatchReport := runDoctorChecks(doctorOptions{
		ExePath:    filepath.Join(binDir, "efekta"),
		PathEnv:    binDir,
		HomeDir:    tmpDir,
		Port:       "18765",
		HealthURL:  srv.URL,
		TokenPath:  tokenPath,
		LogPath:    logPath,
		CLIVersion: "9.9.9",
		GOOS:       runtime.GOOS,
	})
	if c := findCheck(mismatchReport, "daemon_version"); c.Status != "warn" {
		t.Errorf("expected version mismatch warn, got %q (%s)", c.Status, c.Detail)
	}

	// POSIX permission warning on overly broad session.token.
	if runtime.GOOS != "windows" {
		if err := os.Chmod(tokenPath, 0644); err != nil {
			t.Fatalf("chmod token: %v", err)
		}
		permReport := runDoctorChecks(doctorOptions{
			ExePath:    filepath.Join(binDir, "efekta"),
			PathEnv:    binDir,
			HomeDir:    tmpDir,
			Port:       "18765",
			HealthURL:  srv.URL,
			TokenPath:  tokenPath,
			LogPath:    logPath,
			CLIVersion: "1.2.3",
			GOOS:       runtime.GOOS,
		})
		if c := findCheck(permReport, "session_token"); c.Status != "warn" {
			t.Errorf("expected session_token permission warn for 0644, got %q (%s)", c.Status, c.Detail)
		}
	}

	// Stopped daemon + missing token remains non-fatal.
	stoppedReport := runDoctorChecks(doctorOptions{
		ExePath:    filepath.Join(tmpDir, "elsewhere", "efekta"),
		PathEnv:    "",
		HomeDir:    tmpDir,
		Port:       "1",
		HealthURL:  "http://127.0.0.1:1/api/health",
		TokenPath:  filepath.Join(tmpDir, "missing.token"),
		LogPath:    logPath,
		CLIVersion: "1.2.3",
		GOOS:       runtime.GOOS,
	})
	if !stoppedReport.OK {
		t.Fatalf("expected stoppedReport.OK=true, got %+v", stoppedReport)
	}
	if c := findCheck(stoppedReport, "daemon_health"); c.Status != "info" {
		t.Errorf("expected stopped daemon_health info, got %q", c.Status)
	}
	if c := findCheck(stoppedReport, "session_token"); c.Status != "info" {
		t.Errorf("expected missing session_token info when stopped, got %q", c.Status)
	}
}

func TestSetupDryRunMergeBackupAndTOML(t *testing.T) {
	home := t.TempDir()
	xdg := filepath.Join(home, ".config")
	env := setupEnv{
		GOOS:          "linux",
		HomeDir:       home,
		XDGConfigHome: xdg,
		ExePath:       "/usr/local/bin/efekta",
		LookPathFn:    func(string) (string, error) { return "", os.ErrNotExist },
	}

	// 1. Seed existing Cursor JSON config.
	cursorCfg := filepath.Join(home, ".cursor", "mcp.json")
	if err := os.MkdirAll(filepath.Dir(cursorCfg), 0700); err != nil {
		t.Fatalf("mkdir .cursor: %v", err)
	}
	origCursor := "{\n  \"mcpServers\": {\n    \"other\": { \"command\": \"other-mcp\" }\n  }\n}\n"
	if err := os.WriteFile(cursorCfg, []byte(origCursor), 0600); err != nil {
		t.Fatalf("write cursor config: %v", err)
	}

	// --dry-run must NOT modify file or create backup.
	dryPayload, hasErr, err := executeSetup([]string{"cursor", "--dry-run"}, env)
	if err != nil || hasErr {
		t.Fatalf("setup cursor --dry-run failed: hasErr=%v err=%v", hasErr, err)
	}
	if dryPayload["dryRun"] != true {
		t.Fatalf("expected dryRun=true, got %v", dryPayload["dryRun"])
	}
	if data, _ := os.ReadFile(cursorCfg); string(data) != origCursor {
		t.Fatalf("--dry-run modified %s", cursorCfg)
	}
	if _, statErr := os.Stat(cursorCfg + ".efekta.bak"); !os.IsNotExist(statErr) {
		t.Fatalf("--dry-run should not create backup file")
	}

	// Real write merges preserving existing server and writes .efekta.bak.
	payload, hasErr, err := executeSetup([]string{"cursor"}, env)
	if err != nil || hasErr {
		t.Fatalf("setup cursor failed: hasErr=%v err=%v payload=%+v", hasErr, err, payload)
	}
	bakData, err := os.ReadFile(cursorCfg + ".efekta.bak")
	if err != nil || string(bakData) != origCursor {
		t.Fatalf("unexpected backup content: err=%v data=%q", err, string(bakData))
	}
	var merged map[string]interface{}
	newCursorData, err := os.ReadFile(cursorCfg)
	if err != nil {
		t.Fatalf("read updated cursor config: %v", err)
	}
	if err := json.Unmarshal(newCursorData, &merged); err != nil {
		t.Fatalf("parse updated cursor config: %v", err)
	}
	servers := merged["mcpServers"].(map[string]interface{})
	if _, ok := servers["other"]; !ok {
		t.Errorf("expected existing 'other' server to be preserved, got %+v", servers)
	}
	efEntry := servers["efekta"].(map[string]interface{})
	if efEntry["command"] != env.ExePath {
		t.Errorf("efekta command = %v, want %q", efEntry["command"], env.ExePath)
	}

	// 2. JSONC merge for Zed (comments + trailing comma).
	zedCfg := filepath.Join(xdg, "zed", "settings.json")
	if err := os.MkdirAll(filepath.Dir(zedCfg), 0700); err != nil {
		t.Fatalf("mkdir zed: %v", err)
	}
	origZed := "{\n  // user comment\n  \"theme\": \"One Dark\",\n  \"context_servers\": {\n    \"existing\": { \"command\": \"foo\", },\n  },\n}\n"
	if err := os.WriteFile(zedCfg, []byte(origZed), 0600); err != nil {
		t.Fatalf("write zed config: %v", err)
	}
	if _, hasErr, err := executeSetup([]string{"zed"}, env); err != nil || hasErr {
		t.Fatalf("setup zed failed: hasErr=%v err=%v", hasErr, err)
	}
	var zedRoot map[string]interface{}
	zedBytes, _ := os.ReadFile(zedCfg)
	if err := json.Unmarshal(zedBytes, &zedRoot); err != nil {
		t.Fatalf("parse updated zed config: %v", err)
	}
	if zedRoot["theme"] != "One Dark" {
		t.Errorf("expected theme to be preserved, got %v", zedRoot["theme"])
	}
	zedServers := zedRoot["context_servers"].(map[string]interface{})
	if _, ok := zedServers["existing"]; !ok {
		t.Errorf("expected existing zed server preserved")
	}
	if _, ok := zedServers["efekta"]; !ok {
		t.Errorf("expected efekta zed server added")
	}

	// 3. TOML upsert for codex preserves unrelated section and updates idempotently.
	codexCfg := filepath.Join(home, ".codex", "config.toml")
	if err := os.MkdirAll(filepath.Dir(codexCfg), 0700); err != nil {
		t.Fatalf("mkdir codex: %v", err)
	}
	origCodex := "model = \"o3\"\n\n[mcp_servers.other]\ncommand = \"other\"\n"
	if err := os.WriteFile(codexCfg, []byte(origCodex), 0600); err != nil {
		t.Fatalf("write codex config: %v", err)
	}
	if _, hasErr, err := executeSetup([]string{"codex"}, env); err != nil || hasErr {
		t.Fatalf("setup codex failed: hasErr=%v err=%v", hasErr, err)
	}
	if _, hasErr, err := executeSetup([]string{"codex"}, env); err != nil || hasErr {
		t.Fatalf("second setup codex failed: hasErr=%v err=%v", hasErr, err)
	}
	codexTextBytes, _ := os.ReadFile(codexCfg)
	codexText := string(codexTextBytes)
	if !strings.Contains(codexText, "[mcp_servers.other]") {
		t.Errorf("expected unrelated TOML section preserved, got:\n%s", codexText)
	}
	if strings.Count(codexText, "[mcp_servers.efekta]") != 1 {
		t.Errorf("expected exactly one [mcp_servers.efekta] section, got:\n%s", codexText)
	}

	// 4. Invalid client returns error.
	if _, _, err := executeSetup([]string{"nonexistent-client"}, env); err == nil {
		t.Fatal("expected error for invalid setup client")
	}
}

func TestCompletionScripts(t *testing.T) {
	for _, shell := range []string{"bash", "zsh", "fish", "powershell"} {
		script, err := completionScript(shell)
		if err != nil {
			t.Fatalf("completionScript(%q) error: %v", shell, err)
		}
		if strings.TrimSpace(script) == "" {
			t.Fatalf("completionScript(%q) returned empty script", shell)
		}
		tokens := []string{"daemon", "solve", "lesson", "setup", "completion", "doctor", "version", "--json", "--dry-run"}
		if shell == "fish" {
			tokens = []string{"daemon", "solve", "lesson", "setup", "completion", "doctor", "version", "-l json", "-l dry-run"}
		}
		for _, token := range tokens {
			if !strings.Contains(script, token) {
				t.Errorf("completionScript(%q) missing token %q", shell, token)
			}
		}
	}
	if _, err := completionScript("tcsh"); err == nil {
		t.Fatal("expected error for unsupported shell")
	}
}
