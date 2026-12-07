# Pilot

Local-first, **zero-telemetry** multi-agent coding control plane focused on two clean abstractions:

1. **3 Protocols → 3+1 Engines (Reuse First)**
   - **Claude Code** (`claude --input-format stream-json --output-format stream-json --permission-prompts host`)
   - **Codex CLI** (`codex app-server` JSON-RPC 2.0)
   - **Google Antigravity** (`antigravity-acp` / `agy acp` via standard ACP JSON-RPC 2.0)
   - **DeepSeek / Generic APIs** (`dsh --profile acp` via the exact same ACP adapter)

2. **Unified `SurfaceAdapter` (Reuse Your Logged-In Environment Inside the Harness UI)**
   - **Logged-In Browser (`ego-browser`)**: streams live CDP screencast frames into the Harness right pane without creating a blank sandbox kernel; supports click/scroll/type and `handOff` into the Attention Inbox.
   - **Local & Remote CLI (`cli-terminal`)**: local workspace shell + `~/.ssh/config` remote SSH hosts inside the same pane.
   - **Local Desktop (`cua-driver`)**, **Remote Desktop**, and **Real Phone (`iphone-use` / ADB)** share the exact same `SurfaceAdapter` contract and `<SurfaceViewport />` renderer.
   - All attached surfaces are exposed to all 3+1 agents through one local MCP bridge (`/mcp/:threadId`).

## Quick Start

```bash
pnpm install
pnpm dev
```

- Daemon: `http://127.0.0.1:4310` (SQLite WAL at `~/.pilot/pilot.db`)
- Web UI: `http://127.0.0.1:5173` (mobile-responsive for Tailscale access; set `PILOT_HOST=0.0.0.0` and `PILOT_TOKEN=...` for remote auth)
