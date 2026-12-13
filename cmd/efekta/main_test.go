package main

import (
	"context"
	"net"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"efekta-cli/pkg/protocol"
)

func TestParseBatchString(t *testing.T) {
	input := `click "Start Lesson"; wait 120; drag item-1 slot-2; type input-1 "goes to work"; press Enter; scroll down; wait video-end; solve choice`
	cmds := ParseBatchString(input)

	if len(cmds) != 8 {
		t.Fatalf("expected 8 parsed batch commands, got %d: %+v", len(cmds), cmds)
	}

	if cmds[0].Action != "click" || cmds[0].Target != "Start Lesson" {
		t.Errorf("unexpected cmd[0]: %+v", cmds[0])
	}
	if cmds[1].Action != "sleep" || cmds[1].DelayMs != 120 {
		t.Errorf("unexpected cmd[1]: %+v", cmds[1])
	}
	if cmds[2].Action != "drag" || cmds[2].Source != "item-1" || cmds[2].Target != "slot-2" {
		t.Errorf("unexpected cmd[2]: %+v", cmds[2])
	}
	if cmds[3].Action != "type" || cmds[3].Target != "input-1" || cmds[3].Text != "goes to work" {
		t.Errorf("unexpected cmd[3]: %+v", cmds[3])
	}
	if cmds[4].Action != "press" || cmds[4].Target != "Enter" {
		t.Errorf("unexpected cmd[4]: %+v", cmds[4])
	}
	if cmds[5].Action != "scroll" || cmds[5].Direction != "down" {
		t.Errorf("unexpected cmd[5]: %+v", cmds[5])
	}
	if cmds[6].Action != "wait" || cmds[6].Target != "video-end" {
		t.Errorf("unexpected cmd[6]: %+v", cmds[6])
	}
	if cmds[7].Action != "solve_choice" {
		t.Errorf("unexpected cmd[7]: %+v", cmds[7])
	}
}

func TestParseTurboBatchCommands(t *testing.T) {
	input := `pick opt-1,opt-3; pair slot-1:item-3, slot-2:item-1; sort slot-1:item-1,item-2; gaps wait, better, time; essay auto; sequence First time; speak all; lesson U1L2; next`
	cmds := ParseBatchString(input)

	if len(cmds) != 9 {
		t.Fatalf("expected 9 turbo batch commands, got %d: %+v", len(cmds), cmds)
	}
	if cmds[0].Action != "pick" || cmds[0].Target != "opt-1,opt-3" {
		t.Errorf("unexpected pick cmd: %+v", cmds[0])
	}
	if cmds[1].Action != "pair" || cmds[1].Target != "slot-1:item-3, slot-2:item-1" {
		t.Errorf("unexpected pair cmd: %+v", cmds[1])
	}
	if cmds[2].Action != "sort" || cmds[2].Target != "slot-1:item-1,item-2" {
		t.Errorf("unexpected sort cmd: %+v", cmds[2])
	}
	if cmds[3].Action != "gaps" || cmds[3].Target != "wait, better, time" {
		t.Errorf("unexpected gaps cmd: %+v", cmds[3])
	}
	if cmds[4].Action != "essay" || cmds[4].Target != "auto" {
		t.Errorf("unexpected essay cmd: %+v", cmds[4])
	}
	if cmds[5].Action != "sequence" || cmds[5].Target != "First time" {
		t.Errorf("unexpected sequence cmd: %+v", cmds[5])
	}
	if cmds[6].Action != "speak" || cmds[6].Target != "all" {
		t.Errorf("unexpected speak cmd: %+v", cmds[6])
	}
	if cmds[7].Action != "lesson" || cmds[7].Target != "U1L2" {
		t.Errorf("unexpected lesson cmd: %+v", cmds[7])
	}
	if cmds[8].Action != "next" || cmds[8].Amount != 9 {
		t.Errorf("unexpected next cmd: %+v", cmds[8])
	}
}

