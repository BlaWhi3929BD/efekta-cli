package main

import (
	"bytes"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"slices"
	"sort"
	"strings"
)

type setupConfigFormat int

const (
	formatJSON setupConfigFormat = iota
	formatTOML
)

var setupClientOrder = []string{
	"claude-desktop",
	"claude-code",
	"codex",
	"cursor",
	"windsurf",
	"vscode",
	"gemini-cli",
	"zed",
	"opencode",
	"antigravity",
}

type setupClientSpec struct {
	Name         string
	ConfigPath   string
	Format       setupConfigFormat
	RootKey      string
	Entry        map[string]interface{}
	TOMLSection  string
	ExePath      string
	DetectDir    bool
	DetectFile   bool
	DetectBinary string
}

type setupResult struct {
	Client     string `json:"client"`
	Action     string `json:"action"` // configured, would_configure, error
	ConfigPath string `json:"configPath,omitempty"`
	BackupPath string `json:"backupPath,omitempty"`
	Message    string `json:"message,omitempty"`
}

func setupUsageLine() string {
	return fmt.Sprintf("Usage: efekta setup [auto|%s] [--dry-run]", strings.Join(setupClientOrder, "|"))
}

func resolveSetupBinaryPath() string {
	rawExe, _ := os.Executable()
	exePath := resolveExecutablePath(rawExe, os.Stat, exec.LookPath)
	if abs, err := filepath.Abs(exePath); err == nil {
		exePath = abs
	}
	return exePath
}

func buildSetupClients(goos, homeDir, appDataDir, xdgConfigHome, exePath string) map[string]setupClientSpec {
	stdEntry := map[string]interface{}{
		"command": exePath,
		"args":    []string{"mcp"},
	}
	vscodeEntry := map[string]interface{}{
		"type":    "stdio",
		"command": exePath,
		"args":    []string{"mcp"},
	}
	zedEntry := map[string]interface{}{
		"command": exePath,
		"args":    []string{"mcp"},
		"env":     map[string]interface{}{},
	}
	opencodeEntry := map[string]interface{}{
		"type":    "local",
		"command": []string{exePath, "mcp"},
		"enabled": true,
	}

	configBase := strings.TrimSpace(xdgConfigHome)
	if configBase == "" {
		configBase = filepath.Join(homeDir, ".config")
	}
	winBase := strings.TrimSpace(appDataDir)
	if winBase == "" {
		winBase = filepath.Join(homeDir, "AppData", "Roaming")
	}

	var claudeDesktopPath, vscodePath, zedPath string
	switch goos {
	case "darwin":
		claudeDesktopPath = filepath.Join(homeDir, "Library", "Application Support", "Claude", "claude_desktop_config.json")
		vscodePath = filepath.Join(homeDir, "Library", "Application Support", "Code", "User", "mcp.json")
		zedPath = filepath.Join(configBase, "zed", "settings.json")
	case "windows":
		claudeDesktopPath = filepath.Join(winBase, "Claude", "claude_desktop_config.json")
		vscodePath = filepath.Join(winBase, "Code", "User", "mcp.json")
		zedPath = filepath.Join(winBase, "Zed", "settings.json")
	default:
		claudeDesktopPath = filepath.Join(configBase, "Claude", "claude_desktop_config.json")
		vscodePath = filepath.Join(configBase, "Code", "User", "mcp.json")
		zedPath = filepath.Join(configBase, "zed", "settings.json")
	}

	return map[string]setupClientSpec{
		"claude-desktop": {
			Name:       "claude-desktop",
			ConfigPath: claudeDesktopPath,
			Format:     formatJSON,
			RootKey:    "mcpServers",
			Entry:      stdEntry,
			DetectDir:  true,
		},
		"claude-code": {
			Name:         "claude-code",
			ConfigPath:   filepath.Join(homeDir, ".claude.json"),
			Format:       formatJSON,
			RootKey:      "mcpServers",
			Entry:        stdEntry,
			DetectFile:   true,
			DetectBinary: "claude",
		},
		"codex": {
			Name:         "codex",
			ConfigPath:   filepath.Join(homeDir, ".codex", "config.toml"),
			Format:       formatTOML,
			TOMLSection:  "mcp_servers.efekta",
			ExePath:      exePath,
			DetectDir:    true,
			DetectBinary: "codex",
		},
		"cursor": {
			Name:       "cursor",
			ConfigPath: filepath.Join(homeDir, ".cursor", "mcp.json"),
			Format:     formatJSON,
			RootKey:    "mcpServers",
			Entry:      stdEntry,
			DetectDir:  true,
		},
		"windsurf": {
			Name:       "windsurf",
			ConfigPath: filepath.Join(homeDir, ".codeium", "windsurf", "mcp_config.json"),
			Format:     formatJSON,
			RootKey:    "mcpServers",
			Entry:      stdEntry,
			DetectDir:  true,
		},
		"vscode": {
			Name:       "vscode",
			ConfigPath: vscodePath,
			Format:     formatJSON,
			RootKey:    "servers",
			Entry:      vscodeEntry,
			DetectDir:  true,
		},
		"gemini-cli": {
			Name:         "gemini-cli",
			ConfigPath:   filepath.Join(homeDir, ".gemini", "settings.json"),
			Format:       formatJSON,
			RootKey:      "mcpServers",
			Entry:        stdEntry,
			DetectFile:   true,
			DetectBinary: "gemini",
		},
		"zed": {
			Name:       "zed",
			ConfigPath: zedPath,
			Format:     formatJSON,
			RootKey:    "context_servers",
			Entry:      zedEntry,
			DetectDir:  true,
		},
		"opencode": {
			Name:         "opencode",
			ConfigPath:   filepath.Join(configBase, "opencode", "opencode.json"),
			Format:       formatJSON,
			RootKey:      "mcp",
			Entry:        opencodeEntry,
			DetectDir:    true,
			DetectBinary: "opencode",
		},
		"antigravity": {
			Name:       "antigravity",
			ConfigPath: filepath.Join(homeDir, ".gemini", "antigravity", "mcp_config.json"),
			Format:     formatJSON,
			RootKey:    "mcpServers",
			Entry:      stdEntry,
			DetectDir:  true,
		},
	}
}

