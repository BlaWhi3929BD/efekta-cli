package main

import (
	"fmt"
	"os"
	"strings"
)

func completionScript(shell string) (string, error) {
	switch strings.ToLower(strings.TrimSpace(shell)) {
	case "bash":
		return bashCompletionScript, nil
	case "zsh":
		return zshCompletionScript, nil
	case "fish":
		return fishCompletionScript, nil
	case "powershell", "pwsh":
		return powershellCompletionScript, nil
	default:
		return "", fmt.Errorf("unsupported shell %q (valid: bash, zsh, fish, powershell)", shell)
	}
}

func handleCompletionCmd(args []string) {
	if len(args) == 0 {
		fmt.Fprintln(os.Stderr, "Error: missing shell argument (usage: efekta completion bash|zsh|fish|powershell)")
		os.Exit(1)
	}
	script, err := completionScript(args[0])
	if err != nil {
		fmt.Fprintf(os.Stderr, "Error: %v\n", err)
		os.Exit(1)
	}
	fmt.Print(script)
}

const bashCompletionScript = `# bash completion for efekta
_efekta_completions() {
  local cur prev cmd
  cur="${COMP_WORDS[COMP_CWORD]}"
  prev="${COMP_WORDS[COMP_CWORD-1]}"
  cmd="${COMP_WORDS[1]:-}"

  local commands="next ff auto autopilot skip pick pair match sort gaps fill speak say dialogue avatar essay write sequence lesson unit batch state status click drag type press key scroll wait sleep eval query screen screenshot solve voice reload guide skill playbook ai-help mcp daemon version doctor setup completion help"
  local flags="--json -c --compact --humanize --humanize=fast --humanize=normal --humanize=slow -o --output --dry-run"

  if [[ ${COMP_CWORD} -eq 1 ]]; then
    COMPREPLY=( $(compgen -W "${commands} ${flags}" -- "${cur}") )
    return 0
  fi

  if [[ "${cur}" == -* ]]; then
    COMPREPLY=( $(compgen -W "${flags}" -- "${cur}") )
    return 0
  fi

  case "${cmd}" in
    daemon)
      COMPREPLY=( $(compgen -W "run status stop" -- "${cur}") )
      return 0
      ;;
    solve)
      COMPREPLY=( $(compgen -W "auto choice gaps sort pair order sentence speak" -- "${cur}") )
      return 0
      ;;
    lesson|unit)
      COMPREPLY=( $(compgen -W "next list resume close TEST" -- "${cur}") )
      return 0
      ;;
    setup)
      COMPREPLY=( $(compgen -W "auto claude-desktop claude-code codex cursor windsurf vscode gemini-cli zed opencode antigravity --dry-run" -- "${cur}") )
      return 0
      ;;
    completion)
      COMPREPLY=( $(compgen -W "bash zsh fish powershell" -- "${cur}") )
      return 0
      ;;
    voice)
      COMPREPLY=( $(compgen -W "status disarm events" -- "${cur}") )
      return 0
      ;;
    reload)
      COMPREPLY=( $(compgen -W "all ext extension tab" -- "${cur}") )
      return 0
      ;;
    scroll)
      COMPREPLY=( $(compgen -W "up down" -- "${cur}") )
      return 0
      ;;
    wait|sleep)
      COMPREPLY=( $(compgen -W "video-end next unlocked" -- "${cur}") )
      return 0
      ;;
    auto|autopilot)
      COMPREPLY=( $(compgen -W "speak --humanize --humanize=fast --humanize=normal --humanize=slow" -- "${cur}") )
      return 0
      ;;
    screen|screenshot)
      if [[ "${prev}" == "-o" || "${prev}" == "--output" ]]; then
        COMPREPLY=( $(compgen -f -- "${cur}") )
        return 0
      fi
      ;;
  esac
}
complete -F _efekta_completions efekta
`

