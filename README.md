# Cursor Agent for VS Code

Cursor's coding agent, natively inside VS Code. This extension is an **Agent Client Protocol (ACP) client** for
the official [`cursor-agent`](https://cursor.com/docs/cli/overview) CLI — the same integration model Zed uses —
so you get a real chat panel, streamed tool calls, permission prompts and diffs instead of a CLI pasted into a
terminal.

> Bring your own `cursor-agent` installation and login. The extension ships no model and no credentials.

---

## 中文简介

把官方 `cursor-agent` CLI 以 **ACP（Agent Client Protocol）** 的方式接进 VS Code：侧边栏聊天面板、
流式工具调用卡片、权限确认、diff 预览、模式/模型切换、会话恢复。思路与 pi-vscode / Zed 集成 Cursor 的方式一致，
前端是原生 Webview 聊天，后端是 `cursor-agent acp` 子进程。轻量、无运行时依赖，需自行安装并登录 CLI。

## Why ACP instead of a terminal?

`cursor-agent acp` speaks JSON-RPC 2.0 over stdio. That buys a structured UI:

| Terminal embedding | ACP client (this extension) |
| --- | --- |
| Raw TUI text | Per-message transcript with Markdown rendering |
| Tool output as scrollback | Collapsible tool cards with input/output, status and file links |
| Permissions resolved inside the TUI | Native approval cards (`allow once` / `always` / `reject`) |
| Edits only visible after the fact | Diff review for every `edit` tool call |
| Session state in the shell | Session list/create/load, mode and model pickers |

## Features

- **Secondary Side Bar chat**: the view is contributed with `viewsContainers.secondarySidebar`, so it opens on
  the right next to Copilot Chat (requires VS Code **1.106+**). **Open Chat in Editor** gives the same chat in
  an editor tab; both share one session.
- **Streaming transcript**: user turns, agent replies (Markdown), collapsible reasoning ("Thought"), tool calls,
  plans, notices. Auto-scroll only when you are near the bottom.
- **Editor-linked files**: tool calls list the files they read or edited, clicking a location opens the real
  editor at that line, `@path:line` mentions in agent replies are links, and attachment chips jump back to the
  source selection. `diff` content gets **Review diff** (native diff against the file on disk) and **Open file**.
- **Styling matches Copilot Chat**: the webview uses the workbench `--vscode-chat-*` theme variables, the
  official codicon font and the standard dropdown/input/button components.
- **Permission prompts** rendered inline in the transcript, with `cursorAgent.autoApprove` for read-only or
  full auto-approval.
- **Modes and models** pickers in the composer (`agent` / `plan` / `ask`, any model the account exposes).
- **Fast toggle**: when the selected model exposes Cursor's `fast` parameter (`composer-2.5[fast=true]`, …), a
  **Fast** pill appears next to the model picker and flips that parameter through `session/set_model`.
- **`@` in the composer**: type `@` to search workspace files with the native picker; the file is attached as
  context and its mention is inserted at the caret.
- **Sessions**: new, resume (list from `session/list`, replayed via `session/load`), optional auto-restore of the
  last session per workspace (off by default — replay can be slow).
- **Context attachments**: attach a selection, the active file (as an ACP `resource_link`) or diagnostics;
  attach before sending, remove individually, and everything is shown as chips above the composer.
- **Stop** cancels the turn through `session/cancel` (pending permission requests are answered `cancelled`, as
  the protocol requires).
- **File system + terminals** are implemented client-side (`fs/read_text_file`, `fs/write_text_file`,
  `terminal/create|output|wait_for_exit|kill|release`), so the agent's tools run through VS Code.
- **TUI escape hatch**: `Cursor Agent: Open Agent TUI in Terminal` still opens `cursor-agent` interactively if you
  want the original CLI, plus a `Cursor Agent` terminal profile.
- **CLI check** reports the detected version and links the install docs.

## Getting started

```bash
curl https://cursor.com/install -fsS | bash   # install the CLI
cursor-agent login
cursor-agent --version                        # sanity check
```

1. Install the extension and run **Cursor Agent: Open Chat**; the Cursor Agent icon appears in the Secondary
   Side Bar (right). Drag its container if you prefer it elsewhere.
2. The panel starts `cursor-agent acp` in the first workspace folder and creates a session.
3. Ask something, or select code and press `Cmd+Alt+A` (`Ctrl+Alt+A`) to stage it as context.

If VS Code cannot find `cursor-agent` (common with `nvm`/`asdf`/Homebrew), set `cursorAgent.executable` to an
absolute path.

**Troubleshooting startup.** Every step — `initialize`, session restore, `session/new` timing, CLI banners — is
logged in **Output → Cursor Agent**, and a stalled start ends in a retryable error instead of an endless spinner.

- *Waiting for workspace trust*: the CLI is started as `cursor-agent acp` with pipes instead of a TTY, so its
  trust prompt cannot be answered. Run `cursor-agent` once in a terminal inside the folder, or enable
  `cursorAgent.trustWorkspace`.
- *Slow first session*: Cursor may index the workspace before answering `session/new`; the log shows how long it
  took. Auto-restore of the previous session is off by default because `session/load` replays the full history.

## Commands

| Command | Description |
| --- | --- |
| `Cursor Agent: Open Chat` | Focus the Secondary Side Bar chat. |
| `Cursor Agent: New Session` | Start a fresh ACP session. |
| `Cursor Agent: Resume Session…` | Pick from saved sessions of this workspace. |
| `Cursor Agent: Attach Selection to Chat` | Stage the current selection (`Cmd/Ctrl+Alt+A`). |
| `Cursor Agent: Attach File to Chat` | Stage the active/explorer file. |
| `Cursor Agent: Attach Diagnostics to Chat` | Stage workspace or file diagnostics. |
| `Cursor Agent: Stop Agent` | Cancel the running turn (`Cmd/Ctrl+Alt+.`). |
| `Cursor Agent: Open Chat in Editor` | Same chat in an editor tab. |
| `Cursor Agent: Open Agent TUI in Terminal` | Interactive CLI, for people who want it. |
| `Cursor Agent: Check cursor-agent CLI Installation` | Version + install guidance. |
| `Cursor Agent: Show Agent Log` | ACP wire log and errors. |

## Settings

| Setting | Default | Purpose |
| --- | --- | --- |
| `cursorAgent.executable` | `cursor-agent` | CLI binary used for `acp` mode. |
| `cursorAgent.acpArgs` | `["acp"]` | Arguments that start the ACP server. |
| `cursorAgent.defaultMode` | `agent` | Mode for new sessions (`agent`, `plan`, `ask`). |
| `cursorAgent.model` | `""` | Model ID for new sessions; empty = CLI default. |
| `cursorAgent.autoConnect` | `true` | Start the agent when the panel opens. |
| `cursorAgent.restoreLastSession` | `true` | Reload the last session of the workspace. |
| `cursorAgent.autoApprove` | `never` | `never`, `readOnly` (read/search/fetch/think) or `always`. |
| `cursorAgent.trustWorkspace` | `false` | Pass `--trust` to `cursor-agent acp` instead of waiting for the CLI trust prompt. |
| `cursorAgent.maxContextChars` | `60000` | Cap per attached selection/file/diagnostics. |
| `cursorAgent.env` | `{}` | Extra env vars for the agent process. |
| `cursorAgent.extraArgs` / `force` / `terminalLocation` / `autoSubmitSelection` / `bracketedPaste` | — | TUI terminal command only. |

## Architecture

```
src/acp/jsonrpc.ts     JSON-RPC 2.0 over newline-delimited stdio (requests, notifications, cancellation, process group teardown)
src/acp/client.ts      ACP client: initialize/session/new|load|list/prompt|cancel/set_mode|set_model + fs & terminal server
src/acp/protocol.ts    ACP v1 type subset
src/chat/controller.ts Single source of truth: connection, session, transcript, permissions, contexts, diffs
src/chat/items.ts      Pure transcript model + reducers for incremental tool_call_update patches
src/chat/context.ts    Selection/file/diagnostics capture and prompt rendering
src/chat/protocol.ts   Host <-> webview message contract
src/views/chatViews.ts Sidebar webview view + editor panel, CSP/nonce, message wiring
src/webview/main.ts    Chat UI: Markdown (marked + DOMPurify), tool cards, permission cards, composer
src/terminalSession.ts Optional TUI terminal + terminal profile
```

Design notes:

- One `cursor-agent acp` process per extension host, spawned lazily; the transcript is the projection of
  `session/update` notifications, and `tool_call_update` patches only changed fields (as ACP specifies).
- Unknown or future `sessionUpdate` variants are logged and ignored instead of breaking the stream.
- The webview never gets file contents or credentials: it receives transcript items and posts user intents.

## Development

```bash
npm install
npm run compile     # esbuild: dist/extension.js + dist/webview.js + dist/webview.css
npm run watch
npm run typecheck   # host (node+vscode) and webview (DOM) projects
npm test            # unit + end-to-end tests against a fake ACP agent
npm run package     # vsce package
```

`F5` starts an Extension Development Host. Tests:

- `test/integration.test.ts` drives the bundled extension through the webview protocol against
  `test/fixtures/fake-acp-agent.mjs` — ACP transport, streaming, tool updates, permission round-trips,
  mode/model switching, session list/load, context attachments, diffs, cancel and new-session.
- `test/webview.render.test.ts` runs the real `dist/webview.js` in jsdom and asserts Markdown, tool cards,
  permission buttons, diff buttons, chips and busy state.
- `test/agentArgs.test.ts` covers the arg builder shared with the TUI command.

## Security

The agent can read/write files and run commands inside the workspace — that is the point of an agent, and the
extension does not add a sandbox. Permission prompts come from the agent; `cursorAgent.autoApprove` weakens them
deliberately. Review diffs before trusting changes, and only enable `always` in workspaces you trust.

## Editor integration

| Where | Behaviour |
| --- | --- |
| Tool card *Files* | Opens the file at the reported line/column range in the active editor. |
| Tool card *Changes* | **Review diff** compares the pre-edit text with the file on disk; **Open file** reveals it. |
| Agent reply `@path:line` | Rendered as a link; clicking it opens the file at that range. |
| Attachment chip | Clicking the chip label opens its file/selection; `×` removes it. |
| `fs/write_text_file` | Writes go through VS Code's file system, so open editors refresh from disk. |

## Icon

The Marketplace icon and the Activity Bar glyph are derived from the Cursor app icon (Cursor is a trademark of
Anysphere, Inc.). They are used here only to identify the Cursor CLI integration; this project is not affiliated
with or endorsed by Cursor. `scripts/make-icon.sh` regenerates `media/icon.png` from a locally installed
Cursor.app, and `media/agent.svg` holds the traced two-tone vector used in the Activity Bar.

## License

MIT
