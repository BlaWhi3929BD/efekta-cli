# Efekta CLI и MCP-сервер (`efekta-cli`)

Кроссбраузерный CLI и сервер Model Context Protocol (MCP) для автоматизации уроков английского языка на [learn.better.efekta.com](https://learn.better.efekta.com).

[![CI](https://img.shields.io/github/actions/workflow/status/BlaWhi3929BD/efekta-cli/ci.yml?branch=main&style=flat-square&label=CI)](https://github.com/BlaWhi3929BD/efekta-cli/actions/workflows/ci.yml)
[![Pre-release](https://img.shields.io/badge/Pre--release-v1.0.0--rc.1-f59e0b.svg?style=flat-square)](https://github.com/BlaWhi3929BD/efekta-cli/releases/tag/v1.0.0-rc.1)
[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg?style=flat-square)](LICENSE)
[![Go](https://img.shields.io/badge/Go-1.23+-00ADD8.svg?style=flat-square)](https://go.dev/)
[![Browsers](https://img.shields.io/badge/Browsers-Chrome%20%7C%20Edge%20%7C%20Brave%20%7C%20Firefox%20140%2B%20%7C%20Zen-52525b?style=flat-square)](#шаг-2-установка-расширения-в-браузер-2-минуты)
[![MCP](https://img.shields.io/badge/MCP-Stdio%20Server-18181b.svg?style=flat-square)](#интеграция-mcp-для-ии-агентов)

[English](README.md) | **Русский** | [llms.txt](llms.txt)

## Быстрый старт за 3 шага

### Шаг 1: Установка `efekta`

#### Вариант A: готовые бинарники (`v1.0.0-rc.1`, без Go)

Скачайте бинарник для вашей системы со страницы [pre-release `v1.0.0-rc.1`](https://github.com/BlaWhi3929BD/efekta-cli/releases/tag/v1.0.0-rc.1) и сверьте SHA-256 с `SHA256SUMS`:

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
<summary><b>Вариант B: сборка из исходников (нужен Go 1.23+)</b></summary>

Единственная внешняя Go-зависимость: `github.com/gorilla/websocket v1.5.3`.

- **Windows (PowerShell):**
```powershell
git clone https://github.com/BlaWhi3929BD/efekta-cli.git
cd efekta-cli
powershell -ExecutionPolicy Bypass -File .\install.ps1
```
*Если Go ещё не установлен: `winget install GoLang.Go`, перезапустите PowerShell для обновления `PATH` и повторите команду.*

- **macOS (Apple Silicon и Intel):**
```bash
git clone https://github.com/BlaWhi3929BD/efekta-cli.git
cd efekta-cli
bash install.sh
```
*Если Go ещё не установлен: `brew install go`. Флаг `--no-modify-path` отключает правку rc-файлов оболочки, переменная `VERSION=<ver>` задаёт версию сборки.*

- **Linux (Arch, Ubuntu, Debian, Fedora, openSUSE и др.):**
```bash
git clone https://github.com/BlaWhi3929BD/efekta-cli.git
cd efekta-cli
bash install.sh
```
*Параметры: `bash install.sh --no-modify-path` (опционально `VERSION`), либо установка через `make install` в `~/.local/bin/efekta`.*
</details>

### Шаг 2: Установка расширения в браузер (2 минуты)

Нативно работает в **Chrome, Edge, Brave, Opera, Vivaldi, Firefox 140+ и Zen Browser** (модульное MV3-расширение без этапа сборки, с иконками, динамической версией в popup и подсказкой `efekta doctor`). Скачайте готовый архив из [`v1.0.0-rc.1`](https://github.com/BlaWhi3929BD/efekta-cli/releases/tag/v1.0.0-rc.1) (`efekta-extension-chrome-1.0.0-rc.1.zip` или `efekta-extension-firefox-1.0.0-rc.1.zip`) либо используйте папку `extension` из репозитория:

1. Откройте страницу расширений браузера:
   - **Chrome, Brave, Opera, Vivaldi:** `chrome://extensions`
   - **Microsoft Edge:** `edge://extensions`
   - **Firefox 140+, Zen:** `about:debugging#/runtime/this-firefox`
2. В браузерах на Chromium включите **Режим разработчика** (Developer mode), нажмите **Загрузить распакованное** и выберите распакованную папку `efekta-extension-chrome-1.0.0-rc.1` (или `extension/` из репозитория).
3. В Firefox 140+ / Zen распакуйте `efekta-extension-firefox-1.0.0-rc.1.zip`, нажмите **Загрузить временное дополнение…** и выберите `manifest.json` (или `extension/manifest.json` из репозитория). Временные дополнения удаляются после перезапуска браузера, поэтому после рестарта загрузите `manifest.json` повторно.
4. Закрепите иконку **Efekta AI Bridge** на панели инструментов.
   - **Совет для Edge (Windows):** добавьте `learn.better.efekta.com` в **«Никогда не переводить эти сайты в спящий режим»** (`edge://settings/system`), чтобы активные уроки не прерывались.

### Шаг 3: Запуск

1. Откройте [learn.better.efekta.com](https://learn.better.efekta.com) и войдите в аккаунт.
2. В терминале выполните:
```bash
# Проверить демон, токен, расширение и активную вкладку
efekta doctor --json

# Получить состояние экрана в компактном JSON
efekta status --json -c

# Запустить полный автопилот (карточки, видео, задания, диалоги и эссе)
efekta auto
```

Локальный фоновый демон на `127.0.0.1:8765` запускается автоматически по требованию.

## Основные команды

| Задача | Команда |
| :--- | :--- |
| Полный автопилот (решатели обычных уроков, `> 50%` Step Planner, диалоги с аватаром, эссе) | `efekta auto` |
| Гуманизированный автопилот (`fast` / `normal` / `slow`, авто-продолжение до конца урока) | `efekta auto --humanize` / `--humanize=slow` |
| Запустить конкретный урок и сразу включить автопилот (кросс-фрейм) | `efekta batch "lesson U2L3; auto"` |
| Найти и запустить следующий незавершённый урок | `efekta lesson next` |
| Показать все юниты, уроки и прогресс прохождения | `efekta lesson list` |
| Перейти к конкретному уроку или финальному тесту | `efekta lesson U2L3` / `efekta lesson TEST` |
| Промотать карточки чтения, видео и экраны итогов | `efekta next` |
| Пропустить тренировку произношения за 1 команду | `efekta skip` |
| Запустить решатель конкретного типа задания (`auto\|choice\|gaps\|sort\|pair\|order\|sentence\|speak`) | `efekta solve auto` |
| Пройти диалог с ИИ-видеоаватаром (ролевая игра) | `efekta dialogue` |
| Написать и отправить формальное письмо/эссе (120+ слов, автоподбор адресата) | `efekta essay` |
| Запустить диагностику окружения и подключения | `efekta doctor [--json]` |
| Настроить MCP-клиент (`auto`, `claude-desktop`, `claude-code`, `codex`, `cursor`, `windsurf`, `vscode`, `gemini-cli`, `zed`, `opencode`, `antigravity`) | `efekta setup auto [--dry-run]` |
| Вывести встроенный гайд агента (алиас `guide`) | `efekta skill` / `efekta guide` |
| Показать версию сборки CLI и демона | `efekta version [--json]` |
| Сгенерировать автодополнение (`bash`, `zsh`, `fish`, `powershell`) | `efekta completion fish` |
| Проверить статус демона и браузера | `efekta daemon status` |
| Сделать PNG-скриншот вкладки урока | `efekta screen -o screenshot.png` |

> **Флаги CLI:** передавайте `--json -c` (`--compact`) для компактного JSON без сырых координат. Используйте `--humanize[=fast|normal|slow]` с `auto` для реалистичного темпа. Используйте `--`, чтобы отключить разбор флагов при вводе текста вроде `-c` (например, `efekta type input-1 -- -c`).

## Замер компактного JSON (`make bench`)

Данные получены командой `node scripts/bench_tokens.js` (`make bench`). Оценка токенов: `Math.ceil(utf8Bytes / 4)`. Рекурсивное удаление `"elements"` (как в `pkg/protocol.CompactResponse`).

| Фикстура экрана | Полный JSON | Компактный (`--json -c`) | Экономия байт | Экономия токенов |
| :--- | :--- | :--- | :--- | :--- |
| `multiple_choice` (16 els) | `4,367 B` (~1,092 tok) | `1,444 B` (~361 tok) | `-66.9%` | `-66.9%` |
| `selection_gaps` (22 els) | `5,066 B` (~1,267 tok) | `1,221 B` (~306 tok) | `-75.9%` | `-75.8%` |
| `fill_in_the_blanks` (20 els) | `4,631 B` (~1,158 tok) | `1,248 B` (~312 tok) | `-73.1%` | `-73.1%` |
| **TOTAL (58 els)** | **`14,064 B` (~3,517 tok)** | **`3,913 B` (~979 tok)** | **`-72.2%`** | **`-72.2%`** |

## Архитектура

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="assets/architecture-dark.svg">
  <source media="(prefers-color-scheme: light)" srcset="assets/architecture-light.svg">
  <img alt="Четырёхэтапная локальная архитектура Efekta CLI" src="assets/architecture-light.svg" width="100%">
</picture>

<details>
<summary>Структура каталогов репозитория</summary>

```text
efekta-cli/
├── cmd/efekta/           # CLI (doctor, setup, skill, version, completion) и запуск демона
├── pkg/
│   ├── daemon/           # HTTP/WS-мост (127.0.0.1:8765) и защищённый от SSRF TTS-прокси
│   ├── mcp/              # Нативный MCP-сервер (JSON-RPC 2.0 stdio, 18 инструментов)
│   ├── protocol/         # Общая схема, CompactResponse и парсер batch-цепочек
│   └── version/          # Версия сборки, задаваемая через ldflags
├── skills/               # Встроенный SKILL.md (skills/embed.go -> efekta skill / guide)
├── scripts/              # bench_tokens.js (замер компактного и полного JSON)
└── extension/            # Модульное MV3-расширение (Chrome/Edge/Brave/Firefox 140+/Zen)
    ├── manifest.json     # Строгий MV3-манифест (object-src 'none', суженный connect-src)
    ├── background.js     # Кросс-фреймовый роутер, MV3 keepalive и прокси аудио
    ├── injected.js       # Встроенный Voice Engine в MAIN world (one-shot Web Audio)
    ├── content.js        # Сериализованный роутер команд и batch-исполнитель
    ├── icons/            # icon16.png, icon48.png, icon128.png
    ├── scripts/build.js  # Упаковщик ZIP-архивов для Chrome и Firefox
    ├── tests/            # 53 JS-теста (extension.test.js)
    └── content/          # core, dom, inspector, actions, voice, solvers, dialogue, autopilot, lesson
```

</details>

## Защита Progress Test, Step Planner и безопасность

- **Кросс-фреймовая защита финального теста («Take the final test»):** каждый вопрос Progress Test оценивается с первой попытки (порог сертификата 70%). Расширение пробрасывает URL родительской вкладки в cross-origin iframe плеера, помечает Progress Test как `exerciseType: "progress_test_choice"` и блокирует `auto`, все стратегии `solve *`, `skip` и `sequence auto`, требуя осмысленного ответа через `efekta batch "pick opt-X; next"`.
- **Умный планировщик шага `> 50%` (обычные уроки):** отслеживает прогресс `act-1..act-N`. Как только `> 50%` активностей достигли `100%`, `auto` сразу переходит к `Step summary`; при «Step not passed» возвращается к незавершённым активностям или озвучивает speaking-упражнения через встроенный Voice Engine, если это нужно для прохождения порога.
- **Изоляция авторизации и антибот-проверок:** фреймы `catalyst-enter`, Cloudflare Turnstile, reCAPTCHA и hCaptcha исключены из инъекции скриптов и возвращаются как `human_verification_required`. JWT/токен-параметры в URL автоматически маскируются.
- **Защищённый локальный мост:** демон слушает только `127.0.0.1:8765` (переопределяется через `EFEKTA_PORT` в диапазоне `1024..65535`; расширение MV3 по умолчанию подключается к `8765`). При старте создаётся случайный 32-байтный `X-Efekta-Token` (права `0600` в Unix; путь задаётся `EFEKTA_TOKEN_PATH`), обязательный для `POST /api/exec` и `/ws` без `Origin`. Проверяются `Host`, `Origin`, `Sec-Fetch-Site` и `X-Efekta-Client`; аудио-прокси пинит публичные IPv4/IPv6 против SSRF; размер кэша и число параллельных TTS-запросов ограничены; в CSP расширения задано `object-src 'none'` и суженный `connect-src`.

## Интеграция MCP для ИИ-агентов

Выполните `efekta setup auto` (или укажите клиент с `--dry-run` для предпросмотра), либо пропишите stdio-сервер вручную для **Claude Desktop, Cursor, Windsurf, Antigravity** и других MCP-клиентов:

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
> **Протокол и аннотации:** JSON-RPC 2.0 over stdio без внешних зависимостей, согласование версий `2025-11-25`, `2025-06-18`, `2025-03-26`, `2024-11-05`, поле `serverInfo.version` из `pkg/version`. Все инструменты содержат `readOnlyHint`, `destructiveHint`, `openWorldHint` (`readOnlyHint: true` у `efekta_status`, `efekta_eval`, `efekta_screenshot`, `efekta_wait`; `destructiveHint: true` у `efekta_essay`). На Windows перезапустите клиент после `install.ps1` или укажите `"C:\\Users\\<Имя>\\.local\\bin\\efekta.exe"`.

<details>
<summary>Все 18 MCP-инструментов (<code>efekta_*</code>)</summary>

| MCP-инструмент | Описание |
| :--- | :--- |
| `efekta_autopilot` | Полное автономное прохождение карточек чтения/видео, `> 50%` Step Planner, speaking-упражнений, диалогов, эссе и решателей обычных уроков |
| `efekta_status` | Read-only инспекция `exerciseType`, `agentHint`, `prompt`, `[input-N]`/`[slot-N]`, `video`, `activities`, `canProceed` |
| `efekta_next` | Автоперемотка последовательных пассивных экранов, видео и сводок до следующего интерактивного задания |
| `efekta_batch` | Выполнение цепочки команд за 1 запрос (кросс-фрейм `lesson ...; auto`, `wait 2s`, `eval`; явная ошибка на опечатках; проброс `stoppedAt`/`needsAgent`/`steps`) |
| `efekta_lesson` | Выбор, просмотр списка или запуск уроков и финального теста (`target: "next" \| "list" \| "U1L1" \| "TEST" \| "resume" \| "close"`) |
| `efekta_dialogue` | Полное прохождение многошаговых диалогов с ИИ-аватаром (голосовые и кнопочные ходы) |
| `efekta_essay` | Генерация и отправка формального письма/эссе на 120+ слов (автоопределение адресата; `destructiveHint: true`) |
| `efekta_sequence` | Расстановка токенов в заданиях tap-sequencing (`tokens: "auto"` или текст предложения) с ожиданием `Check` |
| `efekta_solve` | Решатели обычных уроков: `auto`, `choice`, `gaps`, `sort`, `pair`, `order`, `sentence`, `speak` (заблокированы на Progress Test; возвращают полный `PageState`) |
| `efekta_click` | Клик по виртуальному ID (`opt-1`, `next-1`), CSS-селектору, тексту или координатам |
| `efekta_drag` | Перетаскивание элемента (`item-N`) в слот/колонку (`slot-N`) |
| `efekta_type` | Ввод текста в поле/пропуск (`input-N`) |
| `efekta_wait` | Read-only ожидание `'video-end'`, `'next'`, `'unlocked'` или паузы (`'350'`, `'1500ms'`, `'2s'`) |
| `efekta_eval` | Read-only поиск элементов в обычном и Shadow DOM по CSS-селектору |
| `efekta_speak` | Озвучка фраз через встроенный Voice Engine без использования физического микрофона ОС |
| `efekta_scroll` | Прокрутка страницы и внутренних контейнеров урока |
| `efekta_press` | Нажатие специальных клавиш (`Enter`, `Escape`, `Tab`, `Space`, стрелки) |
| `efekta_screenshot` | Read-only сохранение PNG-скриншота вкладки Efekta |

</details>

<details>
<summary>Матрица быстрых решений для ИИ-агентов (<code>data.agentHint.exerciseType</code>)</summary>

В CLI всегда передавайте `--json -c` (в MCP `compact: true` включён по умолчанию) и смотрите на `data.agentHint.exerciseType`:

| `exerciseType` | Что видно в `agentHint` | Команда CLI за 1 запрос | Аналог в MCP |
| :--- | :--- | :--- | :--- |
| `course_overview` | Страница курса (`/gap/ui/self-study`) | `efekta batch "lesson next; auto" --json -c` | `efekta_batch(commands="lesson next; auto")` |
| `passive_screen` / `video_stage` / `lesson_overview` | `canProceed: true` или `stage-N` | `efekta auto --json -c` *(или `efekta next --json -c`)* | `efekta_autopilot()` |
| `lesson_completed` | Все шаги урока пройдены | `efekta batch "lesson next; auto" --json -c` | `efekta_lesson(target="next")` |
| `multiple_choice` (урок) | `options: ["opt-1: ...", ...]` | `efekta batch "solve choice; next" --json -c` | `efekta_solve(strategy="choice")` |
| **`progress_test_choice` (финальный тест)** | Оцениваемый вопрос с 1 попыткой | `efekta batch "pick opt-X; next" --json -c` *(Сначала анализ!)* | `efekta_batch(commands="pick opt-X; next")` |
| `speaking_practice` | Тренировка произношения (шаги 1–5) | `efekta skip --json -c` | `efekta_solve(strategy="speak")` |
| `speaking_avatar` | Финальный диалог с аватаром | `efekta batch "dialogue; next" --json -c` | `efekta_dialogue()` |
| `selection_gaps` | `[slot-N]` + выпадающие варианты | `efekta batch "solve gaps; next" --json -c` *(или `gaps w1, w2; next`)* | `efekta_solve(strategy="gaps")` |
| `fill_in_the_blanks` | `[input-N]` текстовые пропуски | `efekta batch "solve gaps; next" --json -c` *(или `gaps a1, a2; next`)* | `efekta_solve(strategy="gaps")` |
| `writing_essay` | Текстовое поле на 80–120+ слов | `efekta batch "essay; next" --json -c` | `efekta_essay(text="auto")` |
| `matching_pairs` | `slots` + `items` | `efekta batch "solve pair; next" --json -c` *(или `pair slot-1:item-2; next`)* | `efekta_solve(strategy="pair")` |
| `categorize_columns` | Колонки `slots` + карточки `items` | `efekta batch "solve sort; next" --json -c` *(или `sort slot-1:item-1; next`)* | `efekta_solve(strategy="sort")` |
| `order_sentence` (tap sequence) | `ef-sequencing-tap-option-task` | `efekta batch "solve sentence; next" --json -c` *(или `sequence "<text>"; next`)* | `efekta_solve(strategy="sentence")` |
| `order_sentence` (набор слов) | Перемешанные слова в `items` | `efekta batch "pick item-3,item-1; next" --json -c` | `efekta_batch(commands="pick ...; next")` |
| `order_dialogue` | Реплики диалога (`cdk-drag`) | `efekta batch "solve order; next" --json -c` *(или `drag item-2 item-1; next`)* | `efekta_solve(strategy="order")` |
| `human_verification_required` | Cloudflare Turnstile / reCAPTCHA | **ОСТАНОВИТЬСЯ и попросить пользователя** пройти проверку вручную | — |

</details>

Документация для агентов: [docs/AGENT_GUIDE.md](docs/AGENT_GUIDE.md) · [AGENTS.md](AGENTS.md) · [CLAUDE.md](CLAUDE.md) · [skills/efekta-automation/SKILL.md](skills/efekta-automation/SKILL.md) · [llms.txt](llms.txt)

## Частые вопросы и решение проблем (FAQ)

<details>
<summary><b>1. «efekta: command not found» / команда не найдена</b></summary>

Текущий терминал ещё не подгрузил `~/.local/bin` в `PATH`.
- **Windows:** закройте и заново откройте PowerShell (`install.ps1` добавляет `%USERPROFILE%\.local\bin` в пользовательский `PATH`).
- **Linux и macOS (bash/zsh):** выполните `export PATH="$HOME/.local/bin:$PATH"` и добавьте эту строку в `~/.bashrc` или `~/.zshrc`.
- **Fish:** выполните `fish_add_path "$HOME/.local/bin"`.
</details>

<details>
<summary><b>2. «Browser extension: NOT CONNECTED» / расширение не подключено</b></summary>

Запустите `efekta doctor --json` и проверьте:
1. Расширение загружено и включено в `chrome://extensions`, `edge://extensions` или `about:debugging`.
2. Открыта вкладка с `https://learn.better.efekta.com`.
3. Во всплывающем окне **Efekta AI Bridge** горит зелёный индикатор (при необходимости нажмите **Reconnect to Daemon**).
</details>

<details>
<summary><b>3. Нужно ли запускать демон вручную?</b></summary>

Нет. Любая команда `efekta` (включая `efekta mcp`) автоматически запускает фоновый демон. Проверить статус: `efekta daemon status`; остановить: `efekta daemon stop`.
</details>

<details>
<summary><b>4. Программа трогает мой реальный микрофон?</b></summary>

Нет. Встроенный Voice Engine активируется одноразово только на время команд `speak`/`dialogue` и подаёт аудио напрямую в Web Audio пайплайн вкладки. Физический микрофон остаётся нетронутым.
</details>

<details>
<summary><b>5. Можно ли использовать сразу в нескольких браузерах?</b></summary>

Да. Если одновременно открыты Chrome, Edge, Firefox или Zen, демон направляет команды в тот браузер, где сейчас открыта активная вкладка `efekta.com`.
</details>

<details>
<summary><b>6. Конфликт порта 8765, свой порт/токен, логи и кавычки в Windows</b></summary>

- **Пути логов демона:** `~/.cache/efekta/daemon.log` (Linux), `~/Library/Caches/efekta/daemon.log` (macOS), `%LOCALAPPDATA%\efekta\daemon.log` (Windows).
- **Конфликт порта `8765`:** остановите старый процесс командой `efekta daemon stop`, проверьте лог или задайте другой порт через `EFEKTA_PORT` (`1024..65535`; расширение MV3 по умолчанию подключается к `8765`). Путь к `session.token` переопределяется через `EFEKTA_TOKEN_PATH`.
- **Кавычки в Windows `cmd.exe` и PowerShell:** `cmd.exe` не снимает одинарные кавычки `'...'`, поэтому используйте двойные: `efekta batch "pick opt-1; next"`.
</details>

## Сборка из исходников и тестирование

Требования: **Go 1.23+** и **Node.js 20+** (для проверки синтаксиса, 53 JS-тестов, упаковки и бенчмарка).

```bash
git clone https://github.com/BlaWhi3929BD/efekta-cli.git
cd efekta-cli

# Проверка манифеста, node -c, 53 JS-теста, go vet и go test -race
make test

# Замер размера компактного и полного JSON
make bench

# Собрать статический бинарник (./bin/efekta) и установить в ~/.local/bin/efekta
make build
make install

# Собрать релизные бинарники (./dist/: Linux, macOS, Windows), ZIP-архивы расширения и SHA256SUMS
make release VERSION=1.0.0-rc.1
node extension/scripts/build.js --target chrome --version 1.0.0 --out dist/ext-chrome
node extension/scripts/build.js --target firefox --version 1.0.0 --out dist/ext-firefox
```

## Контрибьютинг, безопасность и лицензия

[CONTRIBUTING.md](CONTRIBUTING.md) · [SECURITY.md](SECURITY.md) · [CHANGELOG.md](CHANGELOG.md) · [llms.txt](llms.txt) · [LICENSE](LICENSE) (MIT)