const zshCompletionScript = `#compdef efekta

_efekta() {
  local -a commands flags
  commands=(
    'next:Auto-advance and fast-forward through passive screens'
    'ff:Alias for next'
    'auto:Autonomous progression through regular exercises'
    'autopilot:Alias for auto'
    'skip:Skip remaining phrases in pronunciation drill'
    'pick:Click one or more options/tokens'
    'pair:Match left:right pairs'
    'match:Alias for pair'
    'sort:Sort items into category slots'
    'gaps:Fill selection-gap drawers or text blanks'
    'fill:Alias for gaps'
    'speak:Speak target phrase(s)'
    'say:Alias for speak'
    'dialogue:Conduct multi-turn AI avatar dialogue'
    'avatar:Alias for dialogue'
    'essay:Auto-write or type formal essay/email'
    'write:Alias for essay'
    'sequence:Auto-order tokens in tap-sequencing task'
    'lesson:Select and start lesson'
    'unit:Alias for lesson'
    'batch:Execute semicolon-separated command chain'
    'state:Inspect page state'
    'status:Inspect page state'
    'click:Click element by ID, selector, or text'
    'drag:Drag source element to target slot'
    'type:Type text into input/blank'
    'press:Press keyboard key'
    'key:Alias for press'
    'scroll:Scroll page and lesson containers'
    'wait:Wait for duration or condition'
    'sleep:Alias for wait'
    'eval:Inspect matching DOM elements by CSS selector'
    'query:Alias for eval'
    'screen:Capture PNG screenshot of Efekta tab'
    'screenshot:Alias for screen'
    'solve:Run regular-lesson solver strategy'
    'voice:Inspect or disarm Voice Engine'
    'reload:Reload browser extension and/or Efekta tab'
    'guide:Print embedded automation skill guide'
    'skill:Alias for guide'
    'mcp:Start MCP JSON-RPC 2.0 server over stdio'
    'daemon:Manage background WebSocket daemon'
    'version:Print CLI version and runtime info'
    'doctor:Check CLI, daemon, token, and browser health'
    'setup:Register efekta MCP server in AI clients'
    'completion:Generate shell completion script'
    'help:Show help message'
  )

  flags=(
    '--json[Output machine-readable JSON]'
    '-c[Compact JSON output]'
    '--compact[Compact JSON output]'
    '--humanize[Human-like pacing for auto]'
    '--humanize=fast[Fast humanized pacing]'
    '--humanize=normal[Normal humanized pacing]'
    '--humanize=slow[Slow humanized pacing]'
    '-o[Output file path for screenshot]:file:_files'
    '--output[Output file path for screenshot]:file:_files'
    '--dry-run[Preview setup changes without writing files]'
  )

  if (( CURRENT == 2 )); then
    _describe 'command' commands
    _arguments -s $flags
    return
  fi

  case "${words[2]}" in
    daemon)
      _values 'daemon subcommand' run status stop
      ;;
    solve)
      _values 'solve strategy' auto choice gaps sort pair order sentence speak
      ;;
    lesson|unit)
      _values 'lesson target' next list resume close TEST
      ;;
    setup)
      _values 'setup client' auto claude-desktop claude-code codex cursor windsurf vscode gemini-cli zed opencode antigravity
      ;;
    completion)
      _values 'shell' bash zsh fish powershell
      ;;
    voice)
      _values 'voice subcommand' status disarm events
      ;;
    reload)
      _values 'reload mode' all ext extension tab
      ;;
    *)
      _arguments -s $flags
      ;;
  esac
}

_efekta "$@"
`

