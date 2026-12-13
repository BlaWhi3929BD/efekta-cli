package main

import (
	"bytes"
	"context"
	"encoding/base64"
	"encoding/json"
	"fmt"
	"io"
	"net"
	"net/http"
	"os"
	"os/exec"
	"os/signal"
	"path/filepath"
	"strconv"
	"strings"
	"syscall"
	"time"

	"efekta-cli/pkg/daemon"
	"efekta-cli/pkg/mcp"
	"efekta-cli/pkg/protocol"
)

const (
	ApiURL    = "http://127.0.0.1:8765/api/exec"
	HealthURL = "http://127.0.0.1:8765/api/health"
)

var (
	localHTTPTransport = &http.Transport{}
	healthHTTPClient   = &http.Client{
		Timeout:   2 * time.Second,
		Transport: localHTTPTransport,
	}
	localHTTPClient = &http.Client{
		Transport: localHTTPTransport,
	}
)

func checkDaemonHealth(healthURL string) (map[string]interface{}, bool) {
	resp, err := healthHTTPClient.Get(healthURL)
	if err != nil {
		return nil, false
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		return nil, false
	}
	var data map[string]interface{}
	if err := json.NewDecoder(io.LimitReader(resp.Body, 64*1024)).Decode(&data); err != nil {
		return nil, false
	}
	if status, _ := data["status"].(string); status != "running" {
		return nil, false
	}
	if _, hasConn := data["browserConnected"]; !hasConn {
		return nil, false
	}
	return data, true
}

func isDaemonRunning() bool {
	_, ok := checkDaemonHealth(HealthURL)
	return ok
}

func isLocalPortInUse(port string) bool {
	conn, err := net.DialTimeout("tcp", net.JoinHostPort("127.0.0.1", port), 200*time.Millisecond)
	if err != nil {
		return false
	}
	_ = conn.Close()
	return true
}

func readPIDFileInt(pidPath string) (int, bool) {
	data, err := os.ReadFile(pidPath)
	if err != nil {
		return 0, false
	}
	pid, err := strconv.Atoi(strings.TrimSpace(string(data)))
	if err != nil || pid <= 0 {
		return 0, false
	}
	return pid, true
}

func isEfektaDaemonCmdline(cmdline []byte) bool {
	rawArgs := bytes.Split(cmdline, []byte{0})
	args := make([]string, 0, len(rawArgs))
	for _, a := range rawArgs {
		if len(a) > 0 {
			args = append(args, string(a))
		}
	}
	if len(args) < 3 {
		return false
	}
	base := strings.ToLower(filepath.Base(args[0]))
	if base != "efekta" && !strings.HasPrefix(base, "efekta.") && !strings.HasPrefix(base, "efekta-") {
		return false
	}
	hasDaemon := false
	hasRun := false
	for _, arg := range args[1:] {
		switch strings.ToLower(arg) {
		case "daemon":
			hasDaemon = true
		case "run":
			hasRun = true
		}
	}
	return hasDaemon && hasRun
}

// joinCLIArgs joins trailing positional CLI arguments and trims a single matching
// pair of outer quotes passed verbatim by shells such as Windows cmd.exe.
func joinCLIArgs(args []string) string {
	joined := strings.TrimSpace(strings.Join(args, " "))
	return protocol.UnwrapMatchingQuotes(joined)
}

func parseScrollArgs(args []string) (string, int) {
	direction := "down"
	amount := 400
	if len(args) == 0 {
		return direction, amount
	}
	first := strings.ToLower(strings.TrimSpace(args[0]))
	if first == "up" || first == "down" {
		direction = first
		if len(args) >= 2 {
			if num, err := strconv.Atoi(strings.TrimSpace(args[1])); err == nil {
				amount = num
			}
		}
	} else if num, err := strconv.Atoi(first); err == nil {
		amount = num
	}
	return direction, amount
}

func readDaemonLogTailFrom(logPath string, offset int64) string {
	data, err := os.ReadFile(logPath)
	if err != nil {
		return ""
	}
	if offset > 0 {
		if int64(len(data)) < offset {
			offset = 0
		}
		data = data[offset:]
	}
	trimmed := strings.TrimSpace(string(data))
	if trimmed == "" {
		return ""
	}
	lines := strings.Split(trimmed, "\n")
	return strings.TrimSpace(lines[len(lines)-1])
}

func resolveExecutablePath(exePath string, statFn func(string) (os.FileInfo, error), lookPathFn func(string) (string, error)) string {
	const deletedSuffix = " (deleted)"
	if strings.HasSuffix(exePath, deletedSuffix) {
		cleaned := strings.TrimSuffix(exePath, deletedSuffix)
		if info, err := statFn(cleaned); err == nil && !info.IsDir() {
			return cleaned
		}
		if lp, err := lookPathFn("efekta"); err == nil && lp != "" {
			return lp
		}
	}
	if exePath != "" {
		return exePath
	}
	if lp, err := lookPathFn("efekta"); err == nil && lp != "" {
		return lp
	}
	return "efekta"
}

func waitForBrowserConnected(healthURL string, timeout time.Duration, pollInterval time.Duration) bool {
	deadline := time.Now().Add(timeout)
	for {
		if data, ok := checkDaemonHealth(healthURL); ok && data["browserConnected"] == true {
			return true
		}
		if time.Now().After(deadline) {
			return false
		}
		time.Sleep(pollInterval)
	}
}

