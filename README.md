# Cursor Agent CLI for VS Code

Run the official [`cursor-agent`](https://cursor.com/docs/cli/overview) CLI as if it were native to VS Code:
an interactive agent terminal docked on the right, one-key hand-off of code selections, and streaming
headless runs for scripted tasks.

> This extension is a thin, dependency-free wrapper around the Cursor CLI. It does not ship or reimplement
> a model; you bring your own `cursor-agent` installation and login.

---

## Cursor Agent CLI for VS Code（中文）

把官方 `cursor-agent` CLI 变成 VS Code 里“原生”的 AI Agent：右侧交互式终端、选中代码一键发送、
`--print` 无头运行并把结构化事件流式输出到 Output Channel。轻量、无额外依赖、需要你自己安装并登录 CLI。

## Features

- **Right-side agent terminal** — `Cursor Agent: Open Agent Terminal` opens an editor terminal and moves it
  into the right-hand editor group (`cursorAgent.terminalLocation` switches to a tab or the panel).
- **Send selection to agent** — `⌘⌥⏎` / `Ctrl+Alt+Enter` or the editor context menu sends the selection as
  `@path:startLine-endLine` plus a fenced code block. Multi-line prompts use bracketed paste so the TUI does
  not submit on every newline. Set `cursorAgent.autoSubmitSelection: false` to review before sending.
- **Send file reference** — inserts `@relative/path:line` (with the cursor line) into the agent input from the
  editor or Explorer context menu.
- **Session management** — new session, resume (`--resume` picker), restart, interrupt (`Ctrl+C`), and a
  status bar entry that shows whether an agent terminal is live.
- **Headless runs** — `Cursor Agent: Run Prompt (Headless)` spawns
  `cursor-agent --print --output-format stream-json --stream-partial-output`, parses the NDJSON event stream
  (thinking / tool calls / result) into the **Cursor Agent** output channel, and can be cancelled from the
  notification or the Command Palette. The process group is killed, so child tools stop too.
- **Modes** — `agent`, `plan` (read-only planning) and `ask` (read-only Q&A) directly from settings.
- **Terminal profile** — `Cursor Agent` appears in the terminal `+` dropdown.
- **CLI check** — `Cursor Agent: Check cursor-agent CLI Installation` reports the detected version and points
  at the install docs if it is missing.

## Getting started

1. Install the CLI:
   ```bash
   curl https://cursor.com/install -fsS | bash   # then restart your shell
   cursor-agent login
   ```
   Verify with `cursor-agent --version`.
2. Install this extension and reload VS Code.
3. `Ctrl+Shift+P` → **Cursor Agent: Open Agent Terminal**.

If `cursor-agent` is not on the `PATH` visible to VS Code (common with `nvm`/`asdf`/Homebrew), set
`cursorAgent.executable` to an absolute path, e.g. `/Users/you/.local/bin/cursor-agent`.

## Settings

| Setting | Default | Purpose |
| --- | --- | --- |
| `cursorAgent.executable` | `cursor-agent` | Path to the CLI binary. |
| `cursorAgent.extraArgs` | `[]` | Extra CLI args appended to every launch. |
| `cursorAgent.defaultMode` | `agent` | `agent`, `plan` or `ask`. |
| `cursorAgent.model` | `""` | `--model` value, e.g. `sonnet-4-thinking`. |
| `cursorAgent.force` | `false` | `--force`: run tools without asking. |
| `cursorAgent.autoReview` | `false` | `--auto-review`: auto-approve safe tool calls. |
| `cursorAgent.sandbox` | `auto` | `auto`, `enabled` or `disabled`. |
| `cursorAgent.trustWorkspace` | `false` | `--trust`: skip the workspace trust prompt. |
| `cursorAgent.approveMcps` | `false` | `--approve-mcps`. |
| `cursorAgent.terminalLocation` | `editorSide` | `editorSide`, `editorTab` or `panel`. |
| `cursorAgent.autoSubmitSelection` | `true` | Submit sent prompts immediately. |
| `cursorAgent.bracketedPaste` | `true` | Wrap multi-line prompts in bracketed paste. |
| `cursorAgent.env` | `{}` | Extra env vars (`CURSOR_API_KEY`, …). |
| `cursorAgent.headlessOutputFormat` | `stream-json` | `stream-json` or `text`. |

## Commands

| Command | Description |
| --- | --- |
| `cursorAgent.open` | Open the agent terminal (right side). |
| `cursorAgent.openInPanel` | Open it in the terminal panel instead. |
| `cursorAgent.openInFolder` | Pick a working directory and open there. |
| `cursorAgent.newSession` | Dispose the current session and start a fresh one. |
| `cursorAgent.resumeSession` | Launch with `--resume`. |
| `cursorAgent.sendSelection` | Send the code selection. |
| `cursorAgent.sendFile` | Insert a `@file:line` reference. |
| `cursorAgent.interrupt` | Send `Ctrl+C` to the agent. |
| `cursorAgent.restart` | Restart the terminal in the same folder. |
| `cursorAgent.runPrompt` | Headless run, streamed to the output channel. |
| `cursorAgent.cancelHeadless` | Cancel the headless run. |
| `cursorAgent.showOutput` | Reveal the output channel. |
| `cursorAgent.checkCli` | Verify the CLI and print its version. |

## Development

```bash
npm install
npm run compile       # esbuild bundle -> dist/extension.js
npm run watch         # incremental build
npm run typecheck     # tsc --noEmit
npm test              # node --test (pure arg-builder / stream-parser units)
npm run package       # vsce package -> .vsix
```

Press `F5` (Run Extension) to launch an Extension Development Host.

## Design notes

- The interactive terminal is started with `shellPath` + `shellArgs`, so arguments need no shell quoting and
  the agent receives signals (`Ctrl+C`) directly.
- Headless mode spawns the CLI `detached` on POSIX and kills the whole process group on cancel, matching the
  behaviour users expect from a cancel button.
- `src/streamParser.ts` tolerates unknown/renamed event types: anything it cannot classify surfaces as a raw
  trace line instead of throwing, so a CLI upgrade cannot break the extension.

## License

MIT