func isSetupClientDetected(spec setupClientSpec, statFn func(string) (os.FileInfo, error), lookPathFn func(string) (string, error)) bool {
	if spec.DetectFile {
		if info, err := statFn(spec.ConfigPath); err == nil && !info.IsDir() {
			return true
		}
	}
	if spec.DetectDir {
		if info, err := statFn(filepath.Dir(spec.ConfigPath)); err == nil && info.IsDir() {
			return true
		}
	}
	if spec.DetectBinary != "" && lookPathFn != nil {
		if lp, err := lookPathFn(spec.DetectBinary); err == nil && strings.TrimSpace(lp) != "" {
			return true
		}
	}
	return false
}

func readExistingConfigForSetup(cfgPath string) (originalBytes []byte, fileExists bool, err error) {
	info, lstatErr := os.Lstat(cfgPath)
	fileExists = lstatErr == nil
	if lstatErr != nil && !errors.Is(lstatErr, os.ErrNotExist) {
		return nil, false, fmt.Errorf("failed to stat %s: %w", cfgPath, lstatErr)
	}
	if fileExists {
		if info.Mode()&os.ModeSymlink != 0 {
			return nil, true, fmt.Errorf("refusing to modify symlink %s", cfgPath)
		}
		if info.IsDir() {
			return nil, true, fmt.Errorf("config path %s is a directory", cfgPath)
		}
		data, readErr := os.ReadFile(cfgPath)
		if readErr != nil {
			return nil, true, fmt.Errorf("failed to read %s: %w", cfgPath, readErr)
		}
		return data, true, nil
	}
	return nil, false, nil
}