func ensureDaemon() error {
	if isDaemonRunning() {
		return nil
	}

	rawExe, _ := os.Executable()
	exePath := resolveExecutablePath(rawExe, os.Stat, exec.LookPath)

	logPath := daemon.GetLogFilePath()
	if info, err := os.Stat(logPath); err == nil && info.Size() > 1<<20 {
		_ = os.Rename(logPath, logPath+".old")
	}
	var startOffset int64
	logFile, logErr := os.OpenFile(logPath, os.O_CREATE|os.O_WRONLY|os.O_APPEND, 0600)
	if logErr == nil {
		if info, err := logFile.Stat(); err == nil {
			startOffset = info.Size()
		}
	}

	cmd := exec.Command(exePath, "daemon", "run")
	cmd.Stdin = nil
	cmd.Stdout = nil
	if logErr == nil {
		cmd.Stderr = logFile
	} else {
		cmd.Stderr = nil
	}
	configureBackgroundProcess(cmd)
	startErr := cmd.Start()
	if logFile != nil {
		_ = logFile.Close()
	}
	if startErr != nil {
		return fmt.Errorf("failed to auto-start daemon: %w", startErr)
	}

	waitCh := make(chan error, 1)
	go func() {
		waitCh <- cmd.Wait()
	}()

	for i := 0; i < 40; i++ {
		select {
		case waitErr := <-waitCh:
			if isDaemonRunning() {
				waitForBrowserConnected(HealthURL, 6000*time.Millisecond, 150*time.Millisecond)
				return nil
			}
			if tail := readDaemonLogTailFrom(logPath, startOffset); tail != "" {
				if strings.Contains(tail, "address already in use") {
					if pid, ok := readPIDFileInt(daemon.GetPIDFilePath()); ok {
						return fmt.Errorf("daemon exited during startup (%v): %s (port %s is already in use; PID file records PID %d — it may be hung or unresponsive; run 'efekta daemon stop' or terminate it and retry) (log: %s)", waitErr, tail, daemon.WsPort, pid, logPath)
					}
					return fmt.Errorf("daemon exited during startup (%v): %s (another daemon or process is using port %s without a PID file; run 'efekta daemon stop' or terminate it and retry) (log: %s)", waitErr, tail, daemon.WsPort, logPath)
				}
				return fmt.Errorf("daemon exited during startup (%v): %s (log: %s)", waitErr, tail, logPath)
			}
			return fmt.Errorf("daemon exited during startup (%v) (log: %s)", waitErr, logPath)
		case <-time.After(100 * time.Millisecond):
			if isDaemonRunning() {
				waitForBrowserConnected(HealthURL, 6000*time.Millisecond, 150*time.Millisecond)
				return nil
			}
		}
	}
	if tail := readDaemonLogTailFrom(logPath, startOffset); tail != "" {
		return fmt.Errorf("daemon started (pid: %d) but health check timed out: %s (log: %s)", cmd.Process.Pid, tail, logPath)
	}
	return fmt.Errorf("daemon started (pid: %d) but health check timed out (log: %s)", cmd.Process.Pid, logPath)
}

func sendCommandHTTP(apiURL string, cmd protocol.Command) (*protocol.Response, error) {
	return sendCommandHTTPContext(context.Background(), apiURL, cmd)
}

func sendCommandHTTPContext(parentCtx context.Context, apiURL string, cmd protocol.Command) (*protocol.Response, error) {
	bodyBytes, err := json.Marshal(cmd)
	if err != nil {
		return nil, err
	}

	ctx, cancel := context.WithTimeout(parentCtx, daemon.CommandTimeout(cmd)+15*time.Second)
	defer cancel()

	req, err := http.NewRequestWithContext(ctx, http.MethodPost, apiURL, bytes.NewReader(bodyBytes))
	if err != nil {
		return nil, err
	}
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set(daemon.ClientHeader, daemon.ClientValue)

	httpResp, err := localHTTPClient.Do(req)
	if err != nil {
		return nil, fmt.Errorf("failed to query daemon: %w", err)
	}
	defer httpResp.Body.Close()

	if httpResp.StatusCode != http.StatusOK {
		errBody, _ := io.ReadAll(io.LimitReader(httpResp.Body, 4096))
		msg := strings.TrimSpace(string(errBody))
		if msg == "" {
			msg = httpResp.Status
		}
		return nil, fmt.Errorf("daemon returned HTTP %d: %s", httpResp.StatusCode, msg)
	}

	var resp protocol.Response
	if err := json.NewDecoder(httpResp.Body).Decode(&resp); err != nil {
		return nil, fmt.Errorf("failed to parse daemon response: %w", err)
	}

	return &resp, nil
}

func execCommand(cmd protocol.Command) (*protocol.Response, error) {
	return execCommandContext(context.Background(), cmd)
}

func execCommandContext(ctx context.Context, cmd protocol.Command) (*protocol.Response, error) {
	if err := ensureDaemon(); err != nil {
		return nil, err
	}
	return sendCommandHTTPContext(ctx, ApiURL, cmd)
}

func mergeAutoReadNotes(dst *protocol.Response, incoming *protocol.Response) {
	if dst == nil || incoming == nil || incoming.Data == nil {
		return
	}
	inMap, ok := incoming.Data.(map[string]interface{})
	if !ok {
		return
	}
	inNotes, ok := inMap["autoReadNotes"].([]interface{})
	if !ok || len(inNotes) == 0 {
		return
	}
	dstMap, ok := dst.Data.(map[string]interface{})
	if !ok {
		return
	}
	existing, _ := dstMap["autoReadNotes"].([]interface{})
	seen := make(map[string]bool, len(existing))
	merged := make([]interface{}, 0, len(existing)+len(inNotes))
	for _, n := range existing {
		if s, ok := n.(string); ok && s != "" && !seen[s] {
			seen[s] = true
			merged = append(merged, s)
		}
	}
	for _, n := range inNotes {
		if s, ok := n.(string); ok && s != "" && !seen[s] {
			seen[s] = true
			merged = append(merged, s)
		}
	}
	if len(merged) > 0 {
		dstMap["autoReadNotes"] = merged
	}
}

