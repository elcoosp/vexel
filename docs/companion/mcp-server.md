# Vexel as an MCP server (M99)

The companion can serve **Vexel's safe, indexed workspace context** to any
MCP client (Claude Desktop, Cursor-class IDE agents, …) over the standard
stdio transport. The server is **off by default and read-only by default**:
it exists only while the `vexel-companion mcp-server` process runs, and its
tool catalog is the fixed read-only set.

## Tools

| Tool | Backing wire method | Policy path |
|---|---|---|
| `search` | `search.code` | M71 index + deny globs + secret scan |
| `read_file` | `fs.read` | M16 confinement via FsGuard |
| `pack_context` | `fs.pack` | M16 confinement + fenced pack |
| `git_diff` | `git.diff` | M19 hardened git runner |
| `list_checkpoints` | `checkpoint.list` | M81 shadow-git store |
| `write_file` (opt-in only) | `fs.write` | M17 pipeline + **M74 grant prompt per call** |

Every `tools/call` dispatches through the real service host — the M16
workspace confinement, the M70 trust gate, the M74 grants and the M75 audit
chain apply exactly as they do for the browser path. The host additionally
records one audit row per call with the actor `mcp:<client>`.

## Serving the server (stdio)

Register the command in your MCP client's configuration:

```json
{
  "mcpServers": {
    "vexel": {
      "command": "vexel-companion",
      "args": ["mcp-server"]
    }
  }
}
```

Claude Desktop: `claude_desktop_config.json` (macOS:
`~/Library/Application Support/Claude/`, Windows:
`%APPDATA%\\Claude\\`). Cursor / VS Code: the equivalent `mcp.json` under
the editor's MCP settings. The JSON shape above is the standard MCP stdio
entry every conforming client accepts.

## Per-client configuration

The server loads `~/.config/vexel/mcp-clients.json` (schema
`vexel.mcp-clients/v1`, fail-closed):

```json
{
  "schema": "vexel.mcp-clients/v1",
  "clients": [
    {
      "name": "cursor",
      "transport": "stdio",
      "tokenRef": "companion/cursor",
      "allowWrites": false,
      "requestsPerMinute": 120
    }
  ]
}
```

- `tokenRef` is a **keychain ref** (M86) — a literal `token` field is a
  violation; no secret ever sits in a config file.
- `allowWrites: true` is the only way the `write_file` tool enters the
  catalog, and even then every call still rides the M74 grant gate (the
  permission prompt answers per call — a config flag can never bypass it).
- `requestsPerMinute` (1-600, default 60) drives a per-client token bucket;
  a refused call answers a JSON-RPC error naming the retry window.

## Guarantees

- **Read-only default** — the five read-only tools are the whole catalog
  unless a client config opts in to writes.
- **Policy bypass impossible by construction** — the host never touches the
  filesystem or git; it translates MCP calls to service-host dispatches.
- **Latency overhead < 20 ms** per call for the server layer itself
  (bench-pinned in `packages/core/bench/mcp-server.bench.ts`).

Run `node examples/vexel-mcp-server.mts` for the end-to-end walkthrough
without a daemon.
