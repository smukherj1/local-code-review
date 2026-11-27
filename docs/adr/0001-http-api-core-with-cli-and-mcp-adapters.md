# Local HTTP API as the protocol core, with CLI and MCP as adapters

To stay agent-agnostic (Claude Code, Codex, opencode, Antigravity, pi, ...), the server's local HTTP/JSON API is the single source of truth for agent interaction. Two thin adapters sit on top of it: an `lcr` CLI and an MCP server. The CLI is the universal path, since every coding agent can run shell commands, including agents like pi that deliberately don't support MCP. MCP gives first-class tools to agents that support it. Both wrap the same API so their behaviour can't drift.

## Considered Options

- **MCP only**: excludes agents without MCP support and ties the protocol to MCP's evolution.
- **CLI only**: works everywhere, but agents that prefer structured tools get a worse experience, and there's no stable programmatic contract for future integrations.