// runAutopilotLoop executes an autopilot (or humanized batch ending in autopilot) command.
// When humanizeLevel != "", it automatically chains ~3-minute chunks until the lesson completes,
// hits a stop condition (Progress Test, CAPTCHA, needsAgent=true), fails, or is canceled via Ctrl+C.
func runAutopilotLoop(
	ctx context.Context,
	initialCmd protocol.Command,
	continueTarget string,
	humanizeLevel string,
	jsonOut bool,
	execFn func(context.Context, protocol.Command) (*protocol.Response, error),
) (*protocol.Response, error) {
	if humanizeLevel == "" {
		return execFn(ctx, initialCmd)
	}

	const maxChunks = 25
	var allSteps []string
	var lastResp *protocol.Response

	for chunk := 1; chunk <= maxChunks; chunk++ {
		if ctx.Err() != nil {
			if lastResp != nil {
				lastResp.Steps = allSteps
				lastResp.Humanize = humanizeLevel
				lastResp.Message = fmt.Sprintf("Humanized autopilot (%s) interrupted after %d step(s)", humanizeLevel, len(allSteps))
				return lastResp, nil
			}
			return nil, ctx.Err()
		}

		cmd := initialCmd
		if chunk > 1 {
			cmd = protocol.Command{Action: "autopilot", Target: continueTarget}
		}

		resp, err := execFn(ctx, cmd)
		if err != nil {
			if ctx.Err() != nil && lastResp != nil {
				lastResp.Steps = allSteps
				lastResp.Humanize = humanizeLevel
				lastResp.Message = fmt.Sprintf("Humanized autopilot (%s) interrupted after %d step(s)", humanizeLevel, len(allSteps))
				return lastResp, nil
			}
			return nil, err
		}

		if len(resp.Steps) > 0 {
			allSteps = append(allSteps, resp.Steps...)
		}
		if lastResp != nil {
			// Preserve prior autoReadNotes alongside latest chunk's Data
			prior := lastResp
			lastResp = resp
			mergeAutoReadNotes(lastResp, prior)
		} else {
			lastResp = resp
		}
		lastResp.Steps = allSteps
		lastResp.Humanize = humanizeLevel

		if !jsonOut && len(resp.Steps) > 0 {
			fmt.Printf("[humanize:%s chunk %d] +%d step(s) (total %d): %s\n",
				humanizeLevel, chunk, len(resp.Steps), len(allSteps), resp.Steps[len(resp.Steps)-1])
		}

		if !resp.Success {
			return lastResp, nil
		}
		if resp.StoppedAt != "" {
			return lastResp, nil
		}
		if resp.NeedsAgent != nil && *resp.NeedsAgent {
			return lastResp, nil
		}
		// Only continue looping if extension explicitly indicated chunk budget reached (needsAgent == false)
		if resp.NeedsAgent == nil {
			return lastResp, nil
		}
		// Guard against infinite spin if a chunk executed zero steps without setting stoppedAt/needsAgent
		if chunk > 1 && len(resp.Steps) == 0 {
			return lastResp, nil
		}
	}

	if lastResp != nil {
		lastResp.Steps = allSteps
		lastResp.Humanize = humanizeLevel
		lastResp.Message = fmt.Sprintf("Humanized autopilot (%s) reached max chunk limit (%d chunks, %d steps)", humanizeLevel, maxChunks, len(allSteps))
	}
	return lastResp, nil
}

// ParseBatchString parses a semicolon-separated chain of commands into BatchSubCommands.
func ParseBatchString(batchStr string) []protocol.BatchSubCommand {
	return protocol.ParseBatchString(batchStr)
}

func printHelp() {
	fmt.Println(`efekta v3.0 (Turbo + Voice Engine) - Ultra-fast CLI & MCP Server for learn.better.efekta.com

USAGE:
  efekta <command> [arguments] [flags]

TURBO MACRO COMMANDS (1-Command-Per-Screen):
  next / ff                    Auto-advance & fast-forward through passive/reading/video/summary/eval screens
  auto / autopilot [N] [speak] [--humanize[=fast|normal|slow]]
                               Autonomous progression (solves all regular exercises, >50% step skip, dialogues, essays).
                               With --humanize, adds realistic pacing/typing/media playback and auto-continues chunks until lesson end.
  skip                         Skip all remaining phrases in a pronunciation drill in 1 shot & advance
  pick <id1,id2,...>           Click 1 or more options/tokens with auto-unlock wait (e.g. pick opt-1,opt-3)
  pair "<slot:item, ...>"      Match all left:right pairs in 1 roundtrip (e.g. pair "slot-1:item-3, slot-2:item-1")
  sort "<slot:item1,item2>"    Sort items into categories (immune to DOM removal across batch steps)
  gaps "<word1, word2, ...>"   Fill selection-gap drawers or text blanks in order (auto-opens drawers)
  speak [all|"<phrase>"]       Speak target English phrase(s) via native reference audio loopback or TTS!
  dialogue [picks]             Conduct multi-turn AI avatar dialogues (handles speech & tap turns)
  essay ["<text>"]             Auto-write or type 80-120+ word formal essay/email, submit & pass evaluation
  sequence ["<words>"]         Auto-order tokens in tap-sequencing task, wait for pop-back & advance
  lesson [next|list|<id>]      Select and start lesson autonomously (e.g. lesson next, lesson list, lesson U1L2, TEST)
  batch "<cmd1>; <cmd2>; next" Execute chains in 1 roundtrip (supports cross-frame "lesson U2L1; auto", eval, wait 2s)

CORE COMMANDS:
  state / status               Inspect page: exerciseType, agentHint, prompt, contextText & element IDs
  click <target>               Click element by virtual ID (opt-1, next-1), comma list, CSS selector, or text
  drag <source> <target>       Drag element (item-1) to target slot/column (slot-1)
  type <target> "<text>"       Type text into input/blank (instant bulk-fill for long essays)
  press <key>                  Press keyboard key (Enter, Backspace, Escape, Tab, Space)
  scroll <up|down|pixels>      Scroll page and inner lesson containers smoothly
  wait <ms|Ns|Nms|cond>        Wait for duration (e.g. 400, 2s, 1500ms) or condition (video-end | next | unlocked)
  eval "<css_selector>"        Inspect matching DOM elements by CSS selector
  screen [-o file.png]         Capture lossless PNG screenshot of the Efekta tab
  solve <strategy>             Smart solver (regular lessons): auto | choice | gaps | sort | pair | order | sentence | speak
  voice [status|disarm|events] Inspect Voice Engine v3 status or disarm microphone override
  reload [all|ext|tab]         Reload browser extension and/or Efekta tab

AI & SYSTEM COMMANDS:
  guide                        Print the Genius 1-Look AI Agent Decision Matrix & Playbook
  mcp                          Start Model Context Protocol (MCP) JSON-RPC 2.0 server over stdio
  daemon [run|stop|status]     Manage background WebSocket daemon (auto-starts on any command)

FLAGS:
  --json                       Output machine-readable JSON (recommended for AI agents)
  -c, --compact                Strip raw elements list from JSON (keeps agentHint & context, saves 80% tokens)
  -o, --output <path>          File output path (for screen)
  --humanize[=fast|normal|slow] Human-like pacing for 'auto' (default: normal; auto-continues chunks until lesson end)
  --                           Stop flag parsing (treat following arguments literally)

TURBO EXAMPLES:
  efekta next --json -c
  efekta batch "pick opt-1,opt-3; next" --json -c
  efekta batch "pair slot-1:item-3, slot-2:item-1, slot-3:item-2; next" --json -c
  efekta batch "sort slot-1:item-1,item-3; sort slot-2:item-2,item-4; next" --json -c
  efekta batch "gaps wait, better, time, lifestyle, yourself; next" --json -c
  efekta batch "speak all; next" --json -c`)
}

