# Efekta CLI & MCP Server (`efekta-cli`)

**English** | **[Русский](README-RU.md)**

**Ultra-fast cross-browser CLI & Model Context Protocol (MCP) Server to automate English lessons on [learn.better.efekta.com](https://learn.better.efekta.com).**

[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](LICENSE)
[![Go](https://img.shields.io/badge/Go-1.23+-00ADD8.svg)](https://go.dev/)
[![Platform](https://img.shields.io/badge/Platform-Windows%20%7C%20macOS%20%7C%20Linux-brightgreen.svg)](#-quick-start-in-3-steps)
[![Browsers](https://img.shields.io/badge/Browsers-Chrome%20%7C%20Edge%20%7C%20Brave%20%7C%20Firefox%20%7C%20Zen-orange.svg)](#step-2-load-the-browser-extension-2-minutes)
[![MCP Ready](https://img.shields.io/badge/MCP-Stdio%20Server-purple.svg)](#-mcp-integration-for-ai-agents)

---

## ⚡ Quick Start in 3 Steps

### Step 1: Install `efekta`

Choose your operating system:

#### 🪟 Windows (PowerShell)
Open **PowerShell** and run:
```powershell
git clone https://github.com/BlaWhi3929BD/efekta-cli.git
cd efekta-cli
powershell -ExecutionPolicy Bypass -File .\install.ps1
```
*Tip: Requires Go 1.23+. If you don't have Go installed, run `winget install GoLang.Go`, restart PowerShell so the updated `PATH` loads, and re-run the installer above.*

---

#### 🍎 macOS (Apple Silicon M1/M2/M3/M4 & Intel)
Open **Terminal** and run:
```bash
git clone https://github.com/BlaWhi3929BD/efekta-cli.git
cd efekta-cli
bash install.sh
```
*Tip: If you don't have Go installed: `brew install go`*

---

#### 🐧 Linux (Arch, Ubuntu, Debian, Fedora, openSUSE, etc.)
Open **Terminal** and run:
```bash
git clone https://github.com/BlaWhi3929BD/efekta-cli.git
cd efekta-cli
bash install.sh
```
*Or using make:* `make install` *(builds and copies the static binary to `~/.local/bin/efekta`)*

---

### Step 2: Load the Browser Extension (2 minutes)

Works natively in **Google Chrome, Microsoft Edge, Brave, Opera, Vivaldi, Firefox, and Zen Browser** (zero build step — modular MV3 extension):

1. Open your browser's extension manager:
   - **Chrome, Brave, Opera, Vivaldi:** open `chrome://extensions`
   - **Microsoft Edge:** open `edge://extensions`
   - **Firefox, Zen:** open `about:debugging#/runtime/this-firefox`
2. Enable **"Developer mode"** (top-right toggle on Chromium browsers).
3. Click **"Load unpacked"** and select the `extension` folder inside this repository:
   - Example path: `C:\Users\<YourName>\efekta-cli\extension` (Windows) or `~/efekta-cli/extension` (macOS/Linux).
   - *(In Firefox/Zen: click **"Load Temporary Add-on..."** and choose `extension/manifest.json`.)*
4. Pin the **Efekta AI Bridge** icon in your browser toolbar.
   - **Microsoft Edge tip (Windows):** If Edge puts background tabs to sleep, add `learn.better.efekta.com` to **"Never put these sites to sleep"** in `edge://settings/system` so active lessons run uninterrupted.

---

### Step 3: Start Learning

1. Open [learn.better.efekta.com](https://learn.better.efekta.com) in your browser and sign in.
2. In your terminal, run:
```bash
# Check connection and inspect current screen
efekta status

# Run full autonomous autopilot (reads cards, unlocks videos, solves exercises, runs dialogues & essays)
efekta auto

# Find & launch the next incomplete lesson automatically
efekta lesson next
```

Everything connects automatically through the local background daemon on `127.0.0.1:8765`.

---

## 🎮 Everyday Commands

| Goal | Command |
| :--- | :--- |
| **Full autopilot** (regular-lesson solvers, `> 50%` Step Planner, avatar dialogues, essays) | `efekta auto` |
| **Humanized autopilot** (`fast` / `normal` / `slow` pacing, auto-continues until lesson end) | `efekta auto --humanize` / `--humanize=slow` |
| **Launch a specific lesson & run autopilot across frames** | `efekta batch "lesson U2L3; auto"` |
| **Find and start the next incomplete lesson** | `efekta lesson next` |
| **List all units, lessons, and completion status** | `efekta lesson list` |
| **Jump to a specific lesson or the Final Progress Test** | `efekta lesson U2L3` / `efekta lesson TEST` |
| **Fast-forward reading cards, videos, and summaries** | `efekta next` |
| **Skip an optional pronunciation drill in 1 shot** | `efekta skip` |
| **Run a specific regular-lesson solver** (`auto\|choice\|gaps\|sort\|pair\|order\|sentence\|speak`) | `efekta solve auto` |
| **Complete an AI video avatar roleplay** | `efekta dialogue` |
| **Auto-write and submit a formal email/essay** (120+ words, dynamic recipient) | `efekta essay` |
| **Check daemon & browser connection status** | `efekta daemon status` |
| **Capture a lossless PNG screenshot of the lesson tab** | `efekta screen -o screenshot.png` |

> **CLI Flags:** Pass `--json -c` (`--compact`) for machine-readable compact JSON (80% fewer tokens for AI agents). Pass `--humanize[=fast|normal|slow]` with `auto` for realistic reading/typing/click/video pacing (automatically chains chunks until lesson completion). Pass `--` to stop flag parsing when typing literal flag-like text (e.g., `efekta type input-1 -- -c`).

---

## 🛡️ Progress Test Safeguard, Step Planner & Security

- **Cross-Frame Progress Test Protection ("Take the final test"):** Every question on the Progress Test is an unrepeatable formal assessment (minimum 70% required). The extension propagates the top-level tab URL across cross-origin player iframes, detects Progress Tests (`exerciseType: "progress_test_choice"`), and **strictly blocks** `auto`, all `solve *` strategies, `skip`, and `sequence auto`, requiring careful grammatical analysis via `efekta batch "pick opt-X; next"`.
- **Smart `> 50%` Step Activity Planner (Regular Lessons):** Tracks `act-1..act-N` completion pills. Once `> 50%` of activities reach `100%`, `auto` jumps straight to `Step summary`; if `"Step not passed"` appears, it jumps back to incomplete activities or speaks drills via Voice Engine v3 when needed for the threshold.
- **Auth & Anti-Bot Isolation:** `catalyst-enter`, Cloudflare Turnstile, reCAPTCHA, and hCaptcha frames are excluded from script injection, reported cleanly as `human_verification_required`, and JWT/token query parameters are automatically redacted.
- **Hardened Local Bridge:** The Go daemon listens strictly on `127.0.0.1:8765`, validates `Host` (DNS rebinding), `Origin` / `Sec-Fetch-Site` / `X-Efekta-Client` (CSRF), pins public IPv4/IPv6 addresses against SSRF (including NAT64, 6to4, Teredo, CGNAT, and redirect hops), and enforces bounded TTS/cache memory limits.

---

## 🏗️ Architecture

```text
efekta-cli/
├── cmd/efekta/           # Cross-platform CLI (Linux, macOS, Windows) & auto-daemon launcher
├── pkg/
│   ├── daemon/           # Local HTTP/WebSocket bridge (127.0.0.1:8765) & IPv4/gTTS audio proxy
│   ├── mcp/              # Native Model Context Protocol (MCP) JSON-RPC 2.0 stdio server
│   └── protocol/         # Shared command/response schema & quote-aware batch parser
└── extension/            # Zero-build modular MV3 extension (Chrome/Edge/Brave/Firefox/Zen)
    ├── manifest.json     # Least-privilege MV3 manifest
    ├── background.js     # Cross-frame router, MV3 keepalive & audio fetch proxy
    ├── injected.js       # MAIN-world Voice Engine v3 (one-shot Web Audio mic injector)
    ├── content.js        # Serialized command router & batch execution entrypoint
    └── content/          # Cohesive isolated-world modules:
                          #   core.js, dom.js, inspector.js, actions.js, voice.js,
                          #   solvers.js, dialogue.js, autopilot.js, lesson.js
```

---

## 🤖 MCP Integration for AI Agents

`efekta` includes a native **Model Context Protocol (MCP)** stdio server for **Claude Desktop, Cursor, Windsurf, Antigravity**, and other MCP clients. Add it to your AI client configuration:

### Configuration (`mcp_config.json` / Claude Desktop / Cursor / Windsurf)
```json
{
  "mcpServers": {
    "efekta": {
      "command": "efekta",
      "args": ["mcp"]
    }
  }
}
```
> **Windows Note:** If your MCP client was already running when you ran `install.ps1`, restart it completely so it picks up the new `PATH` — or set `"command"` to the full path `"C:\\Users\\<YourName>\\.local\\bin\\efekta.exe"`.

### Available MCP Tools (18)

| MCP Tool | Description |
| :--- | :--- |
| `efekta_autopilot` | Full autonomous progression across reading/video cards, `> 50%` Step Planner, drills, dialogues, essays, and regular-lesson solvers |
| `efekta_status` | Inspect `exerciseType` (`course_overview`, `lesson_completed`, etc.), `agentHint`, `prompt`, `[input-N]`/`[slot-N]`, `video`, `activities`, `canProceed` |
| `efekta_next` | Fast-forward consecutive passive/video/reading/summary screens until the next interactive exercise |
| `efekta_batch` | Execute chained commands in one roundtrip (supports cross-frame `lesson ...; auto`, `wait 2s`, `eval`; fails fast on typos; forwards `stoppedAt`/`needsAgent`/`steps`) |
| `efekta_lesson` | Select, list, or start lessons and the final progress test (`target: "next" \| "list" \| "U1L1" \| "TEST" \| "resume" \| "close"`) |
| `efekta_dialogue` | Complete multi-turn AI avatar roleplays end to end (speech and tap turns) |
| `efekta_essay` | Auto-write and submit a 120+ word formal email/essay (dynamic recipient) and pass self-evaluation |
| `efekta_sequence` | Order tokens in tap-sequencing tasks (`tokens: "auto"` or sentence text) and wait for `Check` feedback |
| `efekta_solve` | Smart regular-lesson solvers: `auto`, `choice`, `gaps`, `sort`, `pair`, `order`, `sentence`, `speak` (blocked on Progress Tests; returns full `PageState`) |
| `efekta_click` | Click element by virtual ID (`opt-1`, `next-1`), CSS selector, text, or coordinates |
| `efekta_drag` | Drag word/card (`item-N`) to target slot/column (`slot-N`) |
| `efekta_type` | Type text into a blank input (`input-N`) |
| `efekta_wait` | Wait for `'video-end'`, `'next'`, `'unlocked'`, or duration (`'350'`, `'1500ms'`, `'2s'`) |
| `efekta_eval` | Query visible/shadow DOM elements by CSS selector |
| `efekta_speak` | Speak target phrase(s) via Voice Engine v3 without touching the OS microphone |
| `efekta_scroll` | Scroll page and inner lesson containers |
| `efekta_press` | Press special keyboard keys (`Enter`, `Escape`, `Tab`, `Space`, arrows) |
| `efekta_screenshot` | Capture a lossless `.png` screenshot of the Efekta tab |

---

## 🧠 Instant Decision Matrix for AI Agents

Always pass `--json -c` in CLI mode (MCP tools default to `compact: true`) and read `data.agentHint.exerciseType`:

| `exerciseType` | What You See in `agentHint` | 1-Roundtrip CLI Command | MCP Tool Equivalent |
| :--- | :--- | :--- | :--- |
| `course_overview` | Course dashboard (`/gap/ui/self-study`) | `efekta batch "lesson next; auto" --json -c` | `efekta_batch(commands="lesson next; auto")` |
| `passive_screen` / `video_stage` / `lesson_overview` | `canProceed: true` or `stage-N` | `efekta auto --json -c` *(or `efekta next --json -c`)* | `efekta_autopilot()` |
| `lesson_completed` | All steps passed | `efekta batch "lesson next; auto" --json -c` | `efekta_lesson(target="next")` |
| `multiple_choice` (Lesson) | `options: ["opt-1: ...", ...]` | `efekta batch "solve choice; next" --json -c` | `efekta_solve(strategy="choice")` |
| **`progress_test_choice` (Final Test)** | Graded single-shot exam question | `efekta batch "pick opt-X; next" --json -c` *(Analyze first!)* | `efekta_batch(commands="pick opt-X; next")` |
| `speaking_practice` | Pronunciation drill (Stages 1–5) | `efekta skip --json -c` | `efekta_solve(strategy="speak")` |
| `speaking_avatar` | Final avatar dialogue | `efekta batch "dialogue; next" --json -c` | `efekta_dialogue()` |
| `selection_gaps` | `[slot-N]` + drawer options | `efekta batch "solve gaps; next" --json -c` *(or `gaps w1, w2; next`)* | `efekta_solve(strategy="gaps")` |
| `fill_in_the_blanks` | `[input-N]` text blanks | `efekta batch "solve gaps; next" --json -c` *(or `gaps a1, a2; next`)* | `efekta_solve(strategy="gaps")` |
| `writing_essay` | 80–120+ word textarea | `efekta batch "essay; next" --json -c` | `efekta_essay(text="auto")` |
| `matching_pairs` | `slots` + `items` | `efekta batch "solve pair; next" --json -c` *(or `pair slot-1:item-2; next`)* | `efekta_solve(strategy="pair")` |
| `categorize_columns` | Category `slots` + `items` | `efekta batch "solve sort; next" --json -c` *(or `sort slot-1:item-1; next`)* | `efekta_solve(strategy="sort")` |
| `order_sentence` (tap sequence) | `ef-sequencing-tap-option-task` | `efekta batch "solve sentence; next" --json -c` *(or `sequence "<text>"; next`)* | `efekta_solve(strategy="sentence")` |
| `order_sentence` (token picker) | Shuffled words in `items` | `efekta batch "pick item-3,item-1; next" --json -c` | `efekta_batch(commands="pick ...; next")` |
| `order_dialogue` | Dialogue turns (`cdk-drag`) | `efekta batch "solve order; next" --json -c` *(or `drag item-2 item-1; next`)* | `efekta_solve(strategy="order")` |
| `human_verification_required` | Cloudflare Turnstile / reCAPTCHA | **STOP & ask user** to verify manually in browser | — |

See also: [docs/AGENT_GUIDE.md](docs/AGENT_GUIDE.md) · [AGENTS.md](AGENTS.md) · [CLAUDE.md](CLAUDE.md) · [skills/efekta-automation/SKILL.md](skills/efekta-automation/SKILL.md)

---

## ❓ FAQ & Troubleshooting

<details>
<summary><b>1. <code>efekta</code>: command not found</b></summary>

Your current shell hasn't loaded `~/.local/bin` into `PATH` yet.
- **Windows:** Close and reopen PowerShell (`install.ps1` adds `%USERPROFILE%\.local\bin` to your User PATH).
- **Linux & macOS (bash/zsh):** Run `export PATH="$HOME/.local/bin:$PATH"` and add it to `~/.bashrc` or `~/.zshrc`.
- **Fish shell:** Run `fish_add_path "$HOME/.local/bin"`.
</details>

<details>
<summary><b>2. "Browser extension: NOT CONNECTED"</b></summary>

Verify that:
1. The extension is loaded and enabled in `chrome://extensions`, `edge://extensions`, or `about:debugging`.
2. You have a tab open at `https://learn.better.efekta.com`.
3. Clicking the **Efekta AI Bridge** toolbar icon shows a green indicator (or click **"Reconnect to Daemon"**).
</details>

<details>
<summary><b>3. Do I need to start the daemon manually?</b></summary>

**No.** Any `efekta` command (including `efekta mcp`) auto-starts the background daemon on demand. Check status with `efekta daemon status` or stop it cleanly with `efekta daemon stop`.
</details>

<details>
<summary><b>4. Does it touch my real microphone?</b></summary>

**No.** Voice Engine v3 is one-shot armed exclusively during `speak`/`dialogue` commands and injects clean single-path Web Audio directly inside the tab. Your physical microphone stays untouched at all other times.
</details>

<details>
<summary><b>5. Can I use multiple browsers at once?</b></summary>

**Yes.** If Chrome, Edge, Firefox, or Zen are open simultaneously, the daemon automatically routes commands to whichever connected browser currently has an active `efekta.com` tab.
</details>

<details>
<summary><b>6. Port 8765 conflict, daemon logs & Windows quoting</b></summary>

- **Daemon startup log paths:** `~/.cache/efekta/daemon.log` (Linux), `~/Library/Caches/efekta/daemon.log` (macOS), `%LOCALAPPDATA%\efekta\daemon.log` (Windows).
- **Port `8765` conflict (Windows Hyper-V/WSL2):** Stop stale instances with `efekta daemon stop` and inspect the daemon log if another local service occupies `127.0.0.1:8765`.
- **Quoting in Windows `cmd.exe` vs PowerShell:** `cmd.exe` does not strip single quotes `'...'`; prefer double quotes such as `efekta batch "pick opt-1; next"`.
</details>

---

## 🛠️ Building From Source & Testing

Requirements: **Go 1.23+** and **Node.js 20+** (for extension syntax checks and JS unit tests).

```bash
git clone https://github.com/BlaWhi3929BD/efekta-cli.git
cd efekta-cli

# Run all JS extension tests (38 tests), manifest/syntax checks, go vet & go test -race
make test

# Build static binary (./bin/efekta) & install (~/.local/bin/efekta)
make build
make install

# Build cross-platform static release binaries (./dist/: Linux, macOS, Windows)
make release
```

---

## 📄 License

MIT License. See [LICENSE](LICENSE) for details.
