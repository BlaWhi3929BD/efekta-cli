# Security Policy

`efekta-cli` automates interactions with `learn.better.efekta.com` through a local loopback daemon and a Manifest V3 browser extension. Because the tool bridges local CLI/MCP processes with an authenticated browser tab, security boundaries focus on isolating local control, external audio fetches, and protected site frames.

## Supported Versions

| Version | Supported |
| :--- | :--- |
| `1.0.x` (starting with `v1.0.0-rc.1`) | Yes |
| Pre-`1.0.0` commits | No |

## Threat Model & Protections

### 1. Local Bridge Isolation (`127.0.0.1:8765`)

- **Loopback only:** The daemon binds strictly to `127.0.0.1` (`8765` by default, configurable via `EFEKTA_PORT` in range `1024..65535`). Note that the packaged MV3 extension connects to `127.0.0.1:8765` by default.
- **Per-session authentication token:** On startup, the daemon generates a 32-byte cryptographically random hex token, writes it to `session.token` (mode `0600` on Unix; path overridable via `EFEKTA_TOKEN_PATH`), and removes it on clean shutdown. Default token locations are:
  - Linux: `~/.cache/efekta/session.token` (or `session-<port>.token` for custom ports)
  - macOS: `~/Library/Caches/efekta/session.token`
  - Windows: `%LOCALAPPDATA%\efekta\session.token`
- **Token enforcement:** `POST /api/exec` and non-extension WebSocket connections to `/ws` (`Origin == ""`) must present the matching `X-Efekta-Token` header, verified in constant time.
- **DNS rebinding & CSRF guards:** All requests validate loopback `Host` headers (`127.0.0.1`, `localhost`, `::1`). `POST /api/exec` rejects requests carrying an `Origin` header, non-`none` `Sec-Fetch-Site`, or missing `X-Efekta-Client: efekta-cli`.
- **WebSocket origin allowlist:** `/ws` accepts only empty `Origin` (authenticated with `X-Efekta-Token`) or browser-extension origins (`chrome-extension://`, `moz-extension://`, `safari-web-extension://`).

### 2. SSRF-Hardened Audio Proxy & Resource Limits

- **IP pinning & private-range blocking:** The daemon's audio/TTS proxy validates resolved IPv4 and IPv6 addresses across connections and redirect hops, pinning public IPs and rejecting loopback, private, link-local, CGNAT, NAT64, 6to4, and Teredo ranges.
- **Bounded memory & concurrency:** TTS responses and caches enforce bounded limits (`maxTTSCacheBytes = 16 MiB`, up to 64 cached entries, max 4 concurrent TTS requests, per-request timeouts).

### 3. Browser Extension Hardening

- **Tightened CSP:** `extension/manifest.json` restricts extension pages with `script-src 'self'; object-src 'none'; connect-src 'self' ws://127.0.0.1:8765 http://127.0.0.1:8765 https://*.efekta.com https://*.ef.com https://*.efcdn.com`.
- **Scoped host permissions & frame injection:** Content scripts run only on `learn.better.efekta.com`, `study.better.efekta.com`, and subdomains; `injected.js` runs in `MAIN` world only on `study.better.efekta.com` and subdomains and is armed one-shot during `speak`/`dialogue`.
- **Auth & anti-bot isolation:** `*://catalyst-enter.better.efekta.com/*` is excluded from script injection. Cloudflare Turnstile, reCAPTCHA, and hCaptcha challenges are never bypassed or solved; they surface as `human_verification_required` so the user can complete verification directly in the browser.
- **Token redaction:** JWTs and token query parameters in reported URLs are redacted before leaving the extension or appearing in output.

### 4. Progress Test Safeguard

Formal Progress Tests are detected across frames (propagating the top-level tab URL into cross-origin player iframes) and tagged as `exerciseType: "progress_test_choice"`. On those screens, the engine blocks `auto`, all `solve *` strategies, `skip`, and `sequence auto`.

### 5. Local Machine Trust Boundary

Any process running under the same OS user account that can read `session.token` can control connected Efekta tabs via the daemon. Do not share `session.token` or expose port `8765` over a network interface or reverse proxy.

## Reporting a Vulnerability

Please **do not** open a public GitHub issue for suspected security vulnerabilities.

Report vulnerabilities privately using **GitHub Security Advisories** on this repository (`Security` -> `Advisories` -> `Report a vulnerability`), including:

1. Affected version (`efekta version --json`) and OS/browser.
2. Steps to reproduce or a minimal proof of concept.
3. Expected vs. actual security impact.

Please sanitize logs and reports before submitting: remove emails, cookies, JWTs, `session.token`, and personal lesson content.

## Out of Scope

- Vulnerabilities inside `efekta.com` or third-party sites themselves (report those directly to the site owner).
- Requests to bypass authentication, CAPTCHA, Turnstile, reCAPTCHA, hCaptcha, or Progress Test restrictions.
- Attacks requiring prior root/administrator access or full local OS user compromise (reading `0600` files owned by the user).
- Denial of service against your own local loopback daemon via authenticated local requests.