func printAgentGuide() {
	fmt.Println(`# EFEKTA TURBO v3.0 AGENT GUIDE (1-COMMAND-PER-SCREEN PLAYBOOK)

## 0. THE 5 GOLDEN RULES (MEMORIZE THESE!)
1. **LET THE PROGRAM DO THE WORK FIRST ('efekta auto'):**
   'efekta auto --json -c' autonomously unlocks video/reading cards, runs the >50% Step Activity Planner (skipping straight to Step summary once >50% pass, or speaking drills when needed), solves all regular-lesson exercises (multiple_choice, selection_gaps, categorize_columns incl. distractors, matching_pairs, order_dialogue, order_sentence, word-family tables), conducts avatar dialogues, and submits essays.
   It stops only on Progress Tests ('progress_test_choice'), CAPTCHA ('human_verification_required'), or free-text edge cases.
2. **ALWAYS end every manual exercise batch with '; next' (or '; auto'):**
   Appending '; next' clicks Next AND fast-forwards through reading cards, "Correct answers" reviews, self-evaluations, "Step passed!" summaries, and Lesson Overviews.
3. **ALWAYS read 'agentHint' first (use '--json -c' for 80% smaller output):**
   'agentHint' gives you 'exerciseType', 'slots', 'items', 'options' (pre-populated even on selection_gaps!), 'activities', and a ready-to-fill 'actionTemplate'.
4. **SKIP MULTI-PHRASE PRONUNCIATION DRILLS IN 1 COMMAND ('efekta skip'):**
   Whenever an optional pronunciation drill appears in Stages 1–5, run 'efekta skip --json -c' to skip all phrases in 1 shot and advance.
5. **PROGRESS TEST MANDATE ("Take the final test") & ANTI-BOT GUARD:**
   - TRIAL-AND-ERROR / BRUTE-FORCE ('solve *' and 'auto') ARE STRICTLY FORBIDDEN ON FORMAL TESTS!
   - On the Progress Test, every question is an unrepeatable formal assessment; incorrect choices directly degrade the certificate score below the mandatory 70% threshold.
   - The engine automatically detects Progress Tests and safely blocks all trial-and-error solvers. Always analyze questions grammatically and submit with 'efekta batch "pick opt-X; next" --json -c'.
   - Never bypass 'human_verification_required' (Cloudflare Turnstile / reCAPTCHA): report to the user and pause.

---

## 1. INSTANT DECISION MATRIX (SEE TYPE -> RUN 1 COMMAND)

| 'exerciseType' in State | Instant 1-Roundtrip Command | MCP Tool Equivalent |
| :--- | :--- | :--- |
| 'course_overview' / dashboard | 'efekta batch "lesson next; auto" --json -c' | efekta_lesson(target="next") |
| 'passive_screen' / 'video_stage' / 'lesson_overview' | 'efekta auto --json -c' (or 'efekta next --json -c') | efekta_autopilot() |
| 'multiple_choice' (regular lesson) | 'efekta batch "solve choice; next" --json -c' | efekta_solve(strategy="choice") |
| 'progress_test_choice' (Final Test) | 'efekta batch "pick opt-X; next" --json -c' (Analyze first!) | efekta_batch(commands="pick opt-X; next") |
| 'speaking_practice' (Stages 1–5 drill) | 'efekta skip --json -c' (or 'efekta batch "speak all; next" --json -c') | efekta_solve(strategy="speak") |
| 'speaking_avatar' (AI video roleplay) | 'efekta batch "dialogue; next" --json -c' | efekta_dialogue() |
| 'selection_gaps' / 'fill_in_the_blanks' (table) | 'efekta batch "solve gaps; next" --json -c' (or 'gaps w1, w2; next') | efekta_solve(strategy="gaps") |
| 'writing_essay' (80–120+ words) | 'efekta batch "essay; next" --json -c' | efekta_essay(text="auto") |
| 'matching_pairs' | 'efekta batch "solve pair; next" --json -c' (or 'pair slot-1:item-X; next') | efekta_solve(strategy="pair") |
| 'categorize_columns' (sorting) | 'efekta batch "solve sort; next" --json -c' (or 'sort slot-1:item-1; next') | efekta_solve(strategy="sort") |
| 'order_sentence' (tap sequence) | 'efekta batch "solve sentence; next" --json -c' (or 'sequence "<text>"; next') | efekta_solve(strategy="sentence") |
| 'order_sentence' (token picker) | 'efekta batch "pick item-3,item-1,item-4,item-2; next" --json -c' | efekta_batch(commands="pick ...; next") |
| 'order_dialogue' (cdk-drag reordering) | 'efekta batch "solve order; next" --json -c' (or 'drag item-2 item-1; next') | efekta_solve(strategy="order") |

---

## 2. AUTONOMOUS LESSON NAVIGATION
  efekta lesson next --json -c       # Automatically find & start next incomplete lesson
  efekta lesson list --json -c       # View structured units, lessons & progress summary
  efekta lesson U3L1 --json -c       # Jump directly to Unit 3 Lesson 1
  efekta lesson TEST --json -c       # Jump directly to Final Progress Test
  efekta lesson resume --json -c     # Continue current in-progress lesson
  efekta lesson close --json -c      # Exit active lesson back to course overview`)
}

func isKnownFlag(arg string) bool {
	return arg == "--json" ||
		arg == "--compact" ||
		arg == "-c" ||
		arg == "-o" ||
		arg == "--output" ||
		arg == "--humanize" ||
		strings.HasPrefix(arg, "--humanize=")
}

func parseGlobalFlags(args []string) (jsonOutput bool, compactOutput bool) {
	for _, arg := range args {
		if arg == "--" {
			break
		}
		if arg == "--json" {
			jsonOutput = true
		}
		if arg == "--compact" || arg == "-c" {
			compactOutput = true
		}
	}
	return jsonOutput, compactOutput
}

