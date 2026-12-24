# Grok Build 兼容，并继续支持旧版 Cursor CLI

日期：2026-12-24

## 背景

`vscode-cursor` 目前按旧版 `cursor-agent` 启动：默认命令是 `cursor-agent`，ACP 参数是 `acp`。Cursor CLI 已换成 Grok Build。本机上 `~/.local/bin/cursor-agent` 和 `~/.local/bin/grok` 都指向 `~/.grok/bin/agent-host`（Grok Build 2.0.25）。旧版二进制仍在 `~/.local/share/cursor-agent/versions/`。

扩展日志显示当前面板已经连上 Grok：`cursor-agent 2.0.25`，`session ready` 的模式是 `default`。基础聊天能通，但 Grok 为兼容 Cursor 客户端发出的阻塞方法没有被回答。

截图里的「Ask 2 questions / failed」与同一时段日志一致：

- `client has no x.ai/ask_user_question; its questions go out as cursor/ask_question`
- `Failed to reach the client for user question: Method not supported: cursor/ask_question`
- 随后 `Method not supported: _x.ai/exit_plan_mode`，以及 `cursor/create_plan not answered`

## 目标

- 继续兼容旧版 `cursor-agent`（`acp`、Cursor 登录、`~/.cursor` 会话与计划）。
- 增加 Grok Build 支持，并作为默认主流后端。
- 识别「名叫 cursor-agent、实际是 Grok」的安装，避免按旧 CLI 处理。

## 非目标

- 不合并 Cursor 与 Grok 的历史会话。两边存储本来就分开。
- 第一期不实现完整的 `x.ai/*` 原生交互。Grok 在客户端未声明 `x.ai/ask_user_question` 时，会回退到 Cursor 扩展方法。先把这套共享方法做完整。
- 不改扩展 ID、命令 ID 和设置前缀 `cursorAgent.*`，避免已有配置失效。

## 实测差异

| 项目 | 旧版 cursor-agent 2026.12.04 | Grok Build 2.0.25 |
| --- | --- | --- |
| ACP 启动 | `cursor-agent acp` | 文档命令是 `grok agent stdio`。`grok acp` 目前能握手，但 `grok help acp` 报未知子命令，不能作为长期约定 |
| 版本输出 | `2026.12.04-3564be9` | `grok 2.0.25 (...)` |
| 登录方法 | `cursor_login` | `cached_token`、`grok.com` |
| 模式 ID | `agent` / `plan` / `ask` | `default` / `plan` / `ask`。`session/set_mode` 接受 `agent` |
| 模型与 Fast | `session/set_model`、`session/set_config_option` 可用 | 同样可用。文档里的 `{ "value": "..." }` 对象形式会被拒绝，字符串值可用 |
| 会话列表 | `session/list` 可用 | `session/list` 可用，但是另一套存储 |
| 提问 | 客户端必须回答 `cursor/ask_question` | 未声明 x.ai 能力时同样发 `cursor/ask_question` |
| 计划审批 | `cursor/create_plan` | 先试 `_x.ai/exit_plan_mode`，失败后再试 `cursor/create_plan` |
| 计划文件 | `~/.cursor/plans/*.plan.md` | 本次失败会话仍写出了 `~/.cursor/plans/merge-upstream-plume.plan.md` |
| 套餐用量 | 扩展读 cursor.com | `grok usage --json` 返回 `plan`、`usedPercent`、`resetsAt` |
| `--trust` | 旧 CLI 支持 | `grok acp --trust` 可以完成 initialize |

扩展当前只处理了通知 `cursor/update_todos`。未注册的请求会直接返回 `Method not supported`。

旧版 Cursor CLI 同样会发 `cursor/ask_question` 和 `cursor/create_plan`。补上这两个方法，两边都能用。

## 方案

推荐方案：增加后端探测层，默认走 Grok，旧 CLI 作为回退；协议上优先实现两边共用的 Cursor 扩展方法。

备选方案：

1. 只改默认命令为 `grok agent stdio`。实现快，但 `cursor-agent` 若仍指向 Grok，或用户继续用旧 CLI，都会再次踩启动参数和模式 ID。
2. 同时实现 `x.ai/ask_user_question` 与 `_x.ai/exit_plan_mode`。更贴近 Grok 原生协议，但当前客户端走的是 Cursor 回退路径，第一期收益小，且旧 CLI 用不到。

### 1. 后端探测与启动

