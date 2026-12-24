package mcp

import (
	"bytes"
	"encoding/base64"
	"encoding/json"
	"os"
	"runtime"
	"strings"
	"testing"

	"efekta-cli/pkg/protocol"
	"efekta-cli/pkg/version"
)

func TestMCPServeStream(t *testing.T) {
	inputLines := []string{
		`{"jsonrpc":"2.0","id":1,"method":"initialize","params":{}}`,
		`{"jsonrpc":"2.0","method":"notifications/initialized"}`,
		`{"jsonrpc":"2.0","id":2,"method":"tools/list"}`,
		`{"jsonrpc":"2.0","id":3,"method":"tools/call","params":{"name":"efekta_click","arguments":{"target":"opt-1"}}}`,
		`{"jsonrpc":"2.0","id":4,"method":"tools/call","params":{"name":"efekta_solve","arguments":{"strategy":"speak"}}}`,
	}

	in := strings.NewReader(strings.Join(inputLines, "\n") + "\n")
	var out bytes.Buffer

	var executed []protocol.Command
	mockExec := func(cmd protocol.Command) (*protocol.Response, error) {
		executed = append(executed, cmd)
		return &protocol.Response{
			Success: true,
			Message: "Executed " + cmd.Action,
		}, nil
	}

	if err := ServeStream(in, &out, mockExec); err != nil {
		t.Fatalf("ServeStream returned error: %v", err)
	}

	lines := strings.Split(strings.TrimSpace(out.String()), "\n")
	// 4 requests had IDs (1 notification had no ID)
	if len(lines) != 4 {
		t.Fatalf("expected 4 JSON-RPC responses, got %d:\n%s", len(lines), out.String())
	}

	if len(executed) != 2 {
		t.Fatalf("expected 2 tool executions, got %d", len(executed))
	}
	if executed[0].Action != "click" || executed[0].Target != "opt-1" {
		t.Errorf("unexpected first command: %+v", executed[0])
	}
	if executed[1].Action != "skip_speaking" {
		t.Errorf("unexpected second command: %+v", executed[1])
	}

	var listResp map[string]interface{}
	if err := json.Unmarshal([]byte(lines[1]), &listResp); err != nil {
		t.Fatalf("failed to parse tools/list response: %v", err)
	}
	resMap := listResp["result"].(map[string]interface{})
	tools := resMap["tools"].([]interface{})
	if len(tools) != 18 {
		t.Errorf("expected 18 MCP tools, got %d", len(tools))
	}
}