func parseOutputFlag(args []string) (string, error) {
	outputPath := "screenshot.png"
	for i := 0; i < len(args); i++ {
		if args[i] == "--" {
			break
		}
		if args[i] == "-o" || args[i] == "--output" {
			if i+1 >= len(args) || isKnownFlag(args[i+1]) || strings.TrimSpace(args[i+1]) == "" {
				return "", fmt.Errorf("flag %s requires an output file path", args[i])
			}
			outputPath = args[i+1]
			break
		}
	}
	return outputPath, nil
}

func stripFlags(args []string) []string {
	var clean []string
	afterDoubleDash := false
	for i := 0; i < len(args); i++ {
		if !afterDoubleDash && args[i] == "--" {
			afterDoubleDash = true
			continue
		}
		if !afterDoubleDash {
			if args[i] == "--json" || args[i] == "--compact" || args[i] == "-c" {
				continue
			}
			if args[i] == "-o" || args[i] == "--output" {
				if i+1 < len(args) && !isKnownFlag(args[i+1]) {
					i++
				}
				continue
			}
		}
		clean = append(clean, args[i])
	}
	return clean
}

func applyCompactFilter(resp *protocol.Response, compact bool) {
	if !compact || resp == nil {
		return
	}
	protocol.CompactResponse(resp)
}

