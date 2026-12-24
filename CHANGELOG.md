# Changelog

## 0.2.0

- **Grok Build**：默认探测并启动 Grok Build（`grok agent stdio`），按 `--version` 识别后端。`cursor-agent` 实际是 Grok 时按 Grok 处理。显式设置的可执行文件和自定义 `acpArgs` 保持不变。
- **旧版 CLI**：仍可用旧版 `cursor-agent acp`。登录提示、信任参数、TUI 参数和套餐用量按后端区分。
- **会话**：Grok 的 Agent 模式 `default` 显示为 Agent；斜杠命令读取 initialize 元数据；`session/load` 失败时尝试 `session/resume`。
- **交互**：提问、计划审批和 MCP 输入可以在聊天里回答；取消回合会结束未完成的阻塞请求。忙碌时发送跟进消息会先取消上一轮权限请求，避免旧请求吃掉新回合的回答。
- **计划与用量**：识别 Grok 会话目录里的 `plan.md`；Grok 套餐条读取 `grok usage --json`。
- **删除**：欢迎页历史列表、历史会话下拉和计划下拉可删除对应会话或计划文件。会话删除在确认后调用当前 Grok Build 的删除接口；旧版 Cursor CLI 不支持删除会话。
- **文案**：侧栏、命令面板、输出面板、聊天和计划编辑器中的产品名改为 Grok Build。包名改为 `grok-build`，扩展 ID 改为 `znikot.grok-build`，安装包文件名为 `grok-build-<version>.vsix`。`cursorAgent.*` 设置键和命令 ID 保持不变。

## 0.1.2

- **Plan**：`*.plan.md` 自定义编辑器（待办、正文预览、构建）；聊天内计划目录与 New/Build Plan；ACP 待办与 frontmatter 同步。
- **计划 Markdown**：KaTeX 公式；GFM 任务列表；围栏代码高亮；Mermaid 缩放/平移/全屏（主题对齐 VS Code）。
- **聊天**：无会话时空闲首页；忙碌标签加载动画；流式时尊重手动滚动；多标签切换更稳。
- **其它**：长流式 Markdown 节流；`@` 检索优先已打开标签；`autoOpenPlan`、`autoApproveModeSwitch` 配置项。
- **聊天 Markdown**：助手回复渲染公式、任务列表、代码高亮和 Mermaid；Markdown 中的相对文件链接可在编辑器中打开。
- **工具调用**：执行类工具卡片显示命令行和终端输出；以字节数组返回的 shell 输出解码为文本。
- **用量**：用量指示从顶栏圆环移到输入框下方，显示套餐用量、cursor 模型和其它模型的百分比，并用一条按百分比分段着色的进度条表示套餐用量。
- **权限**：始终允许按工具类别生效，后续同类网页搜索、网页抓取和 shell 命令沿用已保存的选择；针对单条命令的始终拒绝，以及 MCP 工具权限，仍只作用于对应请求。
- **新会话模型**：新会话沿用当前会话的模型；没有当前会话时沿用最近会话的模型；没有历史模型时使用 Auto。
- **计划**：Create Plan 生成的计划文件关联到计划卡片，恢复的会话会补回缺失的计划链接；已保存的 Update TODOs 按到达顺序同步到计划文件。

## 0.1.1

- **`@` file mentions**: chosen files become inline chips mixed with your message in a contenteditable composer (not the attach bar); one remove control; prompts no longer duplicate `@path` text for the same file.
- **`@` file picker**: flat workspace search (recursive index, common excludes, cached up to 20k files) instead of
  folder-by-folder browse; folders listed after files; each row shows basename plus a scrollable path.
- **Open tabs**: bare `@` lists open editor files only (active tab first); with no open files, falls back to the
  workspace index; when filtering, matching open tabs rank ahead of other hits.

## 0.1.0

Cursor's agent inside VS Code as an **Agent Client Protocol (ACP)** client — the same integration model Zed
uses for Cursor — instead of a CLI embedded in a terminal.

- **Secondary Side Bar chat** (`viewsContainers.secondarySidebar`, VS Code 1.106+): sits next to Copilot Chat
  on the right, plus `Cursor Agent: Open Chat in Editor` for an editor tab. Both share one session.
- **ACP transport**: `cursor-agent acp` over JSON-RPC 2.0 on newline-delimited stdio; initialize, session
  new/load/list, prompt, cancel, set_mode, set_model, plus client-side `fs/*` and `terminal/*` servers.
- Streaming transcript: agent Markdown, collapsible reasoning, tool call cards, plans and notices.
- **Editor-linked files**: `@file:line` mentions and tool call locations open the real editor at that range,
  `edit` tool diffs open the native diff editor against the file on disk, and attached-context chips jump to
  their source selection.
- **Permission prompts** inline in the transcript (`allow once`/`always`/`reject`), with an optional
  `autoApprove` policy for read-only or all tools. Cancellation answers pending permissions with `cancelled`.
- Mode (`agent`/`plan`/`ask`) and model pickers; sessions list/restore; last session per workspace.
- Context attachments: selection, active file as an ACP `resource_link`, diagnostics, removable chips.
- **Copilot-consistent UI**: VS Code chat theme variables (`--vscode-chat-*`), the official codicon icon font,
  flat bordered rows and the standard dropdown/input/button components — no custom palette.
- Escape hatch retained: `Cursor Agent: Open Agent TUI in Terminal` and a `Cursor Agent` terminal profile.
- Fixed a startup deadlock: restoring the last session awaited `ensureReady()` from inside `connect()`, so the
  chat could sit on "Starting cursor-agent…" forever. Restore now runs on the live connection, falls back to a
  new session, and is off by default.
- **Fast toggle** for models that expose Cursor's `fast` parameter, carried across model switches.
- **`@` file picker** in the composer: attaches the chosen workspace file as an inline chip.
- Secondary Side Bar tab is titled **Cursor**.
- Changing `executable`/`acpArgs`/`env`/`trustWorkspace` now actually restarts the agent process.
- Startup reliability: step progress in the banner, `session/new` timing and CLI banners in the log, a
  retryable error instead of an endless "Starting cursor-agent…", and detection of the CLI's workspace-trust
  prompt (`cursorAgent.trustWorkspace` to pass `--trust`).
- Webview errors are reported to the host log instead of failing silently.
- Tests: ACP end-to-end against a fake agent, jsdom rendering of the real webview bundle, arg-builder units.
