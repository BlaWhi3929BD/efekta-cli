# Efekta CLI & MCP Server (`efekta-cli`)

Cross-browser CLI and Model Context Protocol (MCP) server to automate English lessons on [learn.better.efekta.com](https://learn.better.efekta.com).

[![CI](https://img.shields.io/github/actions/workflow/status/BlaWhi3929BD/efekta-cli/ci.yml?branch=main&style=flat-square&label=CI)](https://github.com/BlaWhi3929BD/efekta-cli/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg?style=flat-square)](LICENSE)
[![Go](https://img.shields.io/badge/Go-1.23+-00ADD8.svg?style=flat-square)](https://go.dev/)
[![Browsers](https://img.shields.io/badge/Browsers-Chrome%20%7C%20Edge%20%7C%20Brave%20%7C%20Firefox%20140%2B%20%7C%20Zen-52525b?style=flat-square)](#step-2-load-the-browser-extension-2-minutes)
[![MCP](https://img.shields.io/badge/MCP-Stdio%20Server-18181b.svg?style=flat-square)](#mcp-integration-for-ai-agents)

**English** | [Русский](README-RU.md)

## Quick Start in 3 Steps

### Step 1: Install `efekta`

Requires **Go 1.23+** to build from source. Automated pre-built binaries and `SHA256SUMS` are configured in [`.github/workflows/release.yml`](.github/workflows/release.yml) and will appear under GitHub Releases once a `v*` tag is published; no release tag is published yet.

#### Windows (PowerShell)
```powershell
git clone https://github.com/BlaWhi3929BD/efekta-cli.git
cd efekta-cli
powershell -ExecutionPolicy Bypass -File .\install.ps1
```
*If Go is not installed yet: `winget install GoLang.Go`, then restart PowerShell so `PATH` updates and re-run the installer.*

#### macOS (Apple Silicon & Intel)
```bash
git clone https://github.com/BlaWhi3929BD/efekta-cli.git
cd efekta-cli
bash install.sh
```
*If Go is not installed yet: `brew install go`.*

#### Linux (Arch, Ubuntu, Debian, Fedora, openSUSE, etc.)
```bash
git clone https://github.com/BlaWhi3929BD/efekta-cli.git
cd efekta-cli
bash install.sh
```
*Or build and install via `make`:* `make install` *(copies the static binary to `~/.local/bin/efekta`).*

### Step 2: Load the Browser Extension (2 minutes)

Works natively in **Chrome, Edge, Brave, Opera, Vivaldi, Firefox 140+, and Zen Browser** (zero build step, modular MV3 extension):

1. Open the extensions page in your browser:
   - **Chrome, Brave, Opera, Vivaldi:** `chrome://extensions`
   - **Microsoft Edge:** `edge://extensions`
   - **Firefox 140+, Zen:** `about:debugging#/runtime/this-firefox`
2. On Chromium browsers, enable **Developer mode**, click **Load unpacked**, and select the `extension` folder inside this repository (e.g., `C:\Users\<YourName>\efekta-cli\extension` or `~/efekta-cli/extension`).
3. On Firefox 140+ / Zen, click **Load Temporary Add-on...** and choose `extension/manifest.json`. Temporary add-ons are removed when the browser restarts, so reload `extension/manifest.json` after restarting.
4. Pin **Efekta AI Bridge** in your browser toolbar.
   - **Edge tip (Windows):** add `learn.better.efekta.com` to **Never put these sites to sleep** in `edge://settings/system` so active lessons are not suspended.

### Step 3: Start Learning

1. Open [learn.better.efekta.com](https://learn.better.efekta.com) and sign in.
2. In your terminal:
```bash
# Check connection and inspect the current screen
efekta status

# Run full autonomous autopilot (cards, videos, exercises, dialogues & essays)
efekta auto

# Find and launch the next incomplete lesson automatically
efekta lesson next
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
| Check daemon and browser connection status | `efekta daemon status` |
| Capture a lossless PNG screenshot of the lesson tab | `efekta screen -o screenshot.png` |

> **CLI flags:** Pass `--json -c` (`--compact`) for compact machine-readable JSON that omits raw coordinate dumps and keeps AI-agent payloads small. Pass `--humanize[=fast|normal|slow]` with `auto` for realistic reading, typing, click, and video pacing. Pass `--` to stop flag parsing when typing flag-like text (e.g., `efekta type input-1 -- -c`).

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
├── cmd/efekta/           # Cross-platform CLI (Linux, macOS, Windows) & auto-daemon launcher
├── pkg/
│   ├── daemon/           # Local HTTP/WebSocket bridge (127.0.0.1:8765) & IPv4/gTTS audio proxy
│   ├── mcp/              # Native Model Context Protocol (MCP) JSON-RPC 2.0 stdio server
│   └── protocol/         # Shared command/response schema & quote-aware batch parser
└── extension/            # Zero-build modular MV3 extension (Chrome/Edge/Brave/Firefox 140+/Zen)
    ├── manifest.json     # MV3 manifest
    ├── background.js     # Cross-frame router, MV3 keepalive & audio fetch proxy
    ├── injected.js       # MAIN-world Voice Engine v3 (one-shot Web Audio mic injector)
    ├── content.js        # Serialized command router & batch execution entrypoint
    └── content/          # Isolated-world modules:
                          #   core.js, dom.js, inspector.js, actions.js, voice.js,
                          #   solvers.js, dialogue.js, autopilot.js, lesson.js
```

</details>

## Progress Test Safeguard, Step Planner & Security

- **Cross-frame Progress Test protection ("Take the final test"):** Every question on the Progress Test is an unrepeatable formal assessment (minimum 70% required). The extension propagates the top-level tab URL across cross-origin player iframes, labels Progress Tests as `exerciseType: "progress_test_choice"`, and blocks `auto`, all `solve *` strategies, `skip`, and `sequence auto`, requiring deliberate answers via `efekta batch "pick opt-X; next"`.
- **Smart `> 50%` Step Activity Planner (regular lessons):** Tracks `act-1..act-N` completion pills. Once `> 50%` of activities reach `100%`, `auto` jumps straight to `Step summary`; if `"Step not passed"` appears, it returns to incomplete activities or speaks drills via Voice Engine v3 when needed for the threshold.
- **Auth & anti-bot isolation:** `catalyst-enter`, Cloudflare Turnstile, reCAPTCHA, and hCaptcha frames are excluded from script injection and reported as `human_verification_required`. JWT/token query parameters are automatically redacted.
- **Hardened local bridge:** The Go daemon listens strictly on `127.0.0.1:8765`, validates `Host` (DNS rebinding), `Origin` / `Sec-Fetch-Site` / `X-Efekta-Client` (CSRF), pins public IPv4/IPv6 addresses against SSRF (including NAT64, 6to4, Teredo, CGNAT, and redirect hops), and enforces bounded TTS/cache memory limits.

## MCP Integration for AI Agents

`efekta` includes a native **Model Context Protocol (MCP)** stdio server for **Claude Desktop, Cursor, Windsurf, Antigravity**, and other MCP clients:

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
> **Windows note:** If your MCP client was already running during `install.ps1`, restart it completely so it picks up `PATH`, or set `"command"` to `"C:\\Users\\<YourName>\\.local\\bin\\efekta.exe"`.

<details>
<summary>All 18 MCP tools (<code>efekta_*</code>)</summary>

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

Agent docs: [docs/AGENT_GUIDE.md](docs/AGENT_GUIDE.md) · [AGENTS.md](AGENTS.md) · [CLAUDE.md](CLAUDE.md) · [skills/efekta-automation/SKILL.md](skills/efekta-automation/SKILL.md)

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

Verify that:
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

No. Voice Engine v3 is one-shot armed exclusively during `speak`/`dialogue` commands and injects clean single-path Web Audio directly inside the tab. Your physical microphone stays untouched at all other times.
</details>

<details>
<summary><b>5. Can I use multiple browsers at once?</b></summary>

Yes. If Chrome, Edge, Firefox, or Zen are open simultaneously, the daemon routes commands to whichever connected browser currently has an active `efekta.com` tab.
</details>

<details>
<summary><b>6. Port 8765 conflict, daemon logs & Windows quoting</b></summary>

- **Daemon log paths:** `~/.cache/efekta/daemon.log` (Linux), `~/Library/Caches/efekta/daemon.log` (macOS), `%LOCALAPPDATA%\efekta\daemon.log` (Windows).
- **Port `8765` conflict (Windows Hyper-V/WSL2):** stop stale instances with `efekta daemon stop` and inspect the daemon log if another local service occupies `127.0.0.1:8765`.
- **Quoting in Windows `cmd.exe` vs PowerShell:** `cmd.exe` does not strip single quotes `'...'`; prefer double quotes such as `efekta batch "pick opt-1; next"`.
</details>

## Building From Source & Testing

Requirements: **Go 1.23+** and **Node.js 20+** (for extension syntax checks and JS unit tests).

```bash
git clone https://github.com/BlaWhi3929BD/efekta-cli.git
cd efekta-cli

# Run JS extension unit tests, manifest/syntax checks, go vet & go test -race
make test

# Build static binary (./bin/efekta) & install (~/.local/bin/efekta)
make build
make install

# Build cross-platform static release binaries (./dist/: Linux, macOS, Windows)
make release
```

## License

MIT License. See [LICENSE](LICENSE) for details.