func main() {
	if len(os.Args) < 2 {
		printHelp()
		os.Exit(0)
	}

	jsonOutput, compactOutput := parseGlobalFlags(os.Args[1:])

	posArgs := stripFlags(os.Args[1:])
	if len(posArgs) == 0 {
		printHelp()
		return
	}

	cmdName := strings.ToLower(posArgs[0])

	switch cmdName {
	case "help", "-h", "--help":
		printHelp()
		return

	case "guide", "playbook", "ai-help":
		printAgentGuide()
		return

	case "mcp":
		if err := mcp.ServeStdio(execCommand); err != nil {
			fmt.Fprintf(os.Stderr, "MCP server error: %v\n", err)
			os.Exit(1)
		}
		return

	case "daemon":
		subCmd := "status"
		if len(posArgs) >= 2 {
			subCmd = posArgs[1]
		}
		handleDaemonCmd(subCmd, jsonOutput)
		return

	case "status", "state":
		resp, err := execCommand(protocol.Command{Action: "status"})
		if err != nil {
			outputError(err, jsonOutput)
			os.Exit(1)
		}
		applyCompactFilter(resp, compactOutput)
		if jsonOutput {
			printJSON(resp)
			if !resp.Success {
				os.Exit(1)
			}
			return
		}
		printStateHuman(resp)
		if !resp.Success {
			os.Exit(1)
		}

	case "next", "ff":
		hops := 9
		if len(posArgs) >= 2 {
			if n, err := strconv.Atoi(posArgs[1]); err == nil && n > 0 {
				hops = n
			}
		}
		resp, err := execCommand(protocol.Command{Action: "next", Amount: hops})
		applyCompactFilter(resp, compactOutput)
		handleSimpleResponse(resp, err, jsonOutput)

	case "pick":
		if len(posArgs) < 2 {
			fmt.Fprintln(os.Stderr, "Usage: efekta pick <opt-1,opt-2,...>")
			os.Exit(1)
		}
		target := joinCLIArgs(posArgs[1:])
		resp, err := execCommand(protocol.Command{Action: "pick", Target: target})
		applyCompactFilter(resp, compactOutput)
		handleSimpleResponse(resp, err, jsonOutput)

	case "pair", "match":
		if len(posArgs) < 2 {
			fmt.Fprintln(os.Stderr, "Usage: efekta pair \"slot-1:item-3, slot-2:item-1\"")
			os.Exit(1)
		}
		target := joinCLIArgs(posArgs[1:])
		resp, err := execCommand(protocol.Command{Action: "pair", Target: target})
		applyCompactFilter(resp, compactOutput)
		handleSimpleResponse(resp, err, jsonOutput)

	case "sort":
		if len(posArgs) < 2 {
			fmt.Fprintln(os.Stderr, "Usage: efekta sort \"slot-1:item-1,item-2 | slot-2:item-3,item-4\"")
			os.Exit(1)
		}
		target := joinCLIArgs(posArgs[1:])
		resp, err := execCommand(protocol.Command{Action: "sort", Target: target})
		applyCompactFilter(resp, compactOutput)
		handleSimpleResponse(resp, err, jsonOutput)

	case "gaps", "fill":
		if len(posArgs) < 2 {
			fmt.Fprintln(os.Stderr, "Usage: efekta gaps \"word1, word2, word3\"")
			os.Exit(1)
		}
		target := joinCLIArgs(posArgs[1:])
		resp, err := execCommand(protocol.Command{Action: "gaps", Target: target})
		applyCompactFilter(resp, compactOutput)
		handleSimpleResponse(resp, err, jsonOutput)

	case "speak", "say":
		target := "all"
		if len(posArgs) >= 2 {
			target = joinCLIArgs(posArgs[1:])
		}
		resp, err := execCommand(protocol.Command{Action: "speak", Target: target})
		applyCompactFilter(resp, compactOutput)
		handleSimpleResponse(resp, err, jsonOutput)

	case "dialogue", "avatar":
		target := ""
		if len(posArgs) >= 2 {
			target = joinCLIArgs(posArgs[1:])
		}
		resp, err := execCommand(protocol.Command{Action: "dialogue", Target: target})
		applyCompactFilter(resp, compactOutput)
		handleSimpleResponse(resp, err, jsonOutput)

	case "skip":
		resp, err := execCommand(protocol.Command{Action: "skip"})
		applyCompactFilter(resp, compactOutput)
		handleSimpleResponse(resp, err, jsonOutput)

	case "auto", "autopilot":
		target, humanizeLevel, normErr := protocol.NormalizeAutopilotHumanize(posArgs[1:])
		if normErr != nil {
			outputError(normErr, jsonOutput)
			os.Exit(1)
		}
		ctx, stop := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
		defer stop()
		resp, err := runAutopilotLoop(
			ctx,
			protocol.Command{Action: "autopilot", Target: target},
			target,
			humanizeLevel,
			jsonOutput,
			execCommandContext,
		)
		applyCompactFilter(resp, compactOutput)
		handleSimpleResponse(resp, err, jsonOutput)

	case "essay", "write":
		target := "auto"
		if len(posArgs) >= 2 {
			target = joinCLIArgs(posArgs[1:])
		}
		resp, err := execCommand(protocol.Command{Action: "essay", Target: target})
		applyCompactFilter(resp, compactOutput)
		handleSimpleResponse(resp, err, jsonOutput)

	case "sequence":
		target := "auto"
		if len(posArgs) >= 2 {
			target = joinCLIArgs(posArgs[1:])
		}
		resp, err := execCommand(protocol.Command{Action: "sequence", Target: target})
		applyCompactFilter(resp, compactOutput)
		handleSimpleResponse(resp, err, jsonOutput)

	case "lesson", "unit":
		target := "next"
		if len(posArgs) >= 2 {
			target = joinCLIArgs(posArgs[1:])
		}
		resp, err := execCommand(protocol.Command{Action: "lesson", Target: target})
		applyCompactFilter(resp, compactOutput)
		handleSimpleResponse(resp, err, jsonOutput)

	case "voice":
		target := "status"
		if len(posArgs) >= 2 {
			target = posArgs[1]
		}
		resp, err := execCommand(protocol.Command{Action: "voice", Target: target})
		handleSimpleResponse(resp, err, jsonOutput)

	case "reload":
		mode := "all"
		if len(posArgs) >= 2 {
			mode = strings.ToLower(posArgs[1])
		}
		switch mode {
		case "tab":
			resp, err := execCommand(protocol.Command{Action: "reload_tab"})
			handleSimpleResponse(resp, err, jsonOutput)
		case "ext", "extension":
			resp, err := execCommand(protocol.Command{Action: "reload_extension"})
			handleSimpleResponse(resp, err, jsonOutput)
		default:
			_, _ = execCommand(protocol.Command{Action: "reload_extension"})
			time.Sleep(400 * time.Millisecond)
			for i := 0; i < 20; i++ {
				if data, ok := checkDaemonHealth(HealthURL); ok && data["browserConnected"] == true {
					break
				}
				time.Sleep(200 * time.Millisecond)
			}
			resp, err := execCommand(protocol.Command{Action: "reload_tab"})
			handleSimpleResponse(resp, err, jsonOutput)
		}

	case "click":
		if len(posArgs) < 2 {
			fmt.Fprintln(os.Stderr, "Usage: efekta click <id|id1,id2|selector|x,y>")
			os.Exit(1)
		}
		target := joinCLIArgs(posArgs[1:])
		resp, err := execCommand(protocol.Command{Action: "click", Target: target})
		applyCompactFilter(resp, compactOutput)
		handleSimpleResponse(resp, err, jsonOutput)

	case "drag":
		if len(posArgs) < 3 {
			fmt.Fprintln(os.Stderr, "Usage: efekta drag <source_id> <target_id>")
			os.Exit(1)
		}
		resp, err := execCommand(protocol.Command{Action: "drag", Source: posArgs[1], Target: posArgs[2]})
		applyCompactFilter(resp, compactOutput)
		handleSimpleResponse(resp, err, jsonOutput)

	case "type":
		if len(posArgs) < 3 {
			fmt.Fprintln(os.Stderr, "Usage: efekta type <target_id> <text>")
			os.Exit(1)
		}
		text := joinCLIArgs(posArgs[2:])
		resp, err := execCommand(protocol.Command{Action: "type", Target: posArgs[1], Text: text})
		applyCompactFilter(resp, compactOutput)
		handleSimpleResponse(resp, err, jsonOutput)

	case "press", "key":
		if len(posArgs) < 2 {
			fmt.Fprintln(os.Stderr, "Usage: efekta press <Enter|Escape|Backspace|Tab|Space>")
			os.Exit(1)
		}
		resp, err := execCommand(protocol.Command{Action: "press", Target: posArgs[1]})
		applyCompactFilter(resp, compactOutput)
		handleSimpleResponse(resp, err, jsonOutput)

	case "scroll":
		direction, amount := parseScrollArgs(posArgs[1:])
		resp, err := execCommand(protocol.Command{Action: "scroll", Direction: direction, Amount: amount})
		applyCompactFilter(resp, compactOutput)
		handleSimpleResponse(resp, err, jsonOutput)

	case "wait", "sleep":
		cond := "200"
		if len(posArgs) >= 2 {
			cond = posArgs[1]
		}
		resp, err := execCommand(protocol.Command{Action: "wait", Target: cond})
		applyCompactFilter(resp, compactOutput)
		handleSimpleResponse(resp, err, jsonOutput)

	case "eval", "query":
		if len(posArgs) < 2 {
			fmt.Fprintln(os.Stderr, "Usage: efekta eval \"<css_selector>\"")
			os.Exit(1)
		}
		resp, err := execCommand(protocol.Command{Action: "eval", Target: joinCLIArgs(posArgs[1:])})
		handleSimpleResponse(resp, err, jsonOutput)

	case "screen", "screenshot":
		outputPath, flagErr := parseOutputFlag(os.Args[1:])
		if flagErr != nil {
			outputError(flagErr, jsonOutput)
			os.Exit(1)
		}
		resp, err := execCommand(protocol.Command{Action: "screenshot"})
		if err != nil {
			outputError(err, jsonOutput)
			os.Exit(1)
		}
		if !resp.Success {
			outputError(fmt.Errorf("%s", resp.Error), jsonOutput)
			os.Exit(1)
		}

		dataMap, ok := resp.Data.(map[string]interface{})
		if !ok {
			outputError(fmt.Errorf("no screenshot data returned"), jsonOutput)
			os.Exit(1)
		}
		b64Str, ok := dataMap["screenshotBase64"].(string)
		if !ok || b64Str == "" {
			outputError(fmt.Errorf("no screenshot data returned"), jsonOutput)
			os.Exit(1)
		}
		imgBytes, err := base64.StdEncoding.DecodeString(b64Str)
		if err != nil {
			outputError(err, jsonOutput)
			os.Exit(1)
		}

		if err := os.WriteFile(outputPath, imgBytes, 0600); err != nil {
			outputError(err, jsonOutput)
			os.Exit(1)
		}

		if jsonOutput {
			printJSON(map[string]interface{}{"success": true, "path": outputPath, "bytes": len(imgBytes)})
		} else {
			fmt.Printf("✓ Screenshot saved to %s (%d bytes)\n", outputPath, len(imgBytes))
		}

	case "batch":
		if len(posArgs) < 2 {
			fmt.Fprintln(os.Stderr, "Usage: efekta batch \"pair slot-1:item-2, slot-2:item-1; next\"")
			os.Exit(1)
		}
		subCmds := ParseBatchString(joinCLIArgs(posArgs[1:]))
		if len(subCmds) == 0 {
			outputError(fmt.Errorf("no valid commands parsed from batch string"), jsonOutput)
			os.Exit(1)
		}
		var trailingHumanizeLevel string
		var trailingAutoTarget string
		for i := range subCmds {
			if strings.EqualFold(subCmds[i].Action, "autopilot") || strings.EqualFold(subCmds[i].Action, "auto") {
				normTarget, lvl, normErr := protocol.NormalizeAutopilotHumanize(strings.Fields(subCmds[i].Target))
				if normErr != nil {
					outputError(normErr, jsonOutput)
					os.Exit(1)
				}
				subCmds[i].Target = normTarget
				if i == len(subCmds)-1 && lvl != "" {
					trailingHumanizeLevel = lvl
					trailingAutoTarget = normTarget
				}
			}
		}
		ctx, stop := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
		defer stop()
		resp, err := runAutopilotLoop(
			ctx,
			protocol.Command{Action: "batch", Commands: subCmds},
			trailingAutoTarget,
			trailingHumanizeLevel,
			jsonOutput,
			execCommandContext,
		)
		applyCompactFilter(resp, compactOutput)
		handleSimpleResponse(resp, err, jsonOutput)

	case "solve":
		strategy := "auto"
		if len(posArgs) >= 2 {
			strategy = strings.ToLower(posArgs[1])
		}

		var action string
		switch strategy {
		case "choice", "multiple_choice":
			action = "solve_choice"
		case "gaps", "fill", "selection_gaps", "fill_in_the_blanks":
			action = "solve_gaps"
		case "sort", "categorize", "categorize_columns":
			action = "solve_sort"
		case "pair", "match", "matching_pairs":
			action = "solve_pair"
		case "order", "order_dialogue", "sequencing":
			action = "solve_order"
		case "sentence":
			action = "solve_sentence"
		case "speak", "voice", "dialog", "skip":
			action = "skip_speaking"
		case "auto", "all":
			action = "solve_auto"
		default:
			outputError(fmt.Errorf("unknown solve strategy: %s. Valid: auto | choice | gaps | sort | pair | order | sentence | speak", strategy), jsonOutput)
			os.Exit(1)
		}

		resp, err := execCommand(protocol.Command{Action: action})
		applyCompactFilter(resp, compactOutput)
		handleSimpleResponse(resp, err, jsonOutput)

	default:
		fmt.Fprintf(os.Stderr, "Unknown command: %s. Run 'efekta help' for usage.\n", cmdName)
		os.Exit(1)
	}
}