func TestMCPEdgeCasesAndValidation(t *testing.T) {
	inputLines := []string{
		`{bad json`,
		`{"jsonrpc":"2.0","id":1,"method":"tools/call","params":{"name":"efekta_batch","arguments":{"commands":""}}}`,
		`{"jsonrpc":"2.0","id":2,"method":"tools/call","params":{"name":"efekta_solve","arguments":{"strategy":"bogus"}}}`,
		`{"jsonrpc":"2.0","id":3,"method":"tools/call","params":{"name":"efekta_scroll","arguments":{"direction":"UP 650"}}}`,
		`{"jsonrpc":"2.0","id":4,"method":"tools/call","params":{"name":"efekta_status","arguments":{}}}`,
		`{"jsonrpc":"2.0","id":5,"method":"tools/call","params":{"name":"efekta_screenshot","arguments":{}}}`,
	}

	var executed []protocol.Command
	mockExec := func(cmd protocol.Command) (*protocol.Response, error) {
		executed = append(executed, cmd)
		if cmd.Action == "status" {
			return nil, nil // test nil response guard
		}
		if cmd.Action == "screenshot" {
			return &protocol.Response{
				Success: true,
				Data: map[string]interface{}{
					"screenshotBase64": base64.StdEncoding.EncodeToString([]byte("PNGDATA")),
				},
			}, nil
		}
		return &protocol.Response{Success: true, Message: "ok"}, nil
	}

	var out bytes.Buffer
	if err := ServeStream(strings.NewReader(strings.Join(inputLines, "\n")+"\n"), &out, mockExec); err != nil {
		t.Fatalf("ServeStream failed: %v", err)
	}

	lines := strings.Split(strings.TrimSpace(out.String()), "\n")
	if len(lines) != 6 {
		t.Fatalf("expected 6 JSON-RPC responses (including parse error), got %d:\n%s", len(lines), out.String())
	}

	// Response 0: JSON-RPC -32700 parse error
	var parseResp map[string]interface{}
	_ = json.Unmarshal([]byte(lines[0]), &parseResp)
	errObj, _ := parseResp["error"].(map[string]interface{})
	if errObj == nil || int(errObj["code"].(float64)) != -32700 {
		t.Errorf("expected -32700 parse error, got: %s", lines[0])
	}

	// Response 1 (empty batch) & 2 (invalid solve): must be isError=true and NOT call mockExec
	for _, idx := range []int{1, 2, 4} {
		var r map[string]interface{}
		_ = json.Unmarshal([]byte(lines[idx]), &r)
		res := r["result"].(map[string]interface{})
		if res["isError"] != true {
			t.Errorf("expected isError=true for response %d, got: %s", idx, lines[idx])
		}
	}

	// Scroll command should have parsed UP 650 properly
	if len(executed) != 3 {
		t.Fatalf("expected 3 executed commands (scroll, status, screenshot), got %d: %+v", len(executed), executed)
	}
	if executed[0].Action != "scroll" || executed[0].Direction != "up" || executed[0].Amount != 650 {
		t.Errorf("unexpected scroll command: %+v", executed[0])
	}

	// Screenshot should create a unique temp file with restrictive permissions
	var shotResp map[string]interface{}
	_ = json.Unmarshal([]byte(lines[5]), &shotResp)
	shotRes := shotResp["result"].(map[string]interface{})
	if shotRes["isError"] != false {
		t.Fatalf("screenshot failed: %s", lines[5])
	}
	content := shotRes["content"].([]interface{})[0].(map[string]interface{})["text"].(string)
	var payload map[string]interface{}
	_ = json.Unmarshal([]byte(content), &payload)
	pathStr, _ := payload["path"].(string)
	if pathStr == "" {
		t.Fatalf("expected non-empty screenshot path: %s", content)
	}
	defer os.Remove(pathStr)
	info, err := os.Stat(pathStr)
	if err != nil {
		t.Fatalf("screenshot file missing: %v", err)
	}
	if runtime.GOOS != "windows" && info.Mode().Perm()&0077 != 0 {
		t.Errorf("expected private screenshot permissions (0600), got %o", info.Mode().Perm())
	}
}

func TestMCPScreenshotRejectsNonPNGOutputPath(t *testing.T) {
	called := false
	mockExec := func(cmd protocol.Command) (*protocol.Response, error) {
		called = true
		return &protocol.Response{Success: true}, nil
	}

	input := `{"jsonrpc":"2.0","id":1,"method":"tools/call","params":{"name":"efekta_screenshot","arguments":{"outputPath":"/tmp/evil.sh"}}}` + "\n"
	var out bytes.Buffer
	if err := ServeStream(strings.NewReader(input), &out, mockExec); err != nil {
		t.Fatalf("ServeStream error: %v", err)
	}
	if called {
		t.Fatal("expected invalid screenshot path to fail before calling daemon")
	}
	var resp map[string]interface{}
	if err := json.Unmarshal(out.Bytes(), &resp); err != nil {
		t.Fatalf("unmarshal response: %v", err)
	}
	res := resp["result"].(map[string]interface{})
	if res["isError"] != true {
		t.Fatalf("expected isError=true for non-.png screenshot path, got %s", out.String())
	}
}