func writeSetupConfigFile(cfgPath string, originalBytes []byte, fileExists bool, newBytes []byte, dryRun bool) (setupResult, error) {
	res := setupResult{ConfigPath: cfgPath}
	if dryRun {
		res.Action = "would_configure"
		if fileExists {
			res.Message = fmt.Sprintf("would update %s (preserving existing servers, backup at %s.efekta.bak)", cfgPath, cfgPath)
		} else {
			res.Message = fmt.Sprintf("would create %s", cfgPath)
		}
		return res, nil
	}

	parentDir := filepath.Dir(cfgPath)
	if err := os.MkdirAll(parentDir, 0700); err != nil {
		return res, fmt.Errorf("failed to create directory %s: %w", parentDir, err)
	}

	if fileExists && len(originalBytes) > 0 {
		backupPath := cfgPath + ".efekta.bak"
		if bInfo, bErr := os.Lstat(backupPath); bErr == nil && bInfo.Mode()&os.ModeSymlink != 0 {
			return res, fmt.Errorf("refusing to write backup through symlink %s", backupPath)
		}
		if err := os.WriteFile(backupPath, originalBytes, 0600); err != nil {
			return res, fmt.Errorf("failed to write backup %s: %w", backupPath, err)
		}
		if runtime.GOOS != "windows" {
			_ = os.Chmod(backupPath, 0600)
		}
		res.BackupPath = backupPath
	}

	tmp, err := os.CreateTemp(parentDir, ".efekta-setup-*.tmp")
	if err != nil {
		return res, fmt.Errorf("failed to create temp file in %s: %w", parentDir, err)
	}
	tmpName := tmp.Name()
	cleanup := func() {
		_ = tmp.Close()
		_ = os.Remove(tmpName)
	}
	if runtime.GOOS != "windows" {
		if err := tmp.Chmod(0600); err != nil {
			cleanup()
			return res, fmt.Errorf("failed to chmod temp file: %w", err)
		}
	}
	if _, err := tmp.Write(newBytes); err != nil {
		cleanup()
		return res, fmt.Errorf("failed to write temp file: %w", err)
	}
	if err := tmp.Sync(); err != nil {
		cleanup()
		return res, fmt.Errorf("failed to sync temp file: %w", err)
	}
	if err := tmp.Close(); err != nil {
		_ = os.Remove(tmpName)
		return res, fmt.Errorf("failed to close temp file: %w", err)
	}
	if err := os.Rename(tmpName, cfgPath); err != nil {
		_ = os.Remove(tmpName)
		return res, fmt.Errorf("failed to replace %s: %w", cfgPath, err)
	}

	res.Action = "configured"
	if fileExists {
		res.Message = fmt.Sprintf("updated %s", cfgPath)
	} else {
		res.Message = fmt.Sprintf("created %s", cfgPath)
	}
	return res, nil
}

// stripJSONC strips // and /* */ comments plus trailing commas outside string literals
// so JSONC configs (e.g. Zed settings.json, VS Code mcp.json) merge cleanly.
func stripJSONC(src []byte) []byte {
	var out bytes.Buffer
	out.Grow(len(src))
	n := len(src)
	inStr := false
	for i := 0; i < n; {
		ch := src[i]
		if inStr {
			out.WriteByte(ch)
			if ch == '\\' && i+1 < n {
				i++
				out.WriteByte(src[i])
			} else if ch == '"' {
				inStr = false
			}
			i++
			continue
		}
		if ch == '"' {
			inStr = true
			out.WriteByte(ch)
			i++
			continue
		}
		if ch == '/' && i+1 < n && src[i+1] == '/' {
			i += 2
			for i < n && src[i] != '\n' {
				i++
			}
			continue
		}
		if ch == '/' && i+1 < n && src[i+1] == '*' {
			i += 2
			closed := false
			for i+1 < n {
				if src[i] == '*' && src[i+1] == '/' {
					i += 2
					closed = true
					break
				}
				i++
			}
			if !closed {
				out.WriteString("/*")
				break
			}
			continue
		}
		out.WriteByte(ch)
		i++
	}

	noComments := out.Bytes()
	var clean bytes.Buffer
	clean.Grow(len(noComments))
	inStr = false
	for i := 0; i < len(noComments); i++ {
		ch := noComments[i]
		if inStr {
			clean.WriteByte(ch)
			if ch == '\\' && i+1 < len(noComments) {
				i++
				clean.WriteByte(noComments[i])
			} else if ch == '"' {
				inStr = false
			}
			continue
		}
		if ch == '"' {
			inStr = true
			clean.WriteByte(ch)
			continue
		}
		if ch == ',' {
			j := i + 1
			for j < len(noComments) && (noComments[j] == ' ' || noComments[j] == '\t' || noComments[j] == '\r' || noComments[j] == '\n') {
				j++
			}
			if j < len(noComments) && (noComments[j] == '}' || noComments[j] == ']') {
				continue
			}
		}
		clean.WriteByte(ch)
	}
	return clean.Bytes()
}

