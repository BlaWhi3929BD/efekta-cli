# CLAUDE.md — Efekta Turbo Playbook for Claude Code

Use `efekta` v1.0 to complete English lessons on `learn.better.efekta.com` in **1 command per session/screen**.

## 5 Golden Rules
1. **Let the program do the work first (`efekta auto`):** `efekta auto --json -c` autonomously unlocks video/reading cards, runs the `>50%` Step Activity Planner (skipping straight to `Step summary` once `>50%` pass, or speaking drills if needed), conducts avatar dialogues, writes essays (with dynamic recipient extraction), and solves ALL regular-lesson exercises (`multiple_choice`, `selection_gaps`, `categorize_columns` incl. distractors, `matching_pairs`, `order_dialogue`, `order_sentence`, and `Verb | Noun` tables incl. ~90 irregular B1–C1 pairs). It stops only on Progress Tests (`progress_test_choice`), CAPTCHA (`human_verification_required`), `lesson_completed`, or rare free-text blanks.
2. **ALWAYS end manual exercise batches with `; next` (or `; auto`):** Fast-forwards through reading cards, `"Correct answers"` review screens, self-evaluations, `"Step passed!"` summaries, and Lesson Overviews in a single roundtrip. Batches fail fast on unknown commands/typos, reset DOM snapshots on navigation, forward `stoppedAt`/`needsAgent`/`steps`, and support cross-frame `lesson` in any position (`batch "lesson U2L1; auto"`).
3. **ALWAYS pass `--json -c` (Compact Mode):** Strips the verbose `elements` coordinate array (cutting payload size by 66.9%–75.9%, `-72.2%` total in `make bench`) and highlights `data.agentHint` (`exerciseType` incl. `course_overview`/`lesson_completed`, `actionTemplate`, `slots`, `items`, `options`, `inputs`, `activities`). Standalone `solve *` also returns full `PageState`. Use `--` before literal flag-like text (`efekta type input-1 -- -c`).
4. **Skip multi-phrase pronunciation drills in 1 command:** Run `efekta skip --json -c` to skip all phrases in a pronunciation drill and advance (blocked on Progress Tests).
5. **PROGRESS TEST MANDATE ("Take the final test") & ANTI-BOT GUARD — ZERO TRIAL-AND-ERROR:**
   - **NEVER use `auto`, `solve *`, `skip`, or `sequence auto` on formal Progress Tests.** Every exam question is single-shot and counts toward the 70% certificate threshold.
   - The engine detects Progress Tests across frames (propagating top-tab URL into player iframes), tags them as `exerciseType: "progress_test_choice"`, and blocks `auto`, all `solve *`, `skip`, and `sequence auto`. Always analyze the question grammatically and submit safely with `efekta batch "pick opt-X; next" --json -c`.
   - Never bypass `human_verification_required` (Cloudflare Turnstile / reCAPTCHA): report to the user and pause.

## 1-Look Decision Table

| `agentHint.exerciseType` | Command to Run Immediately |
| :--- | :--- |
| `course_overview` | `efekta batch "lesson next; auto" --json -c` |
| `passive_screen` / `video_stage` / `lesson_overview` | `efekta auto --json -c` *(or `efekta next --json -c`)* |
| `lesson_completed` | `efekta batch "lesson next; auto" --json -c` |
| `multiple_choice` (regular lesson) | `efekta batch "solve choice; next" --json -c` *(or `pick opt-X; next`)* |
| **`progress_test_choice` (Final Test)** | `efekta batch "pick opt-X; next" --json -c` *(Analyze carefully first!)* |
| `matching_pairs` | `efekta batch "solve pair; next" --json -c` *(or `pair slot-1:item-3, slot-2:item-1; next`)* |
| `categorize_columns` | `efekta batch "solve sort; next" --json -c` *(or `sort slot-1:item-1,item-4; next`)* |
| `selection_gaps` / `fill_in_the_blanks` | `efekta batch "solve gaps; next" --json -c` *(or `gaps word1, word2; next`)* |
| `writing_essay` | `efekta batch "essay; next" --json -c` |
| `order_sentence` (tap sequence) | `efekta batch "solve sentence; next" --json -c` *(or `sequence "<text>"; next`)* |
| `order_sentence` (token picker) | `efekta batch "pick item-3,item-1,item-4,item-2; next" --json -c` |
| `order_dialogue` | `efekta batch "solve order; next" --json -c` *(or `drag item-2 item-1; next`)* |
| `speaking_practice` | `efekta skip --json -c` |
| `speaking_avatar` (final stage) | `efekta batch "dialogue; next" --json -c` |
| `human_verification_required` | **STOP & ask user** to complete verification in browser |

## Repository Layout & Verification
- Go CLI / daemon / MCP / protocol / version: `cmd/efekta/`, `pkg/daemon/`, `pkg/mcp/`, `pkg/protocol/`, `pkg/version/`
- Modular MV3 browser extension (zero build step): `extension/manifest.json`, `extension/background.js`, `extension/injected.js`, `extension/content.js`, `extension/content/*.js`, `extension/icons/`, `extension/scripts/build.js`
- Utilities & diagnostics: `efekta version --json`, `efekta doctor --json`, `efekta setup auto`, `efekta skill` (`guide`), `efekta completion bash|zsh|fish|powershell`

```bash
make test      # Run manifest/syntax checks, 53 JS tests, go vet & Go -race tests
make bench     # Measure compact-vs-full JSON token benchmark
make build     # Build ./bin/efekta
make install   # Install ~/.local/bin/efekta
make release   # Build ./dist/ cross-platform binaries
```
