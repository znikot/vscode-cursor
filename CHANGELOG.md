# Changelog

## 0.1.0

- Interactive `cursor-agent` terminal in the right-hand editor group (tab/panel optional).
- Send selection (`@file:line` + fenced code) and `@file` references to the agent, with bracketed-paste support.
- New session / resume / restart / interrupt commands, status bar indicator and a terminal profile.
- Headless `--print --output-format stream-json` runs streamed into a log output channel, cancellable
  (kills the process group).
- Settings for executable path, mode, model, force/auto-review, sandbox, trust, MCP approval, env and output format.
- `cursor-agent --version` check with install guidance.