func TestJoinCLIArgs(t *testing.T) {
	tests := []struct {
		name string
		args []string
		want string
	}{
		{
			name: "single quoted arg from cmd.exe",
			args: []string{"'pick", "opt-1;", "next'"},
			want: "pick opt-1; next",
		},
		{
			name: "double quoted single token",
			args: []string{"pick opt-1; next"},
			want: "pick opt-1; next",
		},
		{
			name: "unquoted multi-arg sequence",
			args: []string{"sequence", "First", "time.", "Yeah; next"},
			want: "sequence First time. Yeah; next",
		},
		{
			name: "preserves internal quotes without outer pair",
			args: []string{`sequence 'hi'; say 'bye'`},
			want: `sequence 'hi'; say 'bye'`,
		},
		{
			name: "preserves mismatched quote edges",
			args: []string{`sequence 'hi`},
			want: `sequence 'hi`,
		},
		{
			name: "preserves multiple quoted args",
			args: []string{`"a, b", "c, d"`},
			want: `"a, b", "c, d"`,
		},
	}

	for _, tc := range tests {
		t.Run(tc.name, func(t *testing.T) {
			if got := joinCLIArgs(tc.args); got != tc.want {
				t.Errorf("joinCLIArgs(%q) = %q, want %q", tc.args, got, tc.want)
			}
		})
	}
}

func TestParseScrollArgs(t *testing.T) {
	tests := []struct {
		args    []string
		wantDir string
		wantAmt int
	}{
		{nil, "down", 400},
		{[]string{"up"}, "up", 400},
		{[]string{"UP", "650"}, "up", 650},
		{[]string{"down", "250"}, "down", 250},
		{[]string{"-300"}, "down", -300},
		{[]string{"800"}, "down", 800},
	}
	for _, tc := range tests {
		dir, amt := parseScrollArgs(tc.args)
		if dir != tc.wantDir || amt != tc.wantAmt {
			t.Errorf("parseScrollArgs(%v) = (%q, %d), want (%q, %d)", tc.args, dir, amt, tc.wantDir, tc.wantAmt)
		}
	}
}

func TestCheckDaemonHealthRejectsNonDaemon200(t *testing.T) {
	// Unrelated server serving 200 HTML must NOT pass daemon health check
	htmlSrv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.WriteHeader(http.StatusOK)
		_, _ = w.Write([]byte("<html>Not Efekta</html>"))
	}))
	defer htmlSrv.Close()
	if _, ok := checkDaemonHealth(htmlSrv.URL); ok {
		t.Error("expected HTML 200 response to fail daemon health check")
	}

	// Valid efekta daemon JSON response must pass
	okSrv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		_, _ = w.Write([]byte(`{"status":"running","browserConnected":true}`))
	}))
	defer okSrv.Close()
	data, ok := checkDaemonHealth(okSrv.URL)
	if !ok || data["browserConnected"] != true {
		t.Errorf("expected valid daemon health response to pass, got ok=%v data=%v", ok, data)
	}
}

func TestSendCommandHTTPReportsHTTPErrorStatus(t *testing.T) {
	errSrv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		http.Error(w, "Forbidden host", http.StatusForbidden)
	}))
	defer errSrv.Close()

	_, err := sendCommandHTTP(errSrv.URL, protocol.Command{Action: "status"})
	if err == nil || !strings.Contains(err.Error(), "HTTP 403") || !strings.Contains(err.Error(), "Forbidden host") {
		t.Fatalf("expected HTTP 403 error message, got: %v", err)
	}
}

func TestParseOutputFlagRejectsMissingOrFlagPath(t *testing.T) {
	if p, err := parseOutputFlag([]string{"screen", "-o", "out.png", "--json"}); err != nil || p != "out.png" {
		t.Fatalf("expected out.png, got (%q, %v)", p, err)
	}
	if _, err := parseOutputFlag([]string{"screen", "-o", "--json"}); err == nil {
		t.Error("expected error when -o is immediately followed by --json")
	}
	if _, err := parseOutputFlag([]string{"screen", "--output"}); err == nil {
		t.Error("expected error when --output is missing a path")
	}
}

