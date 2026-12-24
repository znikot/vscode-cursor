# Grok Build for VS Code

English · [中文](README.zh-CN.md) · [GitHub](https://github.com/znikot/vscode-cursor)

Use [Grok Build](https://docs.x.ai/docs) from a chat panel that feels at home in VS Code — not a terminal window duct-taped to your editor.

This extension talks to **Grok Build** and the legacy **`cursor-agent`** CLI over the **Agent Client Protocol (ACP)** (the same idea Zed and pi-vscode use): streamed replies, tool cards you can expand, permission prompts you can answer in the UI, and diffs before you trust a change. With the default settings it prefers a runnable `grok` and starts `grok agent stdio`. Point **`cursorAgent.executable`** at a legacy `cursor-agent` binary to keep the old CLI.

**You bring the CLI and your login.** The extension does not bundle models, API keys, or a Grok account.

**Requirements:** VS Code **1.106+** (Secondary Side Bar).

---

## Quick start

**1. Install and sign in to the CLI**

```bash
# Grok Build (preferred)
grok login
grok --version

# Legacy Cursor CLI, if you still use it
cursor-agent login
cursor-agent --version
```

**2. Install this extension** from the Marketplace or a `.vsix`, then run **Grok Build: Open Chat**. The Grok Build view shows up in the **Secondary Side Bar** (right, next to Copilot Chat). You can drag the view wherever you like.

**3. Ask something.** Select code and press **⌘⌥A** / **Ctrl+Alt+A** to attach it as context before you send.

If VS Code cannot find `grok` or `cursor-agent` (common with nvm, asdf, or Homebrew), set **`cursorAgent.executable`** to the full path of the binary. A binary named `cursor-agent` that reports `grok 2.x` is treated as Grok Build.

**Workspace folder:** For a single-root workspace, the agent uses that folder as its working directory. For multi-root setups, it uses the directory that contains your `.code-workspace` file.

---

## Why not just run the CLI in a terminal?

Grok Build speaks ACP with `grok agent stdio`; the legacy CLI uses `cursor-agent acp`. That lets the extension build a real UI instead of scraping TUI output:

| In a terminal | With this extension |
| --- | --- |
| Scrolling text | A transcript with Markdown, plans, and notices |
| Tool output mixed into scrollback | Collapsible tool cards (input, output, status, file links) |
| Permissions inside the TUI | Inline cards: allow once, always, or reject |
| Edits easy to miss | **Review diff** on `edit` tool calls |
| Session state trapped in the shell | New / resume sessions, mode and model pickers |

Prefer the classic TUI? **Grok Build: Open Agent TUI in Terminal** is still there, plus a **Grok Build** terminal profile.

---

## What you get

### Chat that fits VS Code

- **Side bar or editor tab** — same session whether you use the Secondary Side Bar or **Open Chat in Editor**.
- **Streaming transcript** — your messages, agent replies, optional collapsed “Thought” blocks, tool calls, and plans. Auto-scroll only when you are already near the bottom.
- **Copilot-adjacent styling** — workbench `--vscode-chat-*` colors, codicons, and familiar inputs and dropdowns.
- **Stop** — cancels the current turn (`session/cancel`); pending permission requests are cancelled as the protocol requires.

### Stay oriented in your code

- **Clickable files** — tool cards link to paths and line ranges; `@path:line` in replies opens the editor there.
- **Context chips** — attach a selection, the active file, or diagnostics; remove chips individually; click a chip to jump back to the source.
- **`@` in the composer** — file picker search; picked files attach as context and insert a mention at the caret.
- **Diffs** — for edits, **Review diff** (against the file on disk) and **Open file**. Writes go through VS Code’s file system so open editors refresh.

### Control how the agent runs

- **Modes** — `agent`, `plan`, or `ask` from the composer.
- **Models** — anything your account exposes; optional default via **`cursorAgent.model`**.
- **Fast** — when the model supports it, a **Fast** pill toggles the model’s `fast` parameter via `session/set_model`.
- **Permissions** — prompts appear in the transcript. Tune **`cursorAgent.autoApprove`** (`never`, `readOnly`, `always`). “Always allow” choices are remembered globally until you run **Clear Saved Permission Choices**.
- **Compact layout** — **`cursorAgent.compactChat`** hides some chrome and collapses inline edit previews (name + Open diff stay).

### Sessions

- **New** or **Resume Session…** (list comes from `session/list`, replay via `session/load`).
- **Delete** a saved session from the idle home list or the history dropdown. Grok Build removes it from history after confirmation. The legacy Cursor CLI cannot delete sessions.
- **Delete** a plan from the plan dropdown. This removes the plan file after confirmation.
- **Auto-restore** is **off by default** — replaying a long history can be slow; turn on **`cursorAgent.restoreLastSession`** only if you want the last session back automatically.

### Under the hood (still feels like VS Code)

File reads/writes and terminal tools are handled in the extension (`fs/*`, `terminal/*`), so the agent uses your real workspace and integrated terminals.

**CLI check** — **Check Agent CLI Installation** prints the detected backend, version, and ACP command.

---

## If something feels stuck

Open **Output → Grok Build**. Connection steps (`initialize`, session create/restore, timings) are logged there; a hung start surfaces as a **retryable error** instead of an endless spinner (timeout up to five minutes). During a long turn you should see `prompt still in progress (Nm)` every minute; if the agent goes silent for ten minutes the extension cancels the stall and shows a notice in chat.

| Symptom | What helps |
| --- | --- |
| **Waiting for workspace trust** | The ACP process has no TTY, so the CLI trust prompt cannot be answered in the panel. Run `grok` or `cursor-agent` once in a terminal in this folder, or set **`cursorAgent.trustWorkspace`** to pass `--trust`. |
| **First open feels slow** | ACP mode’s first `session/new` can take longer than popping the TUI — the CLI loads models, skills, and workspace context first. Look for `session/new answered in …ms` in the log. With **`cursorAgent.autoConnect`** (default **on**), connection starts when the workspace opens so much of the wait happens before you open chat. Leave **`cursorAgent.restoreLastSession`** off unless you need automatic resume. |

---

## Commands

| Command | What it does |
| --- | --- |
| **Open Chat** | Focus the side bar chat. |
| **New Session** | Fresh ACP session. |
| **Resume Session…** | Pick a saved session for this workspace. |
| **Attach Selection to Chat** | Stage selection (⌘⌥A / Ctrl+Alt+A). |
| **Attach File to Chat** | Stage active or explorer file. |
| **Attach Diagnostics to Chat** | Stage workspace or file diagnostics. |
| **Stop Agent** | Cancel current turn (⌘⌥. / Ctrl+Alt+.). |
| **Open Chat in Editor** | Same chat in an editor tab. |
| **Open Agent TUI in Terminal** | Interactive Grok Build or legacy `cursor-agent` TUI, with flags for the detected backend. |
| **Check Agent CLI Installation** | Backend, version, and ACP command. |
| **Show Agent Log** | ACP traffic and errors. |
| **Open Settings** | Extension settings. |
| **Clear Saved Permission Choices** | Reset global “always allow” grants. |

---

## Settings (common ones)

| Setting | Default | Notes |
| --- | --- | --- |
| `cursorAgent.executable` | `cursor-agent` | Default prefers `grok` when it is installed. Set a legacy path to keep the old CLI. |
| `cursorAgent.acpArgs` | `["acp"]` | Default is rewritten to `agent stdio` for Grok Build. Custom args are kept. |
| `cursorAgent.defaultMode` | `agent` | `agent`, `plan`, or `ask` for new sessions. |
| `cursorAgent.model` | `""` | Model ID; empty = CLI default. |
| `cursorAgent.autoConnect` | `true` | Connect in the background when the workspace opens (faster first chat). Set `false` to connect only when you open chat or send a message. |
| `cursorAgent.restoreLastSession` | `false` | Reload last workspace session on open; can be slow. |
| `cursorAgent.compactChat` | `false` | Denser tool/edit UI. |
| `cursorAgent.autoApprove` | `never` | `never`, `readOnly`, or `always`. |
| `cursorAgent.trustWorkspace` | `false` | Pass `--trust`. Grok Build receives it before `agent stdio`. |
| `cursorAgent.maxContextChars` | `60000` | Max size per attachment. |
| `cursorAgent.env` | `{}` | Extra environment for the agent process. |

TUI-only: `extraArgs`, `force`, `terminalLocation`, `autoSubmitSelection`, `bracketedPaste`.

---

## Security

The agent is supposed to read files, edit them, and run commands in your workspace. This extension does not add a sandbox on top of that. You see permission prompts from the agent; relaxing them with **`autoApprove`** is your choice. Skim diffs before you accept edits, and use **`always`** only in repos you trust.

---

## For contributors

### Architecture (high level)

```
src/acp/           JSON-RPC stdio, ACP client, protocol types
src/chat/          Session + transcript controller, context, host ↔ webview messages
src/views/         Side bar + editor webview hosts
src/webview/       Chat UI (Markdown, tools, permissions, composer)
src/terminalSession.ts   Optional TUI + terminal profile
```

- One ACP process per extension host (`grok agent stdio` or legacy `cursor-agent acp`); the UI is driven by `session/update` (including incremental `tool_call_update` patches).
- Unknown update types are logged and skipped so a newer CLI does not brick the panel.
- The webview gets transcript items and user actions — not raw file contents or credentials.

### Development

```bash
npm install
npm run compile     # dist/extension.js, dist/webview.js, dist/webview.css
npm run watch
npm run typecheck
npm test            # unit + integration with test/fixtures/fake-acp-agent.mjs
npm run package     # *.vsix in repo root
make vsix           # same; make help for targets
```

Press **F5** for an Extension Development Host. Integration tests cover streaming, tools, permissions, modes/models, sessions, attachments, diffs, and cancel; webview tests run `dist/webview.js` in jsdom.

---

## Icon & license

Marketplace and activity bar icons are derived from the Cursor app icon (Cursor is a trademark of Anysphere, Inc.). They stay in place because this extension still supports the legacy `cursor-agent` CLI. **This project is not affiliated with or endorsed by Cursor.** Regenerate assets with `scripts/make-icon.sh` if needed.

**License:** MIT