const fishCompletionScript = `# fish completion for efekta
set -l efekta_cmds next ff auto autopilot skip pick pair match sort gaps fill speak say dialogue avatar essay write sequence lesson unit batch state status click drag type press key scroll wait sleep eval query screen screenshot solve voice reload guide skill playbook ai-help mcp daemon version doctor setup completion help

complete -c efekta -f
complete -c efekta -l json -d "Output machine-readable JSON"
complete -c efekta -s c -l compact -d "Compact JSON output"
complete -c efekta -l humanize -d "Human-like pacing for auto"
complete -c efekta -s o -l output -r -d "Output file path for screenshot"
complete -c efekta -l dry-run -d "Preview setup changes without writing files"

complete -c efekta -n "not __fish_seen_subcommand_from $efekta_cmds" -a "$efekta_cmds"
complete -c efekta -n "__fish_seen_subcommand_from daemon" -a "run status stop"
complete -c efekta -n "__fish_seen_subcommand_from solve" -a "auto choice gaps sort pair order sentence speak"
complete -c efekta -n "__fish_seen_subcommand_from lesson unit" -a "next list resume close TEST"
complete -c efekta -n "__fish_seen_subcommand_from setup" -a "auto claude-desktop claude-code codex cursor windsurf vscode gemini-cli zed opencode antigravity"
complete -c efekta -n "__fish_seen_subcommand_from completion" -a "bash zsh fish powershell"
complete -c efekta -n "__fish_seen_subcommand_from voice" -a "status disarm events"
complete -c efekta -n "__fish_seen_subcommand_from reload" -a "all ext extension tab"
complete -c efekta -n "__fish_seen_subcommand_from scroll" -a "up down"
complete -c efekta -n "__fish_seen_subcommand_from wait sleep" -a "video-end next unlocked"
`

const powershellCompletionScript = `# PowerShell completion for efekta
Register-ArgumentCompleter -Native -CommandName efekta -ScriptBlock {
    param($wordToComplete, $commandAst, $cursorPosition)

    $commands = @(
        'next', 'ff', 'auto', 'autopilot', 'skip', 'pick', 'pair', 'match', 'sort',
        'gaps', 'fill', 'speak', 'say', 'dialogue', 'avatar', 'essay', 'write',
        'sequence', 'lesson', 'unit', 'batch', 'state', 'status', 'click', 'drag',
        'type', 'press', 'key', 'scroll', 'wait', 'sleep', 'eval', 'query', 'screen',
        'screenshot', 'solve', 'voice', 'reload', 'guide', 'skill', 'playbook',
        'ai-help', 'mcp', 'daemon', 'version', 'doctor', 'setup', 'completion', 'help'
    )
    $flags = @('--json', '-c', '--compact', '--humanize', '--humanize=fast', '--humanize=normal', '--humanize=slow', '-o', '--output', '--dry-run')

    $elements = $commandAst.CommandElements
    if ($elements.Count -le 2 -and -not $wordToComplete.StartsWith('-')) {
        $commands | Where-Object { $_ -like "$wordToComplete*" } | ForEach-Object {
            [System.Management.Automation.CompletionResult]::new($_, $_, 'ParameterValue', $_)
        }
        return
    }

    if ($wordToComplete.StartsWith('-')) {
        $flags | Where-Object { $_ -like "$wordToComplete*" } | ForEach-Object {
            [System.Management.Automation.CompletionResult]::new($_, $_, 'ParameterName', $_)
        }
        return
    }

    $sub = if ($elements.Count -ge 2) { $elements[1].Extent.Text } else { '' }
    $candidates = switch ($sub) {
        'daemon' { @('run', 'status', 'stop') }
        'solve' { @('auto', 'choice', 'gaps', 'sort', 'pair', 'order', 'sentence', 'speak') }
        'lesson' { @('next', 'list', 'resume', 'close', 'TEST') }
        'unit' { @('next', 'list', 'resume', 'close', 'TEST') }
        'setup' { @('auto', 'claude-desktop', 'claude-code', 'codex', 'cursor', 'windsurf', 'vscode', 'gemini-cli', 'zed', 'opencode', 'antigravity') }
        'completion' { @('bash', 'zsh', 'fish', 'powershell') }
        'voice' { @('status', 'disarm', 'events') }
        'reload' { @('all', 'ext', 'extension', 'tab') }
        'scroll' { @('up', 'down') }
        'wait' { @('video-end', 'next', 'unlocked') }
        'sleep' { @('video-end', 'next', 'unlocked') }
        default { @() }
    }
    $candidates | Where-Object { $_ -like "$wordToComplete*" } | ForEach-Object {
        [System.Management.Automation.CompletionResult]::new($_, $_, 'ParameterValue', $_)
    }
}
`
