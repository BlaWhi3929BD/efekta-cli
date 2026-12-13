# Efekta CLI и MCP-сервер (`efekta-cli`)

**[English](README.md)** | **Русский**

**Сверхбыстрый кроссбраузерный CLI и сервер Model Context Protocol (MCP) для автоматизации уроков английского языка на [learn.better.efekta.com](https://learn.better.efekta.com).**

[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](LICENSE)
[![Go](https://img.shields.io/badge/Go-1.23+-00ADD8.svg)](https://go.dev/)
[![Platform](https://img.shields.io/badge/Platform-Windows%20%7C%20macOS%20%7C%20Linux-brightgreen.svg)](#-быстрый-старт-за-3-шага)
[![Browsers](https://img.shields.io/badge/Browsers-Chrome%20%7C%20Edge%20%7C%20Brave%20%7C%20Firefox%20%7C%20Zen-orange.svg)](#шаг-2-установка-расширения-в-браузер-2-минуты)
[![MCP Ready](https://img.shields.io/badge/MCP-Stdio%20Server-purple.svg)](#-интеграция-mcp-для-ии-агентов)

---

## ⚡ Быстрый старт за 3 шага

### Шаг 1: Установка `efekta`

Выберите вашу операционную систему:

#### 🪟 Windows (PowerShell)
Откройте **PowerShell** и выполните:
```powershell
git clone https://github.com/BlaWhi3929BD/efekta-cli.git
cd efekta-cli
powershell -ExecutionPolicy Bypass -File .\install.ps1
```
*Подсказка: требуется Go 1.23+. Если Go ещё не установлен, выполните `winget install GoLang.Go`, перезапустите PowerShell, чтобы обновился `PATH`, и повторите команду установки.*

---

#### 🍎 macOS (Apple Silicon M1/M2/M3/M4 и Intel)
Откройте **Terminal** и выполните:
```bash
git clone https://github.com/BlaWhi3929BD/efekta-cli.git
cd efekta-cli
bash install.sh
```
*Подсказка: если Go не установлен — `brew install go`*

---

#### 🐧 Linux (Arch, Ubuntu, Debian, Fedora, openSUSE и др.)
Откройте **Terminal** и выполните:
```bash
git clone https://github.com/BlaWhi3929BD/efekta-cli.git
cd efekta-cli
bash install.sh
```
*Или через `make`:* `make install` *(собирает и устанавливает статический бинарник в `~/.local/bin/efekta`)*

---

### Шаг 2: Установка расширения в браузер (2 минуты)

Нативно работает в **Google Chrome, Microsoft Edge, Brave, Opera, Vivaldi, Firefox и Zen Browser** (модульное MV3-расширение без этапа сборки):

1. Откройте страницу расширений вашего браузера:
   - **Chrome, Brave, Opera, Vivaldi:** введите в адресной строке `chrome://extensions`
   - **Microsoft Edge:** введите `edge://extensions`
   - **Firefox, Zen:** введите `about:debugging#/runtime/this-firefox`
2. Включите **«Режим разработчика»** (Developer mode — переключатель в правом верхнем углу).
3. Нажмите **«Загрузить распакованное»** (Load unpacked) и выберите папку `extension` внутри репозитория:
   - Пример пути: `C:\Users\<Имя>\efekta-cli\extension` (Windows) или `~/efekta-cli/extension` (macOS/Linux).
   - *(В Firefox/Zen: нажмите **«Загрузить временное дополнение…»** и выберите файл `extension/manifest.json`.)*
4. Закрепите иконку **Efekta AI Bridge** на панели инструментов браузера.
   - **Совет для Microsoft Edge (Windows):** если Edge переводит фоновые вкладки в спящий режим, добавьте `learn.better.efekta.com` в список **«Никогда не переводить эти сайты в спящий режим»** (`edge://settings/system`), чтобы активные уроки не прерывались.

---

### Шаг 3: Запуск

1. Откройте [learn.better.efekta.com](https://learn.better.efekta.com) в браузере и войдите в аккаунт.
2. В терминале выполните:
```bash
# Проверить подключение и текущее состояние экрана
efekta status

# Запустить полный автопилот (читает карточки, разблокирует видео, решает задания, диалоги и эссе)
efekta auto

# Автоматически найти и запустить следующий незавершённый урок
efekta lesson next
```

Всё подключается автоматически через локальный фоновый демон на `127.0.0.1:8765`.

---

## 🎮 Основные команды

| Задача | Команда |
| :--- | :--- |
| **Полный автопилот** (решатели обычных уроков, `> 50%` Step Planner, диалоги с аватаром, эссе) | `efekta auto` |
| **Гуманизированный автопилот** (`fast` / `normal` / `slow`, авто-продолжение до конца урока) | `efekta auto --humanize` / `--humanize=slow` |
| **Запустить конкретный урок и сразу включить автопилот** (кросс-фрейм) | `efekta batch "lesson U2L3; auto"` |
| **Найти и запустить следующий незавершённый урок** | `efekta lesson next` |
| **Показать все юниты, уроки и прогресс прохождения** | `efekta lesson list` |
| **Перейти к конкретному уроку или финальному тесту** | `efekta lesson U2L3` / `efekta lesson TEST` |
| **Промотать карточки чтения, видео и экраны итогов** | `efekta next` |
| **Пропустить тренировку произношения за 1 команду** | `efekta skip` |
| **Запустить решатель конкретного типа задания** (`auto\|choice\|gaps\|sort\|pair\|order\|sentence\|speak`) | `efekta solve auto` |
| **Пройти диалог с ИИ-видеоаватаром** (ролевая игра) | `efekta dialogue` |
| **Написать и отправить формальное письмо/эссе** (120+ слов, автоподбор адресата) | `efekta essay` |
| **Проверить статус демона и браузера** | `efekta daemon status` |
| **Сделать PNG-скриншот вкладки урока** | `efekta screen -o screenshot.png` |

> **Флаги CLI:** добавляйте `--json -c` (`--compact`) для компактного JSON (экономия ~80% токенов для ИИ-агентов). Используйте `--humanize[=fast|normal|slow]` с `auto` для реалистичного темпа чтения, печати, кликов и видео (CLI сам продолжает чанки до конца урока). Используйте `--`, чтобы отключить разбор флагов при вводе текста, похожего на флаги (например, `efekta type input-1 -- -c`).

---

## 🛡️ Защита Progress Test, Step Planner и безопасность

- **Кросс-фреймовая защита финального теста («Take the final test»):** каждый вопрос Progress Test оценивается с первой попытки (порог сертификата — 70%). Расширение пробрасывает URL родительской вкладки в cross-origin iframe плеера, автоматически распознаёт Progress Test (`exerciseType: "progress_test_choice"`) и **жёстко блокирует** `auto`, все стратегии `solve *`, `skip` и `sequence auto`, требуя осмысленного ответа через `efekta batch "pick opt-X; next"`.
- **Умный планировщик шага `> 50%` (обычные уроки):** отслеживает прогресс `act-1..act-N`. Как только `> 50%` активностей достигли `100%`, `auto` сразу переходит к `Step summary`; при «Step not passed» возвращается к незавершённым активностям или озвучивает speaking-упражнения через Voice Engine v3, если это нужно для прохождения порога.
- **Изоляция авторизации и антибот-проверок:** фреймы `catalyst-enter`, Cloudflare Turnstile, reCAPTCHA и hCaptcha исключены из инъекции скриптов, возвращаются как `human_verification_required`, а JWT/токен-параметры в URL автоматически маскируются (`[REDACTED]`).
- **Защищённый локальный мост:** Go-демон слушает только `127.0.0.1:8765`, проверяет `Host` (защита от DNS rebinding), `Origin` / `Sec-Fetch-Site` / `X-Efekta-Client` (защита от CSRF), валидирует публичные IPv4/IPv6 и редиректы против SSRF (включая NAT64, 6to4, Teredo, CGNAT с IP-пиннингом), ограничивает размер TTS и кэша в памяти.

---

## 🏗️ Архитектура

```text
efekta-cli/
├── cmd/efekta/           # Кроссплатформенный CLI (Linux, macOS, Windows) и автозапуск демона
├── pkg/
│   ├── daemon/           # Локальный HTTP/WebSocket-мост (127.0.0.1:8765) и IPv4/gTTS-прокси
│   ├── mcp/              # Нативный MCP-сервер (JSON-RPC 2.0 over stdio)
│   └── protocol/         # Общая схема команд/ответов и парсер batch-цепочек
└── extension/            # Модульное MV3-расширение без сборщика (Chrome/Edge/Brave/Firefox/Zen)
    ├── manifest.json     # MV3-манифест с минимально необходимыми правами
    ├── background.js     # Кросс-фреймовый роутер, MV3 keepalive и прокси загрузки аудио
    ├── injected.js       # Voice Engine v3 в MAIN world (one-shot инъекция Web Audio)
    ├── content.js        # Сериализованный роутер команд и batch-исполнитель
    └── content/          # Изолированные модули движка:
                          #   core.js, dom.js, inspector.js, actions.js, voice.js,
                          #   solvers.js, dialogue.js, autopilot.js, lesson.js
```

---

## 🤖 Интеграция MCP для ИИ-агентов

`efekta` содержит встроенный **Model Context Protocol (MCP)** stdio-сервер для **Claude Desktop, Cursor, Windsurf, Antigravity** и других MCP-клиентов. Добавьте его в конфиг вашего ИИ-инструмента:

### Конфигурация (`mcp_config.json` / Claude Desktop / Cursor / Windsurf)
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
> **Примечание для Windows:** если MCP-клиент уже был открыт во время запуска `install.ps1`, полностью перезапустите его для обновления `PATH` — или укажите полный путь в `"command"`: `"C:\\Users\\<Имя>\\.local\\bin\\efekta.exe"`.

### Доступные MCP-инструменты (18)

| MCP-инструмент | Описание |
| :--- | :--- |
| `efekta_autopilot` | Полное автономное прохождение карточек чтения/видео, `> 50%` Step Planner, speaking-упражнений, диалогов, эссе и решателей обычных уроков |
| `efekta_status` | Инспекция `exerciseType` (`course_overview`, `lesson_completed` и др.), `agentHint`, `prompt`, `[input-N]`/`[slot-N]`, `video`, `activities`, `canProceed` |
| `efekta_next` | Автоперемотка последовательных пассивных экранов, видео и сводок до следующего интерактивного задания |
| `efekta_batch` | Выполнение цепочки команд за 1 запрос (кросс-фрейм `lesson ...; auto`, `wait 2s`, `eval`; явная ошибка на опечатках; проброс `stoppedAt`/`needsAgent`/`steps`) |
| `efekta_lesson` | Выбор, просмотр списка или запуск уроков и финального теста (`target: "next" \| "list" \| "U1L1" \| "TEST" \| "resume" \| "close"`) |
| `efekta_dialogue` | Полное прохождение многошаговых диалогов с ИИ-аватаром (голосовые и кнопочные ходы) |
| `efekta_essay` | Генерация и отправка формального письма/эссе на 120+ слов (автоопределение адресата) и прохождение самооценки |
| `efekta_sequence` | Расстановка токенов в заданиях tap-sequencing (`tokens: "auto"` или текст предложения) с ожиданием `Check` |
| `efekta_solve` | Решатели обычных уроков: `auto`, `choice`, `gaps`, `sort`, `pair`, `order`, `sentence`, `speak` (заблокированы на Progress Test; возвращают полный `PageState`) |
| `efekta_click` | Клик по виртуальному ID (`opt-1`, `next-1`), CSS-селектору, тексту или координатам |
| `efekta_drag` | Перетаскивание элемента (`item-N`) в слот/колонку (`slot-N`) |
| `efekta_type` | Ввод текста в поле/пропуск (`input-N`) |
| `efekta_wait` | Ожидание `'video-end'`, `'next'`, `'unlocked'` или паузы (`'350'`, `'1500ms'`, `'2s'`) |
| `efekta_eval` | Поиск элементов в обычном и Shadow DOM по CSS-селектору |
| `efekta_speak` | Озвучка фраз через Voice Engine v3 без использования физического микрофона ОС |
| `efekta_scroll` | Прокрутка страницы и внутренних контейнеров урока |
| `efekta_press` | Нажатие специальных клавиш (`Enter`, `Escape`, `Tab`, `Space`, стрелки) |
| `efekta_screenshot` | Сохранение PNG-скриншота вкладки Efekta (с проверкой расширения `.png`) |

---

## 🧠 Матрица быстрых решений для ИИ-агентов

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

Дополнительная документация для агентов: [docs/AGENT_GUIDE.md](docs/AGENT_GUIDE.md) · [AGENTS.md](AGENTS.md) · [CLAUDE.md](CLAUDE.md) · [skills/efekta-automation/SKILL.md](skills/efekta-automation/SKILL.md)

---

## ❓ Частые вопросы и решение проблем (FAQ)

<details>
<summary><b>1. «efekta: command not found» / команда не найдена</b></summary>

Текущий терминал ещё не подгрузил `~/.local/bin` в `PATH`.
- **Windows:** закройте и заново откройте PowerShell (`install.ps1` уже добавил `%USERPROFILE%\.local\bin` в пользовательский `PATH`).
- **Linux и macOS (bash/zsh):** выполните `export PATH="$HOME/.local/bin:$PATH"` и добавьте эту строку в `~/.bashrc` или `~/.zshrc`.
- **Fish:** выполните `fish_add_path "$HOME/.local/bin"`.
</details>

<details>
<summary><b>2. «Browser extension: NOT CONNECTED» / расширение не подключено</b></summary>

Проверьте:
1. Расширение загружено и включено в `chrome://extensions`, `edge://extensions` или `about:debugging`.
2. Открыта вкладка с `https://learn.better.efekta.com`.
3. В всплывающем окне расширения **Efekta AI Bridge** горит зелёный индикатор (при необходимости нажмите **«Reconnect to Daemon»**).
</details>

<details>
<summary><b>3. Нужно ли запускать демон вручную?</b></summary>

**Нет.** Любая команда `efekta` (включая `efekta mcp`) автоматически запускает фоновый демон. Проверить статус: `efekta daemon status`; остановить: `efekta daemon stop`.
</details>

<details>
<summary><b>4. Программа трогает мой реальный микрофон?</b></summary>

**Нет.** Voice Engine v3 активируется одноразово только на время команд `speak`/`dialogue` и подаёт аудио напрямую в Web Audio пайплайн вкладки. Физический микрофон остаётся нетронутым.
</details>

<details>
<summary><b>5. Можно ли использовать сразу в нескольких браузерах?</b></summary>

**Да.** Если одновременно открыты Chrome, Edge, Firefox или Zen, демон автоматически направляет команды в тот браузер, где сейчас открыта активная вкладка `efekta.com`.
</details>

<details>
<summary><b>6. Конфликт порта 8765, логи демона и кавычки в Windows</b></summary>

- **Пути логов демона:** `~/.cache/efekta/daemon.log` (Linux), `~/Library/Caches/efekta/daemon.log` (macOS), `%LOCALAPPDATA%\efekta\daemon.log` (Windows).
- **Конфликт порта `8765` (Windows Hyper-V/WSL2):** остановите старый процесс командой `efekta daemon stop` и проверьте лог демона, если порт занят другим локальным сервисом.
- **Кавычки в Windows `cmd.exe` и PowerShell:** `cmd.exe` не снимает одинарные кавычки `'...'`, поэтому используйте двойные: `efekta batch "pick opt-1; next"`.
</details>

---

## 🛠️ Сборка из исходников и тестирование

Требования: **Go 1.23+** и **Node.js 20+** (для проверки синтаксиса расширения и JS-тестов).

```bash
git clone https://github.com/BlaWhi3929BD/efekta-cli.git
cd efekta-cli

# Запустить все JS-тесты расширения (38 тестов), проверку манифеста/синтаксиса, go vet и go test -race
make test

# Собрать статический бинарник (./bin/efekta) и установить в ~/.local/bin/efekta
make build
make install

# Собрать кроссплатформенные релизные бинарники (./dist/: Linux, macOS, Windows)
make release
```

---

## 📄 Лицензия

Лицензия MIT. Подробности в [LICENSE](LICENSE).
