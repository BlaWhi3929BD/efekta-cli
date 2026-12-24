# Contributing to `efekta-cli`

Contributions that improve reliability, browser compatibility, documentation, and test coverage are welcome.

## Prerequisites

- **Go 1.23+** (only external dependency: `github.com/gorilla/websocket v1.5.3`; do not add new Go dependencies without prior discussion)
- **Node.js 20+** (for extension manifest validation, syntax checks, unit tests, packaging, and token benchmark)
- **Chrome, Edge, Brave, Firefox 140+, or Zen** (for manual extension verification)

## Local Setup & Verification

```bash
git clone https://github.com/BlaWhi3929BD/efekta-cli.git
cd efekta-cli
```

Before opening a pull request, run:

```bash
gofmt -l ./cmd ./pkg   # Must print no files
make test              # Manifest JSON check, node -c syntax checks, 53 JS tests, go vet, go test -race
make bench             # Optional: verify compact-vs-full JSON token benchmark
make build             # Build static binary to ./bin/efekta
```

To test cross-platform builds or extension packaging:

```bash
make release           # Build static binaries in ./dist/
node extension/scripts/build.js --target chrome --version 1.0.0
node extension/scripts/build.js --target firefox --version 1.0.0
```

## Pull Request Guidelines

1. **Keep changes focused:** One logical fix or feature per PR. Avoid mixing unrelated refactors with behavior changes.
2. **Preserve zero-bloat dependencies:** The Go module uses only `github.com/gorilla/websocket v1.5.3`, and the MCP server uses zero external dependencies.
3. **Add tests for behavior changes:** Add Go tests (`*_test.go`) or JS tests (`extension/tests/extension.test.js`) covering bugs fixed or features added.
4. **Keep EN/RU docs in sync:** If you update user-facing docs in `README.md`, update `README-RU.md` to match. If you update `skills/efekta-automation/SKILL.md`, remember it is embedded into the binary via `skills/embed.go`.
5. **Respect security boundaries:** Do not weaken `Host`/`Origin`/`Sec-Fetch-Site`/`X-Efekta-Token` checks, SSRF protections, or CSP rules in `extension/manifest.json`.
6. **Sanitize fixtures and logs:** Never commit personal emails, JWTs, cookies, session tokens, or real account identifiers.

## Strictly Prohibited Changes

Pull requests will be rejected if they attempt to:

- Disable, bypass, or weaken the **Progress Test guard** (`auto`, `solve *`, `skip`, `sequence auto` must stay blocked on `progress_test_choice`).
- Bypass, solve, wait out, or automate **CAPTCHA / anti-bot challenges** (Cloudflare Turnstile, reCAPTCHA, hCaptcha).
- Remove `*://catalyst-enter.better.efekta.com/*` from `exclude_matches` or inject scripts into auth/anti-bot frames.
- Send user credentials, cookies, or session tokens to external hosts.

## Reporting Bugs & Requesting Features

Use the GitHub Issue Forms in `.github/ISSUE_TEMPLATE/`:

- Bug report: attach `efekta version --json`, `efekta doctor --json`, and sanitized `efekta status --json -c` (strip emails, JWTs, and `session.token`).
- Feature request: describe the lesson screen/workflow or CLI/MCP improvement and why existing commands do not cover it.

For security issues, follow [SECURITY.md](SECURITY.md) instead of opening a public issue.