func TestResolveExecutablePathHandlesDeletedBinary(t *testing.T) {
	tmpFile := t.TempDir() + "/efekta"
	if err := os.WriteFile(tmpFile, []byte("bin"), 0755); err != nil {
		t.Fatalf("write tmp binary: %v", err)
	}
	got := resolveExecutablePath(tmpFile+" (deleted)", os.Stat, func(string) (string, error) {
		return "/fallback/efekta", nil
	})
	if got != tmpFile {
		t.Fatalf("expected cleaned path %q, got %q", tmpFile, got)
	}

	gotFallback := resolveExecutablePath("/nonexistent/efekta (deleted)", os.Stat, func(string) (string, error) {
		return "/usr/local/bin/efekta", nil
	})
	if gotFallback != "/usr/local/bin/efekta" {
		t.Fatalf("expected LookPath fallback, got %q", gotFallback)
	}
}

func TestWaitForBrowserConnected(t *testing.T) {
	calls := 0
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		calls++
		w.Header().Set("Content-Type", "application/json")
		if calls < 2 {
			_, _ = w.Write([]byte(`{"status":"running","browserConnected":false}`))
			return
		}
		_, _ = w.Write([]byte(`{"status":"running","browserConnected":true}`))
	}))
	defer srv.Close()

	if !waitForBrowserConnected(srv.URL, 500*time.Millisecond, 10*time.Millisecond) {
		t.Fatal("expected waitForBrowserConnected to succeed on second poll")
	}
	if calls < 2 {
		t.Fatalf("expected at least 2 polls, got %d", calls)
	}
}

func TestDoubleDashStopsFlagParsingAndCompactFilter(t *testing.T) {
	args := []string{"type", "--json", "input-1", "--", "-c", "--json", "-o", "literal"}
	jsonOut, compactOut := parseGlobalFlags(args)
	if !jsonOut || compactOut {
		t.Fatalf("expected jsonOut=true compactOut=false before --, got (%v, %v)", jsonOut, compactOut)
	}
	clean := stripFlags(args)
	want := []string{"type", "input-1", "-c", "--json", "-o", "literal"}
	if strings.Join(clean, "|") != strings.Join(want, "|") {
		t.Fatalf("stripFlags(%v) = %v, want %v", args, clean, want)
	}
	outPath, err := parseOutputFlag([]string{"screen", "--", "-o", "ignored.png"})
	if err != nil || outPath != "screenshot.png" {
		t.Fatalf("expected -o after -- to be ignored, got (%q, %v)", outPath, err)
	}

	resp := &protocol.Response{
		Success: true,
		Data:    map[string]interface{}{"exerciseType": "multiple_choice", "elements": []interface{}{"el1"}},
		Results: []interface{}{
			map[string]interface{}{
				"action": "lesson",
				"data":   map[string]interface{}{"elements": []interface{}{"nested1"}, "elementsCount": 1},
				"autoAdvance": map[string]interface{}{
					"data": map[string]interface{}{"elements": []interface{}{"nested2"}, "elementsCount": 2},
				},
			},
		},
	}
	applyCompactFilter(resp, true)
	if _, has := resp.Data.(map[string]interface{})["elements"]; has {
		t.Fatal("expected applyCompactFilter to strip top-level elements key")
	}
	res0 := resp.Results.([]interface{})[0].(map[string]interface{})
	if _, has := res0["data"].(map[string]interface{})["elements"]; has {
		t.Fatal("expected applyCompactFilter to strip nested results[*].data.elements")
	}
	if _, has := res0["autoAdvance"].(map[string]interface{})["data"].(map[string]interface{})["elements"]; has {
		t.Fatal("expected applyCompactFilter to strip nested results[*].autoAdvance.data.elements")
	}
}