func mergeMCPConfigFile(cfgPath, rootKey string, entry map[string]interface{}, dryRun bool) (setupResult, error) {
	res := setupResult{ConfigPath: cfgPath}
	originalBytes, fileExists, err := readExistingConfigForSetup(cfgPath)
	if err != nil {
		return res, err
	}

	root := make(map[string]interface{})
	if fileExists {
		trimmed := bytes.TrimSpace(stripJSONC(originalBytes))
		if len(trimmed) > 0 {
			if err := json.Unmarshal(trimmed, &root); err != nil {
				return res, fmt.Errorf("malformed JSON in %s (left untouched): %w", cfgPath, err)
			}
			if root == nil {
				return res, fmt.Errorf("malformed JSON root in %s (expected object)", cfgPath)
			}
		}
	}

	var servers map[string]interface{}
	if existing, ok := root[rootKey]; ok {
		cast, ok := existing.(map[string]interface{})
		if !ok {
			return res, fmt.Errorf("existing key %q in %s is not a JSON object (left untouched)", rootKey, cfgPath)
		}
		servers = cast
	} else {
		servers = make(map[string]interface{})
	}
	servers["efekta"] = entry
	root[rootKey] = servers

	var buf bytes.Buffer
	enc := json.NewEncoder(&buf)
	enc.SetEscapeHTML(false)
	enc.SetIndent("", "  ")
	if err := enc.Encode(root); err != nil {
		return res, fmt.Errorf("failed to encode JSON for %s: %w", cfgPath, err)
	}

	return writeSetupConfigFile(cfgPath, originalBytes, fileExists, buf.Bytes(), dryRun)
}

func tomlQuoteString(s string) string {
	var b strings.Builder
	b.Grow(len(s) + 2)
	b.WriteByte('"')
	for i := 0; i < len(s); i++ {
		ch := s[i]
		switch ch {
		case '\\':
			b.WriteString(`\\`)
		case '"':
			b.WriteString(`\"`)
		case '\b':
			b.WriteString(`\b`)
		case '\t':
			b.WriteString(`\t`)
		case '\n':
			b.WriteString(`\n`)
		case '\f':
			b.WriteString(`\f`)
		case '\r':
			b.WriteString(`\r`)
		default:
			if ch < 0x20 || ch == 0x7f {
				fmt.Fprintf(&b, `\u%04x`, ch)
			} else {
				b.WriteByte(ch)
			}
		}
	}
	b.WriteByte('"')
	return b.String()
}

func parseTOMLKeySegments(raw string) ([]string, bool) {
	var segments []string
	i := 0
	n := len(raw)
	for {
		for i < n && (raw[i] == ' ' || raw[i] == '\t') {
			i++
		}
		if i >= n {
			return nil, false
		}
		var seg strings.Builder
		switch raw[i] {
		case '"':
			i++
			closed := false
			for i < n {
				if raw[i] == '\\' && i+1 < n {
					seg.WriteByte(raw[i+1])
					i += 2
					continue
				}
				if raw[i] == '"' {
					i++
					closed = true
					break
				}
				seg.WriteByte(raw[i])
				i++
			}
			if !closed {
				return nil, false
			}
		case '\'':
			i++
			closed := false
			for i < n {
				if raw[i] == '\'' {
					i++
					closed = true
					break
				}
				seg.WriteByte(raw[i])
				i++
			}
			if !closed {
				return nil, false
			}
		default:
			start := i
			for i < n && raw[i] != '.' && raw[i] != ' ' && raw[i] != '\t' {
				i++
			}
			if i == start {
				return nil, false
			}
			seg.WriteString(raw[start:i])
		}
		segments = append(segments, seg.String())
		for i < n && (raw[i] == ' ' || raw[i] == '\t') {
			i++
		}
		if i >= n {
			return segments, true
		}
		if raw[i] != '.' {
			return nil, false
		}
		i++
	}
}

