# pi-mnemosyne

Pi extension for **persistent memory** using [Mnemosyne](https://github.com/christoph00/mnemosyne). Gives your AI coding agent memory that persists across sessions — entirely offline (CLI mode) or centralized via HTTP API (server mode).

## Two modes

### CLI mode (default)

Calls the mnemosyne binary directly. Requires the binary installed locally.

```bash
pi install ./pi-mnemosyne
```

### API mode (shared server)

Calls a remote mnemosyne HTTP API server. All agents (cron, telegram, desktop) share one database.

Configure via `pi.json` in your project root:

```json
{
  "mnemosyne": {
    "apiUrl": "http://server:8080",
    "apiKey": "your-secret-key"
  }
}
```

Or via environment variables:

```bash
export MNEMOSYNE_API_URL=http://server:8080
export MNEMOSYNE_API_KEY=your-secret-key
```

## What it does

- Core memories (tagged `core`) auto-injected into the system prompt
- `memory_recall` / `memory_recall_global` for semantic search
- `memory_store` / `memory_store_global` with optional `core` tagging
- `memory_delete` for removing outdated memories

## Tools

| Tool | Description |
|------|-------------|
| `memory_recall` | Search project memory |
| `memory_recall_global` | Search global memory |
| `memory_store` | Store project memory (optionally core) |
| `memory_store_global` | Store global memory (optionally core) |
| `memory_delete` | Delete memory by ID |

## License

MIT