func TestIsEfektaDaemonCmdline(t *testing.T) {
	tests := []struct {
		name    string
		cmdline []byte
		want    bool
	}{
		{
			name:    "installed binary",
			cmdline: []byte("/home/user/.local/bin/efekta\x00daemon\x00run\x00"),
			want:    true,
		},
		{
			name:    "release binary name",
			cmdline: []byte("/tmp/efekta-linux-amd64\x00daemon\x00run\x00"),
			want:    true,
		},
		{
			name:    "windows binary name",
			cmdline: []byte("efekta.exe\x00daemon\x00run\x00"),
			want:    true,
		},
		{
			name:    "mcp subcommand is not daemon run",
			cmdline: []byte("/home/user/.local/bin/efekta\x00mcp\x00"),
			want:    false,
		},
		{
			name:    "status subcommand is not daemon run",
			cmdline: []byte("/home/user/.local/bin/efekta\x00daemon\x00status\x00"),
			want:    false,
		},
		{
			name:    "unrelated process",
			cmdline: []byte("/usr/bin/python3\x00daemon\x00run\x00"),
			want:    false,
		},
	}

	for _, tc := range tests {
		t.Run(tc.name, func(t *testing.T) {
			if got := isEfektaDaemonCmdline(tc.cmdline); got != tc.want {
				t.Errorf("isEfektaDaemonCmdline(%q) = %v, want %v", tc.cmdline, got, tc.want)
			}
		})
	}
}

func TestReadDaemonLogTailFrom(t *testing.T) {
	logPath := filepath.Join(t.TempDir(), "daemon.log")
	initial := "old error line\n"
	if err := os.WriteFile(logPath, []byte(initial), 0600); err != nil {
		t.Fatalf("write initial log: %v", err)
	}
	offset := int64(len(initial))
	if got := readDaemonLogTailFrom(logPath, offset); got != "" {
		t.Fatalf("expected empty delta before new writes, got %q", got)
	}

	f, err := os.OpenFile(logPath, os.O_WRONLY|os.O_APPEND, 0600)
	if err != nil {
		t.Fatalf("open append: %v", err)
	}
	_, _ = f.WriteString("line 1\nDaemon failed: bind: address already in use\n")
	_ = f.Close()

	if got := readDaemonLogTailFrom(logPath, offset); got != "Daemon failed: bind: address already in use" {
		t.Fatalf("unexpected new tail: %q", got)
	}

	// If file shrinks/rotates below offset, fall back safely to start of file
	if err := os.WriteFile(logPath, []byte("short\n"), 0600); err != nil {
		t.Fatalf("rewrite short log: %v", err)
	}
	if got := readDaemonLogTailFrom(logPath, offset+100); got != "short" {
		t.Fatalf("expected fallback tail 'short', got %q", got)
	}
}

func TestReadPIDFileIntAndIsLocalPortInUse(t *testing.T) {
	pidPath := filepath.Join(t.TempDir(), "daemon.pid")
	if _, ok := readPIDFileInt(pidPath); ok {
		t.Fatal("expected missing PID file to return false")
	}
	_ = os.WriteFile(pidPath, []byte("not-a-pid\n"), 0600)
	if _, ok := readPIDFileInt(pidPath); ok {
		t.Fatal("expected invalid PID file to return false")
	}
	_ = os.WriteFile(pidPath, []byte("4242\n"), 0600)
	if pid, ok := readPIDFileInt(pidPath); !ok || pid != 4242 {
		t.Fatalf("expected (4242, true), got (%d, %v)", pid, ok)
	}

	ln, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatalf("listen: %v", err)
	}
	_, port, _ := net.SplitHostPort(ln.Addr().String())
	if !isLocalPortInUse(port) {
		t.Fatalf("expected listening port %s to be detected in use", port)
	}
	_ = ln.Close()
	if isLocalPortInUse(port) {
		t.Fatalf("expected closed port %s not to be detected in use", port)
	}
}

func TestFindConfirmedEfektaDaemonPIDsExcludesSelf(t *testing.T) {
	self := os.Getpid()
	for _, pid := range findConfirmedEfektaDaemonPIDs() {
		if pid == self {
			t.Fatalf("findConfirmedEfektaDaemonPIDs returned current test PID %d", self)
		}
	}
}