func TestMCPAutopilotHumanizeArgument(t *testing.T) {
	var seen []protocol.Command
	mockExec := func(cmd protocol.Command) (*protocol.Response, error) {
		seen = append(seen, cmd)
		return &protocol.Response{Success: true, Humanize: "slow"}, nil
	}

	input := strings.Join([]string{
		`{"jsonrpc":"2.0","id":1,"method":"tools/call","params":{"name":"efekta_autopilot","arguments":{"maxSteps":30,"humanize":"slow"}}}`,
		`{"jsonrpc":"2.0","id":2,"method":"tools/call","params":{"name":"efekta_autopilot","arguments":{"humanize":true}}}`,
		`{"jsonrpc":"2.0","id":3,"method":"tools/call","params":{"name":"efekta_autopilot","arguments":{"humanize":"turbo"}}}`,
	}, "\n") + "\n"

	var out bytes.Buffer
	if err := ServeStream(strings.NewReader(input), &out, mockExec); err != nil {
		t.Fatalf("ServeStream error: %v", err)
	}
	if len(seen) != 2 {
		t.Fatalf("expected 2 valid calls forwarded to daemon, got %d (%+v)", len(seen), seen)
	}
	if seen[0].Action != "autopilot" || seen[0].Target != "30 humanize:slow" {
		t.Fatalf("unexpected call 0: %+v", seen[0])
	}
	if seen[1].Action != "autopilot" || seen[1].Target != "humanize:normal" {
		t.Fatalf("unexpected call 1: %+v", seen[1])
	}

	lines := strings.Split(strings.TrimSpace(out.String()), "\n")
	if len(lines) != 3 {
		t.Fatalf("expected 3 JSON-RPC responses, got %d", len(lines))
	}
	var resp3 map[string]interface{}
	if err := json.Unmarshal([]byte(lines[2]), &resp3); err != nil {
		t.Fatalf("unmarshal resp3: %v", err)
	}
	res3 := resp3["result"].(map[string]interface{})
	if res3["isError"] != true {
		t.Fatalf("expected isError=true for invalid humanize level 'turbo', got %s", lines[2])
	}
}

func TestMCPInitializeProtocolNegotiation(t *testing.T) {
	cases := []struct {
		reqVersion  string
		wantVersion string
	}{
		{"2025-11-25", "2025-11-25"},
		{"2025-06-18", "2025-06-18"},
		{"2025-03-26", "2025-03-26"},
		{"2024-11-05", "2024-11-05"},
		{"2099-01-01", "2025-11-25"},
		{"", "2025-11-25"},
	}
	for _, tc := range cases {
		params := `{}`
		if tc.reqVersion != "" {
			params = `{"protocolVersion":"` + tc.reqVersion + `"}`
		}
		line := `{"jsonrpc":"2.0","id":1,"method":"initialize","params":` + params + `}` + "\n"
		var out bytes.Buffer
		if err := ServeStream(strings.NewReader(line), &out, nil); err != nil {
			t.Fatalf("ServeStream failed for %q: %v", tc.reqVersion, err)
		}
		var resp map[string]interface{}
		if err := json.Unmarshal(out.Bytes(), &resp); err != nil {
			t.Fatalf("unmarshal init response: %v", err)
		}
		res := resp["result"].(map[string]interface{})
		if res["protocolVersion"] != tc.wantVersion {
			t.Errorf("requested %q: got protocolVersion %#v, want %q", tc.reqVersion, res["protocolVersion"], tc.wantVersion)
		}
		info := res["serverInfo"].(map[string]interface{})
		if info["version"] != version.Version {
			t.Errorf("serverInfo.version = %#v, want %q", info["version"], version.Version)
		}
	}
}