func parseTOMLTableHeader(line string) (segments []string, isArray bool, ok bool) {
	trimmed := strings.TrimSpace(line)
	if !strings.HasPrefix(trimmed, "[") {
		return nil, false, false
	}
	pos := 1
	if strings.HasPrefix(trimmed, "[[") {
		isArray = true
		pos = 2
	}
	inDouble := false
	inSingle := false
	closeIdx := -1
	for i := pos; i < len(trimmed); i++ {
		ch := trimmed[i]
		if inDouble {
			if ch == '\\' && i+1 < len(trimmed) {
				i++
				continue
			}
			if ch == '"' {
				inDouble = false
			}
			continue
		}
		if inSingle {
			if ch == '\'' {
				inSingle = false
			}
			continue
		}
		switch ch {
		case '"':
			inDouble = true
		case '\'':
			inSingle = true
		case ']':
			if isArray {
				if i+1 < len(trimmed) && trimmed[i+1] == ']' {
					closeIdx = i
				}
			} else {
				closeIdx = i
			}
		}
		if closeIdx >= 0 {
			break
		}
	}
	if closeIdx < 0 {
		return nil, false, false
	}
	afterClose := closeIdx + 1
	if isArray {
		afterClose = closeIdx + 2
	}
	rest := strings.TrimSpace(trimmed[afterClose:])
	if rest != "" && !strings.HasPrefix(rest, "#") {
		return nil, false, false
	}
	segs, valid := parseTOMLKeySegments(trimmed[pos:closeIdx])
	if !valid || len(segs) == 0 {
		return nil, false, false
	}
	return segs, isArray, true
}

func advanceTOMLMultilineState(line string, inMulti string) string {
	i := 0
	n := len(line)
	for i < n {
		if inMulti != "" {
			if inMulti == `"""` && line[i] == '\\' && i+1 < n {
				i += 2
				continue
			}
			if strings.HasPrefix(line[i:], inMulti) {
				inMulti = ""
				i += 3
				continue
			}
			i++
			continue
		}
		switch line[i] {
		case '#':
			return ""
		case '"':
			if strings.HasPrefix(line[i:], `"""`) {
				inMulti = `"""`
				i += 3
				continue
			}
			i++
			for i < n {
				if line[i] == '\\' && i+1 < n {
					i += 2
					continue
				}
				if line[i] == '"' {
					i++
					break
				}
				i++
			}
		case '\'':
			if strings.HasPrefix(line[i:], `'''`) {
				inMulti = `'''`
				i += 3
				continue
			}
			i++
			for i < n {
				if line[i] == '\'' {
					i++
					break
				}
				i++
			}
		default:
			i++
		}
	}
	return inMulti
}

