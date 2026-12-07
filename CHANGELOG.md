# Changelog

## 0.2.0

Rewritten from a terminal wrapper into a native ACP (Agent Client Protocol) client — the same integration model
Zed uses for Cursor.

- **Sidebar chat + editor panel** backed by `cursor-agent acp` over JSON-RPC 2.0 on stdio.
- Streaming transcript: agent Markdown, collapsible reasoning, tool call cards with input/output/file links,
  plans, notices.
- Inline **permission cards** (`allow once`/`always`/`reject`), with optional `autoApprove` policy.
- **Diff review** for `edit` tool calls in the native diff editor.
- Mode (`agent`/`plan`/`ask`) and model pickers; `session/set_mode` + `session/set_model`.
- Session list/create/load, optional restore of the last session per workspace, transcript replay on load.
- Context attachments: selection, active file as `resource_link`, diagnostics, removable chips.
- Client-side fs and terminal implementations (`fs/read_text_file`, `fs/write_text_file`, `terminal/*`).
- Cancellation through `session/cancel`, with pending permissions answered `cancelled` per the spec.
- Kept as an escape hatch: `Open Agent TUI in Terminal` plus a `Cursor Agent` terminal profile.
- Tests: unit arg-builder checks and an end-to-end suite against a fake ACP agent.

## 0.1.0

- Initial release: right-side interactive `cursor-agent` terminal, selection hand-off, streaming `--print` runs,
  session/resume/interrupt commands and a status bar.
