# Grok Build for VS Code

[English](README.md) · 中文 · [GitHub](https://github.com/znikot/vscode-cursor)

在 VS Code 里通过聊天面板使用 [Grok Build](https://docs.x.ai/docs)，而不是把 CLI 硬塞进终端里凑合用。

本扩展通过 **Agent Client Protocol（ACP）** 连接 **Grok Build** 和旧版 **`cursor-agent`** CLI（思路与 Zed、pi-vscode 类似）：流式回复、可展开的工具卡片、在界面里处理的权限确认，以及在采纳修改前查看 diff。默认设置会优先使用可用的 `grok`，并以 `grok agent stdio` 启动。把 **`cursorAgent.executable`** 指到旧版 `cursor-agent` 即可继续使用旧 CLI。

**CLI 和登录由你自己准备。** 扩展不包含模型、API 密钥或 Grok 账号。

**环境要求：** VS Code **1.106+**（Secondary Side Bar / 辅助侧栏）。

---

## 快速开始

**1. 安装并登录 CLI**

```bash
# Grok Build（优先）
grok login
grok --version

# 仍在使用的旧版 Cursor CLI
cursor-agent login
cursor-agent --version
```

**2. 安装本扩展**（市场或 `.vsix`），执行 **Grok Build: Open Chat**。右侧 **Secondary Side Bar**（辅助侧栏，靠近 Copilot Chat）会出现 Grok Build 视图，也可以拖到别的位置。

**3. 直接提问。** 选中代码后按 **⌘⌥A** / **Ctrl+Alt+A**，可把选区作为上下文附在发送内容里。

若 VS Code 找不到 `grok` 或 `cursor-agent`（nvm、asdf、Homebrew 等环境较常见），把 **`cursorAgent.executable`** 设为可执行文件的完整路径。名叫 `cursor-agent`、版本却是 `grok 2.x` 的程序按 Grok Build 处理。

**工作目录：** 单根工作区使用当前文件夹；多根工作区使用 `.code-workspace` 文件所在目录。

---

## 为什么不用终端里跑 CLI？

Grok Build 用 `grok agent stdio` 提供 ACP，旧版 CLI 用 `cursor-agent acp`。扩展据此搭真正的 UI，而不是解析 TUI 输出：

| 终端里 | 本扩展 |
| --- | --- |
| 一屏滚动的文字 | 带 Markdown、计划与提示的对话记录 |
| 工具输出混在 scrollback 里 | 可折叠的工具卡片（输入、输出、状态、文件链接） |
| 在 TUI 里点权限 | 内联卡片：允许一次、始终允许、拒绝 |
| 改动容易漏看 | 对 `edit` 工具提供 **Review diff** |
| 会话绑在 shell 上 | 新建 / 恢复会话，模式与模型选择 |

仍想用经典 TUI？**Grok Build: Open Agent TUI in Terminal** 仍在，另有 **Grok Build** 终端配置文件。

---

## 你能用到什么

### 融入 VS Code 的聊天

- **侧栏或编辑器标签** — Secondary Side Bar 与 **Open Chat in Editor** 共用同一会话。
- **流式对话** — 你的消息、智能体回复、可折叠的「Thought」、工具调用与计划；只有你在底部附近时才自动滚到底。
- **接近 Copilot Chat 的样式** — 使用 `--vscode-chat-*` 主题变量、codicon 和熟悉的控件。
- **停止** — 取消当前轮次（`session/cancel`）；未决的权限请求会按协议一并取消。

### 和代码保持同步

- **可点击文件** — 工具卡片链到路径与行号；回复里的 `@path:line` 点开即跳转编辑器。
- **上下文芯片** — 附加选区、当前文件或诊断；可单独移除；点芯片回到来源。
- **输入框 `@`** — 搜索工作区文件，选中后附加为上下文并在光标处插入提及。
- **Diff** — 编辑类操作支持 **Review diff**（相对磁盘上的文件）和 **Open file**；写入走 VS Code 文件系统，已打开编辑器会刷新。

### 控制智能体行为

- **模式** — 在输入区切换 `agent`、`plan`、`ask`。
- **模型** — 使用账号下可见的任意模型；可用 **`cursorAgent.model`** 设默认。
- **Fast** — 模型支持时，**Fast** 药丸通过 `session/set_model` 切换模型的 `fast` 参数。
- **权限** — 提示出现在对话流中。通过 **`cursorAgent.autoApprove`**（`never`、`readOnly`、`always`）调节。「始终允许」会全局记住，直到执行 **Clear Saved Permission Choices**。
- **紧凑布局** — **`cursorAgent.compactChat`** 减少装饰，并折叠内联编辑预览（文件名与 Open diff 保留）。

### 会话

- **新建** 或 **Resume Session…**（列表来自 `session/list`，重放通过 `session/load`）。
- **删除** 欢迎页历史列表或历史会话下拉中的已保存会话。确认后由 Grok Build 从历史中移除。旧版 Cursor CLI 不能删除会话。
- **删除** 计划下拉中的计划。确认后删除对应计划文件。
- **自动恢复默认关闭** — 重放很长历史可能较慢；仅当需要时才开启 **`cursorAgent.restoreLastSession`**。

### 底层仍用你的 VS Code 环境

扩展在本地实现文件读写与终端工具（`fs/*`、`terminal/*`），智能体操作的是真实工作区与集成终端。

**CLI 检查** — **Check Agent CLI Installation** 显示检测到的后端、版本和 ACP 命令。

---

## 卡住时怎么办

打开 **输出 → Grok Build**。连接各阶段（`initialize`、创建/恢复会话、耗时）都会记录；长时间无响应会给出**可重试的错误**，而不是一直转圈（最长约五分钟）。

| 现象 | 建议 |
| --- | --- |
| **等待工作区信任** | ACP 进程没有 TTY，无法在面板里回答 CLI 的信任提示。请在本文件夹的终端里先运行一次 `grok` 或 `cursor-agent`，或设置 **`cursorAgent.trustWorkspace`** 传入 `--trust`。 |
| **第一次打开很慢** | ACP 下首次 `session/new` 往往比直接打开 TUI 久——CLI 要先加载模型、技能与工作区上下文。在日志里找 `session/new answered in …ms`。**`cursorAgent.autoConnect`**（默认 **开**）会在打开工作区时后台连接，许多等待发生在打开聊天之前。除非需要自动续会话，否则保持 **`cursorAgent.restoreLastSession`** 关闭。 |

---

## 命令

| 命令 | 作用 |
| --- | --- |
| **Open Chat** | 聚焦侧栏聊天。 |
| **New Session** | 新的 ACP 会话。 |
| **Resume Session…** | 选择本工作区已保存的会话。 |
| **Attach Selection to Chat** | 附加选区（⌘⌥A / Ctrl+Alt+A）。 |
| **Attach File to Chat** | 附加当前或资源管理器中的文件。 |
| **Attach Diagnostics to Chat** | 附加工作区或文件的诊断信息。 |
| **Stop Agent** | 取消当前轮次（⌘⌥. / Ctrl+Alt+.）。 |
| **Open Chat in Editor** | 在编辑器标签中打开同一聊天。 |
| **Open Agent TUI in Terminal** | 按检测到的后端打开 Grok Build 或旧版 `cursor-agent` 的交互界面。 |
| **Check Agent CLI Installation** | 后端、版本与 ACP 命令。 |
| **Show Agent Log** | ACP 报文与错误。 |
| **Open Settings** | 扩展设置。 |
| **Clear Saved Permission Choices** | 清除全局「始终允许」记录。 |

---

## 常用设置

| 设置项 | 默认值 | 说明 |
| --- | --- | --- |
| `cursorAgent.executable` | `cursor-agent` | 默认在已安装时优先使用 `grok`。要继续用旧 CLI，请改成旧版路径。 |
| `cursorAgent.acpArgs` | `["acp"]` | 检测到 Grok Build 时，默认参数会改成 `agent stdio`。自定义参数保持原样。 |
| `cursorAgent.defaultMode` | `agent` | 新会话模式：`agent`、`plan`、`ask`。 |
| `cursorAgent.model` | `""` | 模型 ID；空则使用 CLI 默认。 |
| `cursorAgent.autoConnect` | `true` | 打开工作区时后台连接（首次打开聊天更快）。设为 `false` 则仅在打开聊天或发送消息时连接。 |
| `cursorAgent.restoreLastSession` | `false` | 打开时恢复上次会话；可能较慢。 |
| `cursorAgent.compactChat` | `false` | 更紧凑的工具/编辑 UI。 |
| `cursorAgent.autoApprove` | `never` | `never`、`readOnly`、`always`。 |
| `cursorAgent.trustWorkspace` | `false` | 传入 `--trust`。Grok Build 需要把它放在 `agent stdio` 前面。 |
| `cursorAgent.maxContextChars` | `60000` | 单个附件最大字符数。 |
| `cursorAgent.env` | `{}` | 传给智能体进程的额外环境变量。 |

仅 TUI 相关：`extraArgs`、`force`、`terminalLocation`、`autoSubmitSelection`、`bracketedPaste`。

---

## 安全说明

智能体需要读写工作区文件并执行命令，这是设计使然；本扩展不会额外加一层沙箱。权限提示来自智能体；用 **`autoApprove`** 放宽限制是你自己的选择。采纳修改前请看过 diff，只在信任的项目里使用 **`always`**。

---

## 参与开发

### 架构概览

```
src/acp/           JSON-RPC stdio、ACP 客户端、协议类型
src/chat/          会话与对话控制器、上下文、宿主 ↔ webview 消息
src/views/         侧栏与编辑器 webview 宿主
src/webview/       聊天 UI（Markdown、工具、权限、输入区）
src/terminalSession.ts   可选 TUI 与终端配置
```

- 每个扩展宿主一个 ACP 进程（`grok agent stdio` 或旧版 `cursor-agent acp`）；UI 由 `session/update` 驱动（含增量 `tool_call_update`）。
- 未知的更新类型会记录并跳过，避免新版 CLI 把面板搞挂。
- Webview 只收到对话项与用户操作，不直接拿到文件全文或凭据。

### 本地开发

```bash
npm install
npm run compile     # dist/extension.js、dist/webview.js、dist/webview.css
npm run watch
npm run typecheck
npm test            # 单元测试 + 与 test/fixtures/fake-acp-agent.mjs 的集成测试
npm run package     # 在仓库根目录生成 *.vsix
make vsix           # 同上；make help 查看目标
```

按 **F5** 启动扩展开发宿主。集成测试覆盖流式输出、工具、权限、模式/模型、会话、附件、diff 与取消；Webview 测试在 jsdom 中运行 `dist/webview.js`。

---

## 图标与许可

市场与活动栏图标源自 Cursor 应用图标（Cursor 为 Anysphere, Inc. 商标）。扩展仍支持旧版 `cursor-agent` CLI，因此继续使用这些图标。**本项目与 Cursor 无隶属或背书关系。** 需要时可运行 `scripts/make-icon.sh` 重新生成资源。

**许可证：** MIT