func handleDaemonCmd(subCmd string, jsonOut bool) {
	switch strings.ToLower(subCmd) {
	case "run":
		srv := daemon.NewServer()
		if err := srv.Run(); err != nil {
			fmt.Fprintf(os.Stderr, "Daemon failed: %v\n", err)
			os.Exit(1)
		}

	case "status":
		data, ok := checkDaemonHealth(HealthURL)
		if !ok {
			if jsonOut {
				printJSON(map[string]interface{}{"status": "stopped", "browserConnected": false})
			} else {
				fmt.Println("Daemon status: STOPPED (not running)")
			}
			return
		}
		if jsonOut {
			printJSON(data)
			return
		}
		browserConnected := data["browserConnected"] == true
		hasTab := data["hasEfektaTab"] == true
		fmt.Printf("Daemon status: RUNNING on port %s\n", daemon.WsPort)
		if browserConnected {
			fmt.Printf("Browser extension: CONNECTED ✓ (Efekta tab active: %v)\n", hasTab)
		} else {
			fmt.Println("Browser extension: NOT CONNECTED ✗ (load extension & open learn.better.efekta.com)")
		}

	case "stop":
		pidBytes, err := os.ReadFile(daemon.GetPIDFilePath())
		if err != nil {
			healthy := isDaemonRunning()
			portInUse := healthy || isLocalPortInUse(daemon.WsPort)
			if !portInUse {
				if jsonOut {
					printJSON(map[string]interface{}{"success": true, "status": "already_stopped", "message": "Daemon PID file not found, may already be stopped."})
				} else {
					fmt.Println("Daemon PID file not found, may already be stopped.")
				}
				return
			}
			orphanPIDs := findConfirmedEfektaDaemonPIDs()
			if len(orphanPIDs) == 0 {
				if healthy {
					outputError(fmt.Errorf("daemon is running on port %s without a PID file (%s); stop the process manually", daemon.WsPort, daemon.GetPIDFilePath()), jsonOut)
				} else {
					outputError(fmt.Errorf("no PID file found (%s), but port %s is in use by an unresponsive process; stop it manually", daemon.GetPIDFilePath(), daemon.WsPort), jsonOut)
				}
				os.Exit(1)
			}
			stopConfirmedDaemonPIDs(orphanPIDs, false, 0, "daemon without PID file", jsonOut)
			return
		}
		pid, convErr := strconv.Atoi(strings.TrimSpace(string(pidBytes)))
		healthy := isDaemonRunning()
		if !healthy {
			if !isLocalPortInUse(daemon.WsPort) {
				if convErr == nil && pid > 0 {
					daemon.ForceRemovePID(pid)
				} else {
					daemon.ForceRemovePID(0)
				}
				if jsonOut {
					printJSON(map[string]interface{}{"success": true, "status": "cleaned_stale_pid", "message": "Daemon was not running (cleaned up stale PID file)."})
				} else {
					fmt.Println("Daemon was not running (cleaned up stale PID file).")
				}
				return
			}
			if convErr != nil || pid <= 0 || !isConfirmedEfektaDaemonPID(pid) {
				if orphanPIDs := findConfirmedEfektaDaemonPIDs(); len(orphanPIDs) > 0 {
					stalePID := 0
					if convErr == nil && pid > 0 {
						stalePID = pid
					}
					stopConfirmedDaemonPIDs(orphanPIDs, true, stalePID, "unresponsive daemon", jsonOut)
					return
				}
				if convErr == nil && pid > 0 {
					outputError(fmt.Errorf("daemon health check failed, but port %s is still in use (PID file records PID %d); verify and stop the process manually", daemon.WsPort, pid), jsonOut)
				} else {
					outputError(fmt.Errorf("daemon health check failed, but port %s is still in use (invalid PID in %s); stop the process manually", daemon.WsPort, daemon.GetPIDFilePath()), jsonOut)
				}
				os.Exit(1)
			}
		} else if convErr != nil || pid <= 0 {
			daemon.ForceRemovePID(0)
			outputError(fmt.Errorf("invalid PID in file (%s)", daemon.GetPIDFilePath()), jsonOut)
			os.Exit(1)
		}
		label := "daemon"
		if !healthy {
			label = "unresponsive daemon"
		}
		stopConfirmedDaemonPIDs([]int{pid}, true, pid, label, jsonOut)

	default:
		outputError(fmt.Errorf("unknown daemon subcommand %q (usage: efekta daemon [run|status|stop])", subCmd), jsonOut)
		os.Exit(1)
	}
}