func TestMCPToolsListContract(t *testing.T) {
	var out bytes.Buffer
	if err := ServeStream(strings.NewReader(`{"jsonrpc":"2.0","id":1,"method":"tools/list"}`+"\n"), &out, nil); err != nil {
		t.Fatalf("ServeStream failed: %v", err)
	}
	var resp map[string]interface{}
	if err := json.Unmarshal(out.Bytes(), &resp); err != nil {
		t.Fatalf("unmarshal tools/list response: %v", err)
	}
	tools := resp["result"].(map[string]interface{})["tools"].([]interface{})
	if len(tools) != 18 {
		t.Fatalf("expected 18 tools, got %d", len(tools))
	}

	readOnlyExpected := map[string]bool{
		"efekta_status":     true,
		"efekta_eval":       true,
		"efekta_screenshot": true,
		"efekta_wait":       true,
	}
	compactDefaultExpected := map[string]bool{
		"efekta_status": true,
		"efekta_next":   true,
		"efekta_batch":  true,
	}

	for _, raw := range tools {
		tool := raw.(map[string]interface{})
		name, _ := tool["name"].(string)
		desc, _ := tool["description"].(string)
		if name == "" || desc == "" {
			t.Fatalf("tool missing name or description: %+v", tool)
		}
		if strings.Contains(desc, "80%") || strings.Contains(desc, "3.0.0") {
			t.Errorf("tool %s description contains forbidden string: %q", name, desc)
		}
		schema, ok := tool["inputSchema"].(map[string]interface{})
		if !ok || len(schema) == 0 {
			t.Fatalf("tool %s missing inputSchema", name)
		}
		ann, ok := tool["annotations"].(map[string]interface{})
		if !ok {
			t.Fatalf("tool %s missing annotations", name)
		}
		ro, ok := ann["readOnlyHint"].(bool)
		if !ok {
			t.Fatalf("tool %s missing boolean readOnlyHint", name)
		}
		if ro != readOnlyExpected[name] {
			t.Errorf("tool %s readOnlyHint=%v, want %v", name, ro, readOnlyExpected[name])
		}
		if _, ok := ann["destructiveHint"].(bool); !ok {
			t.Errorf("tool %s missing boolean destructiveHint", name)
		}
		if _, ok := ann["openWorldHint"].(bool); !ok {
			t.Errorf("tool %s missing boolean openWorldHint", name)
		}
		if compactDefaultExpected[name] {
			props := schema["properties"].(map[string]interface{})
			compactProp := props["compact"].(map[string]interface{})
			if compactProp["default"] != true {
				t.Errorf("tool %s compact.default=%#v, want true", name, compactProp["default"])
			}
			cdesc, _ := compactProp["description"].(string)
			if strings.Contains(cdesc, "80%") || strings.Contains(cdesc, "3.0.0") {
				t.Errorf("tool %s compact description contains forbidden string: %q", name, cdesc)
			}
		}
	}
	if strings.Contains(out.String(), "80%") || strings.Contains(out.String(), "3.0.0") {
		t.Errorf("tools/list output contains forbidden substring '80%%' or '3.0.0'")
	}
}

func TestMCPForwardsStoppedAtAndNeedsAgent(t *testing.T) {
	needsFalse := false
	needsTrue := true
	callIdx := 0
	mockExec := func(cmd protocol.Command) (*protocol.Response, error) {
		callIdx++
		if callIdx == 1 {
			return &protocol.Response{
				Success:    true,
				StoppedAt:  "progress_test_choice",
				NeedsAgent: &needsTrue,
				Steps:      []string{"step-1"},
			}, nil
		}
		return &protocol.Response{
			Success:    true,
			StoppedAt:  "chunk_budget",
			NeedsAgent: &needsFalse,
			Steps:      []string{"step-2"},
		}, nil
	}
	input := strings.Join([]string{
		`{"jsonrpc":"2.0","id":1,"method":"tools/call","params":{"name":"efekta_autopilot","arguments":{}}}`,
		`{"jsonrpc":"2.0","id":2,"method":"tools/call","params":{"name":"efekta_batch","arguments":{"commands":"auto"}}}`,
	}, "\n") + "\n"
	var out bytes.Buffer
	if err := ServeStream(strings.NewReader(input), &out, mockExec); err != nil {
		t.Fatalf("ServeStream failed: %v", err)
	}
	lines := strings.Split(strings.TrimSpace(out.String()), "\n")
	if len(lines) != 2 {
		t.Fatalf("expected 2 lines, got %d", len(lines))
	}

	for i, want := range []struct {
		stoppedAt  string
		needsAgent bool
	}{
		{"progress_test_choice", true},
		{"chunk_budget", false},
	} {
		var rpc map[string]interface{}
		if err := json.Unmarshal([]byte(lines[i]), &rpc); err != nil {
			t.Fatalf("unmarshal line %d: %v", i, err)
		}
		res := rpc["result"].(map[string]interface{})
		if res["isError"] != false {
			t.Fatalf("line %d unexpected isError: %s", i, lines[i])
		}
		text := res["content"].([]interface{})[0].(map[string]interface{})["text"].(string)
		var payload map[string]interface{}
		if err := json.Unmarshal([]byte(text), &payload); err != nil {
			t.Fatalf("unmarshal tool text %d: %v", i, err)
		}
		if payload["stoppedAt"] != want.stoppedAt {
			t.Errorf("line %d stoppedAt=%#v, want %q", i, payload["stoppedAt"], want.stoppedAt)
		}
		if payload["needsAgent"] != want.needsAgent {
			t.Errorf("line %d needsAgent=%#v, want %v", i, payload["needsAgent"], want.needsAgent)
		}
	}
}