func TestRunAutopilotLoopHumanizeChunksAndStopsCleanly(t *testing.T) {
	fFalse := false
	fTrue := true

	// 1. Multi-chunk run continues automatically until lesson_completed and merges steps + autoReadNotes
	var calls []protocol.Command
	mockExec := func(ctx context.Context, cmd protocol.Command) (*protocol.Response, error) {
		calls = append(calls, cmd)
		switch len(calls) {
		case 1:
			return &protocol.Response{
				Success:    true,
				NeedsAgent: &fFalse,
				Humanize:   "slow",
				Steps:      []string{"step-1", "step-2"},
				Data:       map[string]interface{}{"autoReadNotes": []interface{}{"note-a"}},
			}, nil
		case 2:
			return &protocol.Response{
				Success:    true,
				NeedsAgent: &fFalse,
				Humanize:   "slow",
				Steps:      []string{"step-3"},
				Data:       map[string]interface{}{"autoReadNotes": []interface{}{"note-b", "note-a"}},
			}, nil
		default:
			return &protocol.Response{
				Success:    true,
				NeedsAgent: &fTrue,
				StoppedAt:  "lesson_completed",
				Humanize:   "slow",
				Message:    "Lesson completed!",
				Steps:      []string{"step-4"},
				Data:       map[string]interface{}{"autoReadNotes": []interface{}{"note-c"}},
			}, nil
		}
	}

	initCmd := protocol.Command{Action: "batch", Commands: []protocol.BatchSubCommand{
		{Action: "lesson", Target: "next"},
		{Action: "autopilot", Target: "humanize:slow"},
	}}
	resp, err := runAutopilotLoop(context.Background(), initCmd, "humanize:slow", "slow", true, mockExec)
	if err != nil {
		t.Fatalf("runAutopilotLoop error: %v", err)
	}
	if len(calls) != 3 {
		t.Fatalf("expected 3 chunks, got %d", len(calls))
	}
	if calls[0].Action != "batch" || calls[1].Action != "autopilot" || calls[1].Target != "humanize:slow" {
		t.Fatalf("unexpected chunk dispatch commands: %+v", calls)
	}
	if resp.StoppedAt != "lesson_completed" || resp.Humanize != "slow" {
		t.Fatalf("unexpected final response: %+v", resp)
	}
	if strings.Join(resp.Steps, ",") != "step-1,step-2,step-3,step-4" {
		t.Fatalf("expected merged steps across chunks, got %v", resp.Steps)
	}
	notes := resp.Data.(map[string]interface{})["autoReadNotes"].([]interface{})
	if len(notes) != 3 {
		t.Fatalf("expected 3 deduplicated merged autoReadNotes, got %v", notes)
	}

	// 2. Stops immediately on Progress Test without looping
	ptCalls := 0
	ptResp, err := runAutopilotLoop(
		context.Background(),
		protocol.Command{Action: "autopilot", Target: "humanize:normal"},
		"humanize:normal",
		"normal",
		true,
		func(ctx context.Context, cmd protocol.Command) (*protocol.Response, error) {
			ptCalls++
			return &protocol.Response{
				Success:    true,
				NeedsAgent: &fTrue,
				StoppedAt:  "progress_test_choice",
				Steps:      []string{"stopped on progress test"},
			}, nil
		},
	)
	if err != nil || ptCalls != 1 || ptResp.StoppedAt != "progress_test_choice" {
		t.Fatalf("expected immediate stop on Progress Test, got calls=%d resp=%+v err=%v", ptCalls, ptResp, err)
	}

	// 3. Respects context cancellation (Ctrl+C) cleanly after chunk 1
	ctx, cancel := context.WithCancel(context.Background())
	cancelCalls := 0
	cResp, err := runAutopilotLoop(
		ctx,
		protocol.Command{Action: "autopilot", Target: "humanize:fast"},
		"humanize:fast",
		"fast",
		true,
		func(c context.Context, cmd protocol.Command) (*protocol.Response, error) {
			cancelCalls++
			cancel()
			return &protocol.Response{
				Success:    true,
				NeedsAgent: &fFalse,
				Steps:      []string{"chunk-1-step"},
			}, nil
		},
	)
	if err != nil || cancelCalls != 1 || len(cResp.Steps) != 1 || !strings.Contains(cResp.Message, "interrupted") {
		t.Fatalf("expected graceful Ctrl+C stop preserving chunk 1 steps, got calls=%d resp=%+v err=%v", cancelCalls, cResp, err)
	}
}
