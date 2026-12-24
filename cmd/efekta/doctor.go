package main

import (
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"strings"

	"efekta-cli/pkg/daemon"
	"efekta-cli/pkg/version"
)

type doctorCheck struct {
	Name   string `json:"name"`
	Status string `json:"status"` // ok, warn, info, fail
	Detail string `json:"detail"`
	Hint   string `json:"hint,omitempty"`
}

type doctorReport struct {
	OK        bool          `json:"ok"`
	Version   string        `json:"version"`
	Port      string        `json:"port"`
	LogPath   string        `json:"logPath"`
	TokenPath string        `json:"tokenPath"`
	Checks    []doctorCheck `json:"checks"`
}

type doctorOptions struct {
	ExePath    string
	PathEnv    string
	HomeDir    string
	Port       string
	HealthURL  string
	TokenPath  string
	LogPath    string
	CLIVersion string
	GOOS       string
}

func defaultDoctorOptions() doctorOptions {
	rawExe, _ := os.Executable()
	exePath := resolveExecutablePath(rawExe, os.Stat, exec.LookPath)
	homeDir, _ := os.UserHomeDir()
	return doctorOptions{
		ExePath:    exePath,
		PathEnv:    os.Getenv("PATH"),
		HomeDir:    homeDir,
		Port:       daemon.GetPort(),
		HealthURL:  getHealthURL(),
		TokenPath:  daemon.GetSessionTokenPath(),
		LogPath:    daemon.GetLogFilePath(),
		CLIVersion: version.Version,
		GOOS:       runtime.GOOS,
	}
}

func dirInPath(dir, pathEnv, goos string) bool {
	if strings.TrimSpace(dir) == "" || strings.TrimSpace(pathEnv) == "" {
		return false
	}
	target := filepath.Clean(dir)
	sep := ":"
	if goos == "windows" {
		sep = ";"
		target = strings.ToLower(strings.TrimRight(target, `\/`))
	}
	for _, entry := range strings.Split(pathEnv, sep) {
		entry = strings.TrimSpace(entry)
		if entry == "" {
			continue
		}
		cleaned := filepath.Clean(entry)
		if goos == "windows" {
			cleaned = strings.ToLower(strings.TrimRight(cleaned, `\/`))
		}
		if cleaned == target {
			return true
		}
	}
	return false
}

func checkLogWritable(logPath string) (ok bool, detail string) {
	info, err := os.Stat(logPath)
	if err == nil {
		if info.IsDir() {
			return false, fmt.Sprintf("%s is a directory", logPath)
		}
		f, openErr := os.OpenFile(logPath, os.O_WRONLY|os.O_APPEND, 0)
		if openErr != nil {
			return false, fmt.Sprintf("%s exists but is not writable: %v", logPath, openErr)
		}
		_ = f.Close()
		return true, fmt.Sprintf("%s (exists, writable, %d bytes)", logPath, info.Size())
	}
	if !os.IsNotExist(err) {
		return false, fmt.Sprintf("%s cannot be inspected: %v", logPath, err)
	}
	dir := filepath.Dir(logPath)
	dirInfo, dirErr := os.Stat(dir)
	if dirErr != nil {
		if os.IsNotExist(dirErr) {
			return true, fmt.Sprintf("%s (directory will be created on first run)", logPath)
		}
		return false, fmt.Sprintf("log directory %s cannot be inspected: %v", dir, dirErr)
	}
	if !dirInfo.IsDir() {
		return false, fmt.Sprintf("log parent %s is not a directory", dir)
	}
	tmp, tmpErr := os.CreateTemp(dir, ".efekta-doctor-*.tmp")
	if tmpErr != nil {
		return false, fmt.Sprintf("log directory %s is not writable: %v", dir, tmpErr)
	}
	tmpName := tmp.Name()
	_ = tmp.Close()
	_ = os.Remove(tmpName)
	return true, fmt.Sprintf("%s (not created yet, directory writable)", logPath)
}