新增可单测的探测模块，输入是用户设置和 `--version` 输出：

- 设置了 `cursorAgent.executable` 且不是默认值时，尊重该路径。
- 默认为自动：先找 `grok`，找不到再找旧版 `cursor-agent`。
- 用版本输出判断后端，不靠文件名。`grok 2.x` 视为 Grok；`YYYY.MM.DD-hash` 视为旧 CLI。
- Grok 的 ACP 参数用 `agent stdio`。旧 CLI 继续用 `acp`。
- 用户改过 `cursorAgent.acpArgs` 时，保留用户参数。
- `cursorAgent.trustWorkspace` 仍追加 `--trust`。

### 2. 共享的阻塞交互

在 ACP 客户端注册：

- `cursor/ask_question`：在聊天里展示问题卡片，支持单选、多选、跳过和取消。回答里带回 `questionId` 与 `selectedOptionIds`。
- `cursor/create_plan`：展示计划审批卡片，接受、拒绝或取消。接受后沿用现有计划文件关联。

Grok 工具卡片里的原始输入可能是 `question` / `label`，没有选项 id。卡片展示继续用现有工具渲染。真正要回答的是 ACP 请求，按 Cursor 文档的 `prompt`、`id`、`allowMultiple` 解析。若实际载荷缺 id，用稳定的回退 id，并在测试里固定下来。实现前用一次真实请求核对字段。

取消当前回合时，未回答的问题和计划审批返回 `cancelled`。

### 3. 模式与文案

- 设置里的 `agent` 在 Grok 上对应广告出来的 `default`。界面继续显示 Agent。
- Build Plan 继续调用 `session/set_mode` 的 `agent`。实测 Grok 接受这个值。
- 启动失败、未登录、信任工作区的提示按后端区分：Grok 用 `grok login`，旧 CLI 用 `cursor-agent login`。
- 扩展在 initialize 之后，如果后续请求因未认证失败，再按后端调用 `authenticate`。当前本机已登录时，不先调 `authenticate` 也能 `session/new`。

### 4. 用量、终端和文档

- Grok 后端的套餐条改为读取 `grok usage --json`，映射到现有 `usedPercent` 展示。旧 CLI 继续走 cursor.com。日志不打印令牌。
- 终端 TUI 参数按后端生成。Grok 没有旧 CLI 的 `--plan`，计划模式用 Grok 自己的参数。
- 更新 `README.md`、`README.zh-CN.md`、设置说明和 CLI 检查命令，默认介绍 Grok Build，并保留旧 CLI 的安装与路径说明。

## 主要改动位置

- `src/config.ts`、`src/agentArgs.ts`、`src/extension.ts`：探测、启动参数、CLI 检查
- `src/acp/client.ts`、`src/acp/protocol.ts`：注册阻塞方法
- `src/chat/controller.ts`、`src/chat/items.ts`、`src/chat/protocol.ts`、`src/webview/main.ts`：问题卡片和计划审批
- `src/cursor/planUsage.ts` 或新的用量模块：按后端取套餐
- `src/terminalSession.ts`：TUI 参数
- `package.json`、两份 README、`CHANGELOG.md`
- 单测：探测、参数、问题与计划响应、模式别名、用量解析
- 集成测试的假 ACP 进程补上这两个阻塞方法

## 验收

- 默认安装下，扩展启动 Grok Build，能新建会话、切换模型、恢复 Grok 会话。
- 把 `cursorAgent.executable` 指到旧版 `cursor-agent` 后，仍用 `acp` 启动，旧会话列表还在。
- `cursor-agent` 实际是 Grok 时，按 Grok 处理，而不是按旧 CLI 处理。
- Agent 提问时出现可回答的卡片，回答后回合继续。跳过或取消不会让工具一直挂起。
- 计划模式结束后出现审批，接受后计划文件仍能打开。
- Grok 用量条显示 `grok usage` 的百分比。旧 CLI 仍显示 Cursor 套餐。
- 相关单测通过。界面改动需要在扩展开发宿主里实际点一次提问和计划审批。

## 风险

- Grok 回退请求的字段若与 Cursor 文档不完全一致，问题卡片会答非所问。先抓一次真实请求再写解析。
- 自动改默认后端后，历史菜单会变成 Grok 会话。旧 Cursor 会话还在，只是要手动把可执行文件指回旧 CLI 才能列出。
- `grok acp` 目前可用，但不是文档入口。实现应使用 `grok agent stdio`。