// upsertTOMLMCPServer idempotently inserts or replaces a [section] table in a TOML config
// while preserving all unrelated sections, keys, and comments verbatim.
func upsertTOMLMCPServer(existing, section, exePath string) (string, error) {
	if strings.ContainsRune(existing, '\x00') {
		return "", fmt.Errorf("config file contains NUL bytes (left untouched)")
	}
	targetSegs, ok := parseTOMLKeySegments(section)
	if !ok || len(targetSegs) == 0 {
		return "", fmt.Errorf("invalid TOML section %q", section)
	}

	lineEnding := "\n"
	if strings.Contains(existing, "\r\n") {
		lineEnding = "\r\n"
	}

	sectionBlock := []string{
		"[" + section + "]",
		"command = " + tomlQuoteString(exePath),
		`args = ["mcp"]`,
	}

	if strings.TrimSpace(existing) == "" {
		return strings.Join(sectionBlock, lineEnding) + lineEnding, nil
	}

	normalized := strings.ReplaceAll(existing, "\r\n", "\n")
	trimmedEnd := strings.TrimSuffix(normalized, "\n")
	lines := strings.Split(trimmedEnd, "\n")

	type tableSpan struct {
		start   int
		end     int
		matches bool
	}

	var spans []tableSpan
	inMulti := ""
	for i, line := range lines {
		if inMulti == "" {
			if segs, isArray, isHdr := parseTOMLTableHeader(line); isHdr {
				if len(spans) > 0 {
					spans[len(spans)-1].end = i
				}
				spans = append(spans, tableSpan{
					start:   i,
					end:     len(lines),
					matches: !isArray && slices.Equal(segs, targetSegs),
				})
				continue
			}
		}
		inMulti = advanceTOMLMultilineState(line, inMulti)
	}
	if inMulti != "" {
		return "", fmt.Errorf("malformed TOML: unclosed multiline string (left untouched)")
	}

	var matchSpans []tableSpan
	for _, sp := range spans {
		if sp.matches {
			matchSpans = append(matchSpans, sp)
		}
	}

	if len(matchSpans) == 0 {
		out := append([]string(nil), lines...)
		for len(out) > 0 && strings.TrimSpace(out[len(out)-1]) == "" {
			out = out[:len(out)-1]
		}
		out = append(out, "")
		out = append(out, sectionBlock...)
		return strings.Join(out, lineEnding) + lineEnding, nil
	}

	var out []string
	cursor := 0
	for idx, sp := range matchSpans {
		if sp.start > cursor {
			out = append(out, lines[cursor:sp.start]...)
		}
		if idx == 0 {
			bodyEnd := sp.end - 1
			for bodyEnd > sp.start && strings.TrimSpace(lines[bodyEnd]) == "" {
				bodyEnd--
			}
			out = append(out, sectionBlock...)
			if bodyEnd+1 < sp.end {
				out = append(out, lines[bodyEnd+1:sp.end]...)
			}
		}
		cursor = sp.end
	}
	if cursor < len(lines) {
		out = append(out, lines[cursor:]...)
	}

	return strings.Join(out, lineEnding) + lineEnding, nil
}

func mergeTOMLMCPConfigFile(cfgPath, section, exePath string, dryRun bool) (setupResult, error) {
	res := setupResult{ConfigPath: cfgPath}
	originalBytes, fileExists, err := readExistingConfigForSetup(cfgPath)
	if err != nil {
		return res, err
	}

	updated, err := upsertTOMLMCPServer(string(originalBytes), section, exePath)
	if err != nil {
		return res, fmt.Errorf("failed to update %s: %w", cfgPath, err)
	}

	return writeSetupConfigFile(cfgPath, originalBytes, fileExists, []byte(updated), dryRun)
}

func applySetupClient(spec setupClientSpec, dryRun bool) (setupResult, error) {
	if spec.Format == formatTOML {
		r, err := mergeTOMLMCPConfigFile(spec.ConfigPath, spec.TOMLSection, spec.ExePath, dryRun)
		r.Client = spec.Name
		return r, err
	}
	r, err := mergeMCPConfigFile(spec.ConfigPath, spec.RootKey, spec.Entry, dryRun)
	r.Client = spec.Name
	return r, err
}

func parseSetupArgs(args []string) (target string, dryRun bool, err error) {
	target = "auto"
	targetSet := false
	for _, raw := range args {
		a := strings.TrimSpace(raw)
		if a == "" {
			continue
		}
		if a == "--dry-run" {
			dryRun = true
			continue
		}
		if strings.HasPrefix(a, "-") {
			return "", false, fmt.Errorf("unknown setup flag %q (%s)", a, setupUsageLine())
		}
		if targetSet {
			return "", false, fmt.Errorf("unexpected extra argument %q for efekta setup", a)
		}
		target = strings.ToLower(a)
		targetSet = true
	}
	return target, dryRun, nil
}

type setupEnv struct {
	GOOS          string
	HomeDir       string
	AppDataDir    string
	XDGConfigHome string
	ExePath       string
	StatFn        func(string) (os.FileInfo, error)
	LookPathFn    func(string) (string, error)
}