func runDoctorChecks(opts doctorOptions) doctorReport {
	if opts.CLIVersion == "" {
		opts.CLIVersion = version.Version
	}
	if opts.GOOS == "" {
		opts.GOOS = runtime.GOOS
	}

	report := doctorReport{
		OK:        true,
		Version:   opts.CLIVersion,
		Port:      opts.Port,
		LogPath:   opts.LogPath,
		TokenPath: opts.TokenPath,
		Checks:    make([]doctorCheck, 0, 6),
	}

	// 1. Binary path & PATH check
	binDir := filepath.Dir(opts.ExePath)
	localBin := ""
	if opts.HomeDir != "" {
		localBin = filepath.Join(opts.HomeDir, ".local", "bin")
	}
	if dirInPath(binDir, opts.PathEnv, opts.GOOS) {
		report.Checks = append(report.Checks, doctorCheck{
			Name:   "binary_path",
			Status: "ok",
			Detail: fmt.Sprintf("%s (directory is in PATH)", opts.ExePath),
		})
	} else if localBin != "" && dirInPath(localBin, opts.PathEnv, opts.GOOS) {
		report.Checks = append(report.Checks, doctorCheck{
			Name:   "binary_path",
			Status: "ok",
			Detail: fmt.Sprintf("%s (%s is in PATH)", opts.ExePath, localBin),
		})
	} else {
		hint := fmt.Sprintf("Add %s to your PATH", binDir)
		if localBin != "" && binDir != localBin {
			hint = fmt.Sprintf("Add %s (or %s) to your PATH", binDir, localBin)
		}
		report.Checks = append(report.Checks, doctorCheck{
			Name:   "binary_path",
			Status: "warn",
			Detail: fmt.Sprintf("%s (directory is not in PATH)", opts.ExePath),
			Hint:   hint,
		})
	}

	// 2. Port & daemon health check
	if rawPort := strings.TrimSpace(os.Getenv("EFEKTA_PORT")); rawPort != "" && rawPort != opts.Port {
		report.Checks = append(report.Checks, doctorCheck{
			Name:   "env_port",
			Status: "warn",
			Detail: fmt.Sprintf("EFEKTA_PORT=%q is invalid (expected 1024..65535); falling back to %s", rawPort, opts.Port),
			Hint:   "Set EFEKTA_PORT to an integer in 1024..65535 or unset it",
		})
	}
	healthData, daemonRunning := checkDaemonHealth(opts.HealthURL)
	portInUse := daemonRunning || isLocalPortInUse(opts.Port)
	switch {
	case daemonRunning:
		report.Checks = append(report.Checks, doctorCheck{
			Name:   "daemon_health",
			Status: "ok",
			Detail: fmt.Sprintf("running on 127.0.0.1:%s", opts.Port),
		})
	case portInUse:
		report.Checks = append(report.Checks, doctorCheck{
			Name:   "daemon_health",
			Status: "warn",
			Detail: fmt.Sprintf("port %s is in use, but /api/health did not identify an efekta daemon", opts.Port),
			Hint:   "Run 'efekta daemon stop' or set EFEKTA_PORT to an unused port",
		})
	default:
		report.Checks = append(report.Checks, doctorCheck{
			Name:   "daemon_health",
			Status: "info",
			Detail: fmt.Sprintf("stopped on port %s (auto-starts on first command)", opts.Port),
		})
	}

	// 3. Daemon version vs CLI version
	if daemonRunning {
		daemonVer, _ := healthData["version"].(string)
		if daemonVer == "" {
			report.Checks = append(report.Checks, doctorCheck{
				Name:   "daemon_version",
				Status: "warn",
				Detail: fmt.Sprintf("daemon did not report version (CLI is %s)", opts.CLIVersion),
				Hint:   "Restart daemon with 'efekta daemon stop'",
			})
		} else if daemonVer == opts.CLIVersion {
			report.Checks = append(report.Checks, doctorCheck{
				Name:   "daemon_version",
				Status: "ok",
				Detail: fmt.Sprintf("matches CLI (%s)", daemonVer),
			})
		} else {
			report.Checks = append(report.Checks, doctorCheck{
				Name:   "daemon_version",
				Status: "warn",
				Detail: fmt.Sprintf("mismatch: daemon=%s, cli=%s", daemonVer, opts.CLIVersion),
				Hint:   "Run 'efekta daemon stop' so the next command starts the updated daemon",
			})
		}
	} else {
		report.Checks = append(report.Checks, doctorCheck{
			Name:   "daemon_version",
			Status: "info",
			Detail: fmt.Sprintf("CLI version %s (daemon not running)", opts.CLIVersion),
		})
	}

	// 4. session.token existence & permissions
	tokInfo, tokErr := os.Stat(opts.TokenPath)
	if tokErr != nil {
		if daemonRunning {
			report.Checks = append(report.Checks, doctorCheck{
				Name:   "session_token",
				Status: "warn",
				Detail: fmt.Sprintf("%s not found while daemon is running: %v", opts.TokenPath, tokErr),
				Hint:   "Restart daemon with 'efekta daemon stop' to regenerate the session token",
			})
		} else {
			report.Checks = append(report.Checks, doctorCheck{
				Name:   "session_token",
				Status: "info",
				Detail: fmt.Sprintf("%s not present yet (created when daemon starts)", opts.TokenPath),
			})
		}
	} else if opts.GOOS != "windows" {
		perm := tokInfo.Mode().Perm()
		if perm&0077 != 0 {
			report.Checks = append(report.Checks, doctorCheck{
				Name:   "session_token",
				Status: "warn",
				Detail: fmt.Sprintf("%s has overly broad permissions %04o (expected 0600)", opts.TokenPath, perm),
				Hint:   fmt.Sprintf("Run: chmod 600 %q", opts.TokenPath),
			})
		} else {
			report.Checks = append(report.Checks, doctorCheck{
				Name:   "session_token",
				Status: "ok",
				Detail: fmt.Sprintf("%s (permissions %04o)", opts.TokenPath, perm),
			})
		}
	} else {
		report.Checks = append(report.Checks, doctorCheck{
			Name:   "session_token",
			Status: "ok",
			Detail: fmt.Sprintf("%s exists (POSIX permission check skipped on Windows)", opts.TokenPath),
		})
	}

	// 5. Browser extension & Efekta tab
	if !daemonRunning {
		report.Checks = append(report.Checks, doctorCheck{
			Name:   "browser_extension",
			Status: "info",
			Detail: "cannot check browser connection while daemon is stopped",
		})
	} else {
		browserConnected := healthData["browserConnected"] == true
		hasTab := healthData["hasEfektaTab"] == true
		tabURL, _ := healthData["tabUrl"].(string)
		switch {
		case browserConnected && hasTab:
			detail := "connected with active Efekta tab"
			if tabURL != "" {
				detail = fmt.Sprintf("connected (%s)", tabURL)
			}
			report.Checks = append(report.Checks, doctorCheck{
				Name:   "browser_extension",
				Status: "ok",
				Detail: detail,
			})
		case browserConnected:
			report.Checks = append(report.Checks, doctorCheck{
				Name:   "browser_extension",
				Status: "warn",
				Detail: "extension connected, but no Efekta tab is open",
				Hint:   "Open https://learn.better.efekta.com in the browser",
			})
		default:
			report.Checks = append(report.Checks, doctorCheck{
				Name:   "browser_extension",
				Status: "warn",
				Detail: "extension is not connected over WebSocket",
				Hint:   "Load the extension/ folder in Chrome or Firefox and open https://learn.better.efekta.com",
			})
		}
	}

	// 6. daemon.log path & writability
	logOK, logDetail := checkLogWritable(opts.LogPath)
	if logOK {
		report.Checks = append(report.Checks, doctorCheck{
			Name:   "daemon_log",
			Status: "ok",
			Detail: logDetail,
		})
	} else {
		report.Checks = append(report.Checks, doctorCheck{
			Name:   "daemon_log",
			Status: "warn",
			Detail: logDetail,
			Hint:   "Ensure the cache/home directory is writable",
		})
	}

	return report
}

func handleDoctorCmd(jsonOut bool) {
	report := runDoctorChecks(defaultDoctorOptions())
	if jsonOut {
		printJSON(report)
		return
	}

	fmt.Printf("efekta doctor (version %s, port %s)\n", report.Version, report.Port)
	fmt.Println("--------------------------------------------------")
	for _, c := range report.Checks {
		tag := "[OK]"
		switch c.Status {
		case "warn":
			tag = "[WARN]"
		case "info":
			tag = "[INFO]"
		case "fail":
			tag = "[FAIL]"
		}
		fmt.Printf("%-6s %-18s %s\n", tag, c.Name, c.Detail)
		if c.Hint != "" {
			fmt.Printf("       hint: %s\n", c.Hint)
		}
	}
}
