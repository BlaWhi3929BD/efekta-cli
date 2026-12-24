# Changelog

All notable changes to `efekta-cli` will be documented in this file.

The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

## [1.0.0-rc.1] - 2026-12-24

First SemVer release candidate (`v1.0.0` series), resetting earlier internal prototype version labels.

### Added

- **CLI commands:**
  - `efekta version [--json]` reporting build version from `pkg/version`.
  - `efekta doctor [--json]` for diagnosing daemon connectivity, session token, extension link, and environment setup.
  - `efekta setup [auto|claude-desktop|claude-code|codex|cursor|windsurf|vscode|gemini-cli|zed|opencode|antigravity] [--dry-run]` to configure MCP clients automatically.
  - `efekta skill` (and `efekta guide` alias) printing the embedded `skills/efekta-automation/SKILL.md` guide.
  - `efekta completion bash|zsh|fish|powershell` shell completion generators.
- **MCP server (`pkg/mcp/mcp.go`):** Zero-dependency JSON-RPC 2.0 stdio server with protocol version negotiation (`2025-11-25`, `2025-06-18`, `2025-03-26`, `2024-11-05`), `serverInfo.version` from `pkg/version`, and 18 `efekta_*` tools carrying `readOnlyHint`, `destructiveHint`, and `openWorldHint` annotations (`readOnlyHint: true` on `efekta_status`, `efekta_eval`, `efekta_screenshot`, `efekta_wait`; `destructiveHint: true` on `efekta_essay`).
- **Extension icons & packaging:** Added `extension/icons/icon16.png`, `icon48.png`, and `icon128.png`, plus `extension/scripts/build.js` to produce `efekta-extension-chrome-<ver>.zip` and `efekta-extension-firefox-<ver>.zip` packages.
- **Extension popup:** Dynamic version display sourced from the manifest and an `efekta doctor` troubleshooting tip.
- **Install script options:** Added `--no-modify-path` flag and optional `VERSION` environment variable handling in `install.sh`.
- **Token payload benchmark:** Added `scripts/bench_tokens.js` (`make bench`) measuring compact vs. full JSON payloads (`-66.9%` to `-75.9%` bytes, `-72.2%` total across representative screens).
- **Repository documentation & templates:** Added `SECURITY.md`, `CONTRIBUTING.md`, `CHANGELOG.md`, `llms.txt`, and GitHub Issue Forms (`bug_report.yml`, `feature_request.yml`).
- **Tests:** Expanded JS extension test suite (`extension/tests/extension.test.js`) to 53 tests, alongside manifest validation, `node -c` syntax checks (including `extension/scripts/*.js` and `scripts/*.js`), `gofmt`, `go vet`, and `go test -race`.

### Changed

- Standardized versioning on `v1.0.0-rc.1` across CLI, daemon, MCP `serverInfo`, extension manifest (`1.0.0`), and documentation, replacing legacy internal labels.
- Updated `README.md`, `README-RU.md`, `AGENTS.md`, `CLAUDE.md`, `docs/AGENT_GUIDE.md`, `skills/efekta-automation/SKILL.md`, and architecture SVGs with measured benchmark figures, new CLI/MCP features, and tightened security documentation.

### Security

- Required a 32-byte random per-session `X-Efekta-Token` (file mode `0600` on Unix; configurable via `EFEKTA_TOKEN_PATH`) on `POST /api/exec` and non-extension `/ws` connections (`Origin == ""`), compared in constant time.
- Configurable loopback daemon port via `EFEKTA_PORT` (`1024..65535`; default `127.0.0.1:8765`), preserving `Host`, `Origin`, `Sec-Fetch-Site`, and `X-Efekta-Client` checks against DNS rebinding and CSRF.
- Hardened the audio/TTS proxy with public IPv4/IPv6 validation, IP pinning across redirects, blocking of private/link-local/CGNAT/NAT64/6to4/Teredo ranges, and bounded cache/concurrency limits (`16 MiB`, 64 entries, 4 concurrent requests).
- Tightened `extension/manifest.json` CSP with `object-src 'none'` and scoped `connect-src`.
- Maintained cross-frame Progress Test protection (`progress_test_choice`), exclusion of `catalyst-enter` and Turnstile/reCAPTCHA/hCaptcha (`human_verification_required`), and JWT/token URL redaction.

[Unreleased]: https://github.com/BlaWhi3929BD/efekta-cli/compare/v1.0.0-rc.1...HEAD
[1.0.0-rc.1]: https://github.com/BlaWhi3929BD/efekta-cli/releases/tag/v1.0.0-rc.1
