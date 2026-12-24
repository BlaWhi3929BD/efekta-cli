# Efekta CLI & MCP Server (`efekta-cli`)

Cross-browser CLI and Model Context Protocol (MCP) server to automate English lessons on [learn.better.efekta.com](https://learn.better.efekta.com).

[![CI](https://img.shields.io/github/actions/workflow/status/BlaWhi3929BD/efekta-cli/ci.yml?branch=main&style=flat-square&label=CI)](https://github.com/BlaWhi3929BD/efekta-cli/actions/workflows/ci.yml)
[![Pre-release](https://img.shields.io/badge/Pre--release-v1.0.0--rc.1-f59e0b.svg?style=flat-square)](https://github.com/BlaWhi3929BD/efekta-cli/releases/tag/v1.0.0-rc.1)
[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg?style=flat-square)](LICENSE)
[![Go](https://img.shields.io/badge/Go-1.23+-00ADD8.svg?style=flat-square)](https://go.dev/)
[![Browsers](https://img.shields.io/badge/Browsers-Chrome%20%7C%20Edge%20%7C%20Brave%20%7C%20Firefox%20140%2B%20%7C%20Zen-52525b?style=flat-square)](#step-2-load-the-browser-extension-2-minutes)
[![MCP](https://img.shields.io/badge/MCP-Stdio%20Server-18181b.svg?style=flat-square)](#mcp-integration-for-ai-agents)

**English** | [Русский](README-RU.md) | [llms.txt](llms.txt)

## Quick Start in 3 Steps

### Step 1: Install `efekta`

#### Option A: Pre-built binaries (`v1.0.0-rc.1`, no Go required)

Download the binary for your platform from the [`v1.0.0-rc.1` pre-release](https://github.com/BlaWhi3929BD/efekta-cli/releases/tag/v1.0.0-rc.1) and verify its SHA-256 checksum against `SHA256SUMS`:

- **Linux (`x86_64`):** `efekta-linux-amd64` *(ARM64: `efekta-linux-arm64`)*
```bash
curl -fsSLO https://github.com/BlaWhi3929BD/efekta-cli/releases/download/v1.0.0-rc.1/efekta-linux-amd64
curl -fsSLO https://github.com/BlaWhi3929BD/efekta-cli/releases/download/v1.0.0-rc.1/SHA256SUMS
grep ' efekta-linux-amd64$' SHA256SUMS | sha256sum -c -
mkdir -p ~/.local/bin && install -m 755 efekta-linux-amd64 ~/.local/bin/efekta
```

- **macOS (`Apple Silicon`):** `efekta-darwin-arm64` *(Intel: `efekta-darwin-amd64`)*
```bash
curl -fsSLO https://github.com/BlaWhi3929BD/efekta-cli/releases/download/v1.0.0-rc.1/efekta-darwin-arm64
curl -fsSLO https://github.com/BlaWhi3929BD/efekta-cli/releases/download/v1.0.0-rc.1/SHA256SUMS
grep ' efekta-darwin-arm64$' SHA256SUMS | shasum -a 256 -c -
mkdir -p ~/.local/bin && install -m 755 efekta-darwin-arm64 ~/.local/bin/efekta
```

- **Windows (`x86_64`, PowerShell):** `efekta-windows-amd64.exe`
```powershell
New-Item -ItemType Directory -Force "$env:USERPROFILE\.local\bin" | Out-Null
Invoke-WebRequest -Uri "https://github.com/BlaWhi3929BD/efekta-cli/releases/download/v1.0.0-rc.1/efekta-windows-amd64.exe" -OutFile "efekta-windows-amd64.exe"
Invoke-WebRequest -Uri "https://github.com/BlaWhi3929BD/efekta-cli/releases/download/v1.0.0-rc.1/SHA256SUMS" -OutFile "SHA256SUMS"
$expected = (Select-String -Path SHA256SUMS -Pattern 'efekta-windows-amd64\.exe$').Line.Split()[0]
$actual = (Get-FileHash -Algorithm SHA256 .\efekta-windows-amd64.exe).Hash
if ($actual -ne $expected) { throw "SHA-256 mismatch: $actual != $expected" }
Move-Item -Force .\efekta-windows-amd64.exe "$env:USERPROFILE\.local\bin\efekta.exe"
```

<details>
<summary><b>Option B: Build from source (requires Go 1.23+)</b></summary>

Single external Go dependency: `github.com/gorilla/websocket v1.5.3`.

- **Windows (PowerShell):**
```powershell
git clone https://github.com/BlaWhi3929BD/efekta-cli.git
cd efekta-cli
powershell -ExecutionPolicy Bypass -File .\install.ps1
```
*If Go is not installed yet: `winget install GoLang.Go`, restart PowerShell so `PATH` updates, and re-run the installer.*

- **macOS (Apple Silicon & Intel):**
```bash
git clone https://github.com/BlaWhi3929BD/efekta-cli.git
cd efekta-cli
bash install.sh
```
*If Go is not installed yet: `brew install go`. Pass `--no-modify-path` to skip editing shell rc files, or set `VERSION=<ver>` to embed a version.*

- **Linux (Arch, Ubuntu, Debian, Fedora, openSUSE, etc.):**
```bash
git clone https://github.com/BlaWhi3929BD/efekta-cli.git
cd efekta-cli
bash install.sh
```
*Options: `bash install.sh --no-modify-path` (optional `VERSION` env var), or install via `make install` to `~/.local/bin/efekta`.*
</details>

### Step 2: Load the Browser Extension (2 minutes)

Works natively in **Chrome, Edge, Brave, Opera, Vivaldi, Firefox 140+, and Zen Browser** (zero-build modular MV3 extension with icons and a popup showing the live version plus an `efekta doctor` tip). Download a ready-made package from [`v1.0.0-rc.1`](https://github.com/BlaWhi3929BD/efekta-cli/releases/tag/v1.0.0-rc.1) (`efekta-extension-chrome-1.0.0-rc.1.zip` or `efekta-extension-firefox-1.0.0-rc.1.zip`), or use the `extension` folder from a cloned repo:

1. Open the extensions page in your browser:
   - **Chrome, Brave, Opera, Vivaldi:** `chrome://extensions`
   - **Microsoft Edge:** `edge://extensions`
   - **Firefox 140+, Zen:** `about:debugging#/runtime/this-firefox`
2. On Chromium browsers, enable **Developer mode**, click **Load unpacked**, and select the unzipped `efekta-extension-chrome-1.0.0-rc.1` folder (or `extension/` from the repo).
3. On Firefox 140+ / Zen, unzip `efekta-extension-firefox-1.0.0-rc.1.zip`, click **Load Temporary Add-on...**, and choose `manifest.json` (or `extension/manifest.json` from the repo). Temporary add-ons are removed when the browser restarts, so reload `manifest.json` after restarting.
4. Pin **Efekta AI Bridge** in your browser toolbar.
   - **Edge tip (Windows):** add `learn.better.efekta.com` to **Never put these sites to sleep** in `edge://settings/system` so active lessons are not suspended.

### Step 3: Start Learning

1. Open [learn.better.efekta.com](https://learn.better.efekta.com) and sign in.
2. In your terminal:
```bash
# Verify daemon, token, extension link, and browser tab
efekta doctor --json

# Inspect the current screen in compact JSON
efekta status --json -c

# Run full autonomous autopilot (cards, videos, exercises, dialogues & essays)
efekta auto
```

The local background daemon on `127.0.0.1:8765` starts automatically on demand.

## Everyday Commands

| Goal | Command |
| :--- | :--- |
| Full autopilot (regular-lesson solvers, `> 50%` Step Planner, avatar dialogues, essays) | `efekta auto` |
| Humanized autopilot (`fast` / `normal` / `slow` pacing, chains chunks until lesson end) | `efekta auto --humanize` / `--humanize=slow` |
| Launch a specific lesson and run autopilot across frames | `efekta batch "lesson U2L3; auto"` |
| Find and start the next incomplete lesson | `efekta lesson next` |
| List all units, lessons, and completion status | `efekta lesson list` |
| Jump to a specific lesson or the Final Progress Test | `efekta lesson U2L3` / `efekta lesson TEST` |
| Fast-forward reading cards, videos, and summaries | `efekta next` |
| Skip an optional pronunciation drill in one command | `efekta skip` |
| Run a specific regular-lesson solver (`auto\|choice\|gaps\|sort\|pair\|order\|sentence\|speak`) | `efekta solve auto` |
| Complete an AI video avatar roleplay | `efekta dialogue` |
| Auto-write and submit a formal email/essay (120+ words, dynamic recipient) | `efekta essay` |
| Run environment & connectivity diagnostics | `efekta doctor [--json]` |
| Configure MCP clients (`auto`, `claude-desktop`, `claude-code`, `codex`, `cursor`, `windsurf`, `vscode`, `gemini-cli`, `zed`, `opencode`, `antigravity`) | `efekta setup auto [--dry-run]` |
| Print the embedded agent skill guide (`guide` alias) | `efekta skill` / `efekta guide` |
| Print CLI/daemon build version | `efekta version [--json]` |
| Generate shell completions (`bash`, `zsh`, `fish`, `powershell`) | `efekta completion fish` |
| Check daemon and browser connection status | `efekta daemon status` |
| Capture a lossless PNG screenshot of the lesson tab | `efekta screen -o screenshot.png` |

> **CLI flags:** Pass `--json -c` (`--compact`) for compact machine-readable JSON that strips raw coordinate dumps. Pass `--humanize[=fast|normal|slow]` with `auto` for realistic pacing. Pass `--` to stop flag parsing when typing flag-like text (e.g., `efekta type input-1 -- -c`).

## Measured Payload Benchmark (`make bench`)

Measured by `node scripts/bench_tokens.js` (`make bench`). Estimator: `Math.ceil(utf8Bytes / 4)`. Recursive strip of `"elements"` (matches `pkg/protocol.CompactResponse`).

| Screen Fixture | Full Payload | Compact (`--json -c`) | Byte Reduction | Token Reduction |
| :--- | :--- | :--- | :--- | :--- |
| `multiple_choice` (16 els) | `4,367 B` (~1,092 tok) | `1,444 B` (~361 tok) | `-66.9%` | `-66.9%` |
| `selection_gaps` (22 els) | `5,066 B` (~1,267 tok) | `1,221 B` (~306 tok) | `-75.9%` | `-75.8%` |
| `fill_in_the_blanks` (20 els) | `4,631 B` (~1,158 tok) | `1,248 B` (~312 tok) | `-73.1%` | `-73.1%` |
| **TOTAL (58 els)** | **`14,064 B` (~3,517 tok)** | **`3,913 B` (~979 tok)** | **`-72.2%`** | **`-72.2%`** |

## Architecture

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="assets/architecture-dark.svg">
  <source media="(prefers-color-scheme: light)" srcset="assets/architecture-light.svg">
  <img alt="Efekta CLI four-stage local bridge architecture" src="assets/architecture-light.svg" width="100%">
</picture>

<details>
<summary>Repository directory layout</summary>

```text
efekta-cli/
├── cmd/efekta/           # CLI (doctor, setup, skill, version, completion) & daemon launcher
├── pkg/
│   ├── daemon/           # Loopback HTTP/WS bridge (127.0.0.1:8765) & SSRF-hardened TTS proxy
│   ├── mcp/              # Zero-dep MCP JSON-RPC 2.0 stdio server (18 annotated tools)
│   ├── protocol/         # Shared schema, CompactResponse & quote-aware batch parser
│   └── version/          # Build version metadata injected via ldflags
├── skills/               # Embedded SKILL.md (skills/embed.go -> efekta skill / guide)
├── scripts/              # bench_tokens.js (compact vs. full JSON benchmark)
└── extension/            # Zero-build modular MV3 extension (Chrome/Edge/Brave/Firefox 140+/Zen)
    ├── manifest.json     # Tightened MV3 manifest (object-src 'none', scoped connect-src)
    ├── background.js     # Cross-frame router, MV3 keepalive & audio fetch proxy
    ├── injected.js       # MAIN-world Voice Engine (one-shot Web Audio mic injector)
    ├── content.js        # Serialized command router & batch execution entrypoint
    ├── icons/            # icon16.png, icon48.png, icon128.png
    ├── scripts/build.js  # Packager for Chrome & Firefox extension ZIPs
    ├── tests/            # 53 JS unit tests (extension.test.js)
    └── content/          # core, dom, inspector, actions, voice, solvers, dialogue, autopilot, lesson
```

</details>

## Progress Test Safeguard, Step Planner & Security

- **Cross-frame Progress Test protection ("Take the final test"):** Every question on the Progress Test is an unrepeatable formal assessment (minimum 70% required). The extension propagates the top-level tab URL across cross-origin player iframes, labels Progress Tests as `exerciseType: "progress_test_choice"`, and blocks `auto`, all `solve *` strategies, `skip`, and `sequence auto`, requiring deliberate answers via `efekta batch "pick opt-X; next"`.
- **Smart `> 50%` Step Activity Planner (regular lessons):** Tracks `act-1..act-N` completion pills. Once `> 50%` of activities reach `100%`, `auto` jumps straight to `Step summary`; if `"Step not passed"` appears, it returns to incomplete activities or speaks drills via the built-in Voice Engine when needed for the threshold.
- **Auth & anti-bot isolation:** `catalyst-enter`, Cloudflare Turnstile, reCAPTCHA, and hCaptcha frames are excluded from script injection and reported as `human_verification_required`. JWT/token query parameters are automatically redacted.
- **Hardened local bridge:** Listens strictly on `127.0.0.1:8765` (overridable via `EFEKTA_PORT` in `1024..65535`; note the MV3 extension connects to `8765`). Generates a 32-byte random `X-Efekta-Token` (`0600` on Unix; path overridable via `EFEKTA_TOKEN_PATH`) required on `POST /api/exec` and non-extension `/ws` (`Origin == ""`). Validates `Host`, `Origin`, `Sec-Fetch-Site`, and `X-Efekta-Client`; pins public IPv4/IPv6 addresses against SSRF; bounds TTS cache/concurrency limits; and tightens extension CSP (`object-src 'none'`, scoped `connect-src`).

## MCP Integration for AI Agents

Run `efekta setup auto` (or target a specific client with `--dry-run` to preview), or add the stdio server manually for **Claude Desktop, Cursor, Windsurf, Antigravity**, and other MCP clients:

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
> **Protocol & annotations:** Zero-dependency JSON-RPC 2.0 over stdio supporting versions `2025-11-25`, `2025-06-18`, `2025-03-26`, and `2024-11-05`, with `serverInfo.version` from `pkg/version`. Tools carry `readOnlyHint`, `destructiveHint`, and `openWorldHint` (`readOnlyHint: true` on `efekta_status`, `efekta_eval`, `efekta_screenshot`, `efekta_wait`; `destructiveHint: true` on `efekta_essay`). On Windows, restart the MCP client after `install.ps1` or set `"command"` to `"C:\\Users\\<YourName>\\.local\\bin\\efekta.exe"`.

<details>
<summary>All 18 MCP tools (<code>efekta_*</code>)</summary>

| MCP Tool | Description |
| :--- | :--- |
| `efekta_autopilot` | Full autonomous progression across reading/video cards, `> 50%` Step Planner, drills, dialogues, essays, and regular-lesson solvers |
| `efekta_status` | Read-only inspection of `exerciseType`, `agentHint`, `prompt`, `[input-N]`/`[slot-N]`, `video`, `activities`, `canProceed` |
| `efekta_next` | Fast-forward consecutive passive/video/reading/summary screens until the next interactive exercise |
| `efekta_batch` | Execute chained commands in one roundtrip (supports cross-frame `lesson ...; auto`, `wait 2s`, `eval`; fails fast on typos; forwards `stoppedAt`/`needsAgent`/`steps`) |
| `efekta_lesson` | Select, list, or start lessons and the final progress test (`target: "next" \| "list" \| "U1L1" \| "TEST" \| "resume" \| "close"`) |
| `efekta_dialogue` | Complete multi-turn AI avatar roleplays end to end (speech and tap turns) |
| `efekta_essay` | Auto-write and submit a 120+ word formal email/essay (dynamic recipient; `destructiveHint: true`) |
| `efekta_sequence` | Order tokens in tap-sequencing tasks (`tokens: "auto"` or sentence text) and wait for `Check` feedback |
| `efekta_solve` | Smart regular-lesson solvers: `auto`, `choice`, `gaps`, `sort`, `pair`, `order`, `sentence`, `speak` (blocked on Progress Tests; returns full `PageState`) |
| `efekta_click` | Click element by virtual ID (`opt-1`, `next-1`), CSS selector, text, or coordinates |
| `efekta_drag` | Drag word/card (`item-N`) to target slot/column (`slot-N`) |
| `efekta_type` | Type text into a blank input (`input-N`) |
| `efekta_wait` | Read-only wait for `'video-end'`, `'next'`, `'unlocked'`, or duration (`'350'`, `'1500ms'`, `'2s'`) |
| `efekta_eval` | Read-only query of visible/shadow DOM elements by CSS selector |
| `efekta_speak` | Speak target phrase(s) via the built-in Voice Engine without touching the OS microphone |
| `efekta_scroll` | Scroll page and inner lesson containers |
| `efekta_press` | Press special keyboard keys (`Enter`, `Escape`, `Tab`, `Space`, arrows) |
| `efekta_screenshot` | Read-only capture of a lossless `.png` screenshot of the Efekta tab |

</details>

<details>
<summary>Instant Decision Matrix for AI Agents (<code>data.agentHint.exerciseType</code>)</summary>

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

</details>

Agent docs: [docs/AGENT_GUIDE.md](docs/AGENT_GUIDE.md) · [AGENTS.md](AGENTS.md) · [CLAUDE.md](CLAUDE.md) · [skills/efekta-automation/SKILL.md](skills/efekta-automation/SKILL.md) · [llms.txt](llms.txt)

## FAQ & Troubleshooting

<details>
<summary><b>1. <code>efekta</code>: command not found</b></summary>

Your current shell has not loaded `~/.local/bin` into `PATH` yet.
- **Windows:** close and reopen PowerShell (`install.ps1` adds `%USERPROFILE%\.local\bin` to your User PATH).
- **Linux & macOS (bash/zsh):** run `export PATH="$HOME/.local/bin:$PATH"` and add it to `~/.bashrc` or `~/.zshrc`.
- **Fish:** run `fish_add_path "$HOME/.local/bin"`.
</details>

<details>
<summary><b>2. "Browser extension: NOT CONNECTED"</b></summary>

Run `efekta doctor --json` and verify that:
1. The extension is loaded and enabled in `chrome://extensions`, `edge://extensions`, or `about:debugging`.
2. You have a tab open at `https://learn.better.efekta.com`.
3. Clicking the **Efekta AI Bridge** toolbar icon shows a green indicator (or click **Reconnect to Daemon**).
</details>

<details>
<summary><b>3. Do I need to start the daemon manually?</b></summary>

No. Any `efekta` command (including `efekta mcp`) auto-starts the background daemon on demand. Check status with `efekta daemon status` or stop it cleanly with `efekta daemon stop`.
</details>

<details>
<summary><b>4. Does it touch my real microphone?</b></summary>

No. The built-in Voice Engine is one-shot armed exclusively during `speak`/`dialogue` commands and injects clean single-path Web Audio directly inside the tab. Your physical microphone stays untouched at all other times.
</details>

<details>
<summary><b>5. Can I use multiple browsers at once?</b></summary>

Yes. If Chrome, Edge, Firefox, or Zen are open simultaneously, the daemon routes commands to whichever connected browser currently has an active `efekta.com` tab.
</details>

<details>
<summary><b>6. Port 8765 conflict, custom port/token, logs & Windows quoting</b></summary>

- **Daemon log paths:** `~/.cache/efekta/daemon.log` (Linux), `~/Library/Caches/efekta/daemon.log` (macOS), `%LOCALAPPDATA%\efekta\daemon.log` (Windows).
- **Port `8765` conflict:** stop stale instances with `efekta daemon stop`, inspect the daemon log, or run the daemon on another port via `EFEKTA_PORT` (`1024..65535`; note the MV3 extension connects to `8765` by default). Use `EFEKTA_TOKEN_PATH` to override the `session.token` location.
- **Quoting in Windows `cmd.exe` vs PowerShell:** `cmd.exe` does not strip single quotes `'...'`; prefer double quotes such as `efekta batch "pick opt-1; next"`.
</details>

## Building From Source & Testing

Requirements: **Go 1.23+** and **Node.js 20+** (for extension syntax checks, 53 JS tests, packaging, and benchmark).

```bash
git clone https://github.com/BlaWhi3929BD/efekta-cli.git
cd efekta-cli

# Manifest validation, node -c syntax checks, 53 JS tests, go vet & go test -race
make test

# Measure compact vs. full JSON payload size
make bench

# Build static binary (./bin/efekta) & install (~/.local/bin/efekta)
make build
make install

# Build cross-platform binaries (./dist/: Linux, macOS, Windows), extension ZIPs & SHA256SUMS
make release VERSION=1.0.0-rc.1
node extension/scripts/build.js --target chrome --version 1.0.0 --out dist/ext-chrome
node extension/scripts/build.js --target firefox --version 1.0.0 --out dist/ext-firefox
```

## Contributing, Security & License

[CONTRIBUTING.md](CONTRIBUTING.md) · [SECURITY.md](SECURITY.md) · [CHANGELOG.md](CHANGELOG.md) · [llms.txt](llms.txt) · [LICENSE](LICENSE) (MIT)