func stopConfirmedDaemonPIDs(pids []int, removePIDFile bool, pidFileExpected int, label string, jsonOut bool) {
	var lastErr error
	for _, p := range pids {
		if err := terminateProcess(p); err != nil {
			lastErr = err
		}
	}
	stopped := false
	for i := 0; i < 25; i++ {
		if !isLocalPortInUse(daemon.WsPort) && !isDaemonRunning() {
			stopped = true
			break
		}
		time.Sleep(100 * time.Millisecond)
	}
	if !stopped {
		if len(pids) == 1 {
			if lastErr != nil {
				outputError(fmt.Errorf("failed to stop %s (PID %d): %w", label, pids[0], lastErr), jsonOut)
			} else {
				outputError(fmt.Errorf("%s (PID %d) did not stop within timeout; stop the process manually", label, pids[0]), jsonOut)
			}
		} else if lastErr != nil {
			outputError(fmt.Errorf("failed to stop %s (PIDs %v): %w", label, pids, lastErr), jsonOut)
		} else {
			outputError(fmt.Errorf("%s (PIDs %v) did not stop within timeout; stop the process manually", label, pids), jsonOut)
		}
		os.Exit(1)
	}
	if removePIDFile {
		daemon.ForceRemovePID(pidFileExpected)
	}
	if jsonOut {
		if len(pids) == 1 {
			printJSON(map[string]interface{}{"success": true, "status": "stopped", "pid": pids[0]})
		} else {
			printJSON(map[string]interface{}{"success": true, "status": "stopped", "pids": pids})
		}
		return
	}
	if len(pids) == 1 {
		fmt.Printf("Stopped %s (PID %d)\n", label, pids[0])
	} else {
		fmt.Printf("Stopped %s (PIDs %v)\n", label, pids)
	}
}

func handleSimpleResponse(resp *protocol.Response, err error, jsonOut bool) {
	if err != nil {
		outputError(err, jsonOut)
		os.Exit(1)
	}
	if !resp.Success {
		errMsg := resp.Error
		if errMsg == "" {
			if resSlice, ok := resp.Results.([]interface{}); ok && len(resSlice) > 0 {
				for _, r := range resSlice {
					if rMap, ok := r.(map[string]interface{}); ok {
						if success, _ := rMap["success"].(bool); !success {
							if e, _ := rMap["error"].(string); e != "" {
								errMsg = e
								break
							}
							if m, _ := rMap["message"].(string); m != "" {
								errMsg = m
								break
							}
						}
					}
				}
			}
			if errMsg == "" && resp.Message != "" {
				errMsg = resp.Message
			}
			if errMsg == "" {
				errMsg = "Command execution failed"
			}
		}
		resp.Error = errMsg
		if jsonOut {
			printJSON(resp)
		} else {
			outputError(fmt.Errorf("%s", errMsg), false)
		}
		os.Exit(1)
	}
	if jsonOut {
		printJSON(resp)
	} else {
		if resp.Message != "" {
			fmt.Printf("✓ %s\n", resp.Message)
		}
		if resp.Data != nil {
			printJSON(resp.Data)
		} else if resp.Results != nil {
			printJSON(resp.Results)
		}
	}
}

func printStateHuman(resp *protocol.Response) {
	if !resp.Success {
		fmt.Printf("Error inspecting page: %s\n", resp.Error)
		return
	}

	stateBytes, _ := json.Marshal(resp.Data)
	var state protocol.PageState
	_ = json.Unmarshal(stateBytes, &state)

	fmt.Println("==================================================")
	if state.IsProgressTest {
		fmt.Printf("Exercise Type : %s [PROGRESS TEST - ZERO ERROR MANDATE]\n", strings.ToUpper(state.ExerciseType))
	} else {
		fmt.Printf("Exercise Type : %s\n", strings.ToUpper(state.ExerciseType))
	}
	if state.AgentHint != nil && state.AgentHint.ActionTemplate != "" {
		fmt.Printf("Turbo Command : %s\n", state.AgentHint.ActionTemplate)
	}
	if state.Prompt != "" {
		fmt.Printf("Prompt        : %s\n", state.Prompt)
	}
	if len(state.ContextText) > 0 {
		fmt.Printf("Context       : %s\n", strings.Join(state.ContextText, " | "))
	}
	if state.Feedback != "" {
		fmt.Printf("Feedback      : %s\n", state.Feedback)
	}
	fmt.Printf("Can Proceed   : %v (Next ID: %s)\n", state.CanProceed, state.NextButtonID)
	if state.Video.HasVideo || state.Video.HasAudio {
		fmt.Printf("Media Status  : Playing=%v, Time=%.1fs/%.1fs\n",
			state.Video.IsPlaying, state.Video.CurrentTime, state.Video.Duration)
	}
	fmt.Println("--------------------------------------------------")
	fmt.Printf("Interactive Elements (%d):\n", len(state.Elements))
	for _, el := range state.Elements {
		flags := ""
		if el.Selected {
			flags += " [SELECTED]"
		}
		if el.Disabled {
			flags += " [DISABLED]"
		}
		fmt.Printf(" • %-10s [%-12s] (%4d,%4d) \"%s\"%s\n", el.ID, el.Type, el.X, el.Y, el.Text, flags)
	}
	fmt.Println("==================================================")
}

func printJSON(v interface{}) {
	enc := json.NewEncoder(os.Stdout)
	enc.SetIndent("", "  ")
	_ = enc.Encode(v)
}

func outputError(err error, jsonOut bool) {
	if jsonOut {
		printJSON(map[string]interface{}{"success": false, "error": err.Error()})
	} else {
		fmt.Fprintf(os.Stderr, "Error: %v\n", err)
	}
}
