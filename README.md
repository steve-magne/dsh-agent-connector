# `@dsh-plugins/agent-connector`

DeepSeek Harness (DSH) dual-face Cordis plugin that connects, orchestrates, and streams external AI coding agents—starting with **Google Antigravity CLI (`agy`)**—using your existing local CLI installation and native authentication (`agy acp --login`).

DSH remains the orchestration and interaction layer; `agy` retains its own authentication, subscription quotas (Google AI Pro / Gemini Enterprise / Vertex ADC), models, tools, sandboxes, and session store.

## Capabilities (MVP: `antigravity-cli`)

- **Zero runtime dependencies** — uses only Node.js built-ins and DSH's injected services (`ctx.subprocess`, `ctx.tools`, `ctx.subagents`, `ctx.webServer`).
- **Native authentication reuse** — delegates directly to your `agy acp --login` session without reading or extracting OAuth tokens. DSH's `ctx.subprocess` scrubs `*KEY*`, `*SECRET*`, `*TOKEN*`, `*PASSWORD*`, and `DSH_*` variables unless explicitly opted in via `allowEnvPassthrough`.
- **Dual transport for `agy` (verified on `1.5.21`):**
  - **Primary (ACP):** `agy acp` (JSON-RPC 2.0 over `stdio`) with `session/new`, `session/load`, `session/set_model`, `session/set_config_option` (`mode`, `thought_level`), `session/prompt`, `session/cancel`, `session/request_permission`, and live usage reporting.
  - **NDJSON (`stream-json`):** `agy --output-format=stream-json --mode=... -p=...` (configured via `adapters.antigravity.transport: "ndjson"` or automatically used when `jsonSchema` structured output is requested).
- **Live model discovery:** `agy models` integration via `connector_discover({ include_models: true })` and `GET /agent-connector/api/harnesses/antigravity/models`.
- **DSH integration faces:**
  - **Model-facing tools (`ctx.tools`):** `connector_discover`, `connector_run`, `connector_session_send`, `connector_session_stop`, `connector_sessions`.
  - **Subagent provider (`ctx.subagents`):** `connector:antigravity` (one-shot out-of-process provider).
  - **Web UI (`shell.overlay`) + loopback HTTP API (`/agent-connector/api/*`):** live status drawer, run launcher, offset-polled streaming output, stop control, and resumable session list.

## Installing into a DSH Profile

1. Authenticate `agy` once on your machine:
   ```bash
   agy acp --login
   ```
2. Symlink into your DSH profile's `node_modules`:
   ```bash
   mkdir -p ~/.dsh/profiles/web/node_modules/@dsh-plugins
   ln -s /path/to/dsh-agent-connector \
     ~/.dsh/profiles/web/node_modules/@dsh-plugins/agent-connector
   ```
3. Add the Loader entry to `~/.dsh/profiles/web/cordis.patch.yml`:
   ```yaml
   - insert:
       - id: agent-connector
         name: '@dsh-plugins/agent-connector'
         config:
           # Optional overrides:
           # allowedWorkspaceRoots:
           #   - /Users/you/workspace
           # allowBypassPolicy: false
           # binaries:
           #   antigravity: /Users/you/.gemini/bin/agy
   ```
4. Restart DSH (`dsh web` disables HMR, so plugin changes mount on restart).

## Development & Tests

```bash
npm run check
npm test
```

All CI tests run offline against deterministic fake CLI fixtures ([test/fixtures/fake-agy.mjs](test/fixtures/fake-agy.mjs)) with no credentials or subscriptions required.

## License

MIT