func executeSetup(args []string, env setupEnv) (map[string]interface{}, bool, error) {
	target, dryRun, err := parseSetupArgs(args)
	if err != nil {
		return nil, true, err
	}
	if env.StatFn == nil {
		env.StatFn = os.Stat
	}
	if env.LookPathFn == nil {
		env.LookPathFn = exec.LookPath
	}

	clients := buildSetupClients(env.GOOS, env.HomeDir, env.AppDataDir, env.XDGConfigHome, env.ExePath)
	mcpSnippet := map[string]interface{}{
		"mcpServers": map[string]interface{}{
			"efekta": map[string]interface{}{
				"command": env.ExePath,
				"args":    []string{"mcp"},
			},
		},
	}

	results := make([]setupResult, 0)
	hasError := false

	if target == "auto" {
		for _, name := range setupClientOrder {
			spec := clients[name]
			if !isSetupClientDetected(spec, env.StatFn, env.LookPathFn) {
				continue
			}
			r, mErr := applySetupClient(spec, dryRun)
			if mErr != nil {
				r.Action = "error"
				r.Message = mErr.Error()
				hasError = true
			}
			results = append(results, r)
		}
	} else {
		spec, ok := clients[target]
		if !ok {
			validNames := make([]string, 0, len(clients)+1)
			validNames = append(validNames, "auto")
			for k := range clients {
				validNames = append(validNames, k)
			}
			sort.Strings(validNames)
			return nil, true, fmt.Errorf("unknown setup client %q (valid: %s)", target, strings.Join(validNames, ", "))
		}
		r, mErr := applySetupClient(spec, dryRun)
		if mErr != nil {
			r.Action = "error"
			r.Message = mErr.Error()
			hasError = true
		}
		results = append(results, r)
	}

	payload := map[string]interface{}{
		"success":    !hasError,
		"target":     target,
		"dryRun":     dryRun,
		"binaryPath": env.ExePath,
		"configured": results,
		"mcpConfig":  mcpSnippet,
	}
	return payload, hasError, nil
}

func handleSetupCmd(args []string, jsonOut bool) {
	homeDir, err := os.UserHomeDir()
	if err != nil || strings.TrimSpace(homeDir) == "" {
		outputError(fmt.Errorf("could not resolve user home directory: %w", err), jsonOut)
		os.Exit(1)
	}

	payload, hasError, err := executeSetup(args, setupEnv{
		GOOS:          runtime.GOOS,
		HomeDir:       homeDir,
		AppDataDir:    strings.TrimSpace(os.Getenv("APPDATA")),
		XDGConfigHome: strings.TrimSpace(os.Getenv("XDG_CONFIG_HOME")),
		ExePath:       resolveSetupBinaryPath(),
		StatFn:        os.Stat,
		LookPathFn:    exec.LookPath,
	})
	if err != nil {
		outputError(err, jsonOut)
		os.Exit(1)
	}

	if jsonOut {
		printJSON(payload)
		if hasError {
			os.Exit(1)
		}
		return
	}

	target, _ := payload["target"].(string)
	dryRun, _ := payload["dryRun"].(bool)
	exePath, _ := payload["binaryPath"].(string)
	results, _ := payload["configured"].([]setupResult)

	if dryRun {
		fmt.Printf("efekta setup (%s, dry-run) binary=%s\n", target, exePath)
	} else {
		fmt.Printf("efekta setup (%s) binary=%s\n", target, exePath)
	}
	fmt.Println("--------------------------------------------------")

	if len(results) == 0 {
		fmt.Println("No supported MCP clients detected automatically.")
		fmt.Println("Add this snippet manually, or pass a client name explicitly:")
		fmt.Println(setupUsageLine())
		printJSON(payload["mcpConfig"])
		return
	}

	for _, r := range results {
		switch r.Action {
		case "configured":
			fmt.Printf("[OK]   %-15s %s\n", r.Client, r.Message)
			if r.BackupPath != "" {
				fmt.Printf("       backup: %s\n", r.BackupPath)
			}
		case "would_configure":
			fmt.Printf("[PLAN] %-15s %s\n", r.Client, r.Message)
		case "error":
			fmt.Fprintf(os.Stderr, "[ERR]  %-15s %s\n", r.Client, r.Message)
		}
	}
	if hasError {
		os.Exit(1)
	}
}
