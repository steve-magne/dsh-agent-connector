# `@dsh-plugins/agent-connector`

DeepSeek Harness (DSH) dual-face Cordis plugin for the **Google Antigravity CLI
(`agy`)**. It has two connected jobs:

1. **Connect a Google account** from the DSH Settings modal, under **Settings →
   Google**. This page manages only the local CLI installation and the
   interactive Google sign-in.
2. **Use the models that account serves** directly in the chat composer. Once
   signed in, the plugin registers the `google-antigravity` LLM provider and
   the composer model picker lists the live `agy models` catalog.

The account, subscription quota, models, tools, sandboxes, and conversation
store all remain owned by `agy`; the plugin never reads, exports, or stores
OAuth tokens.

## What changed in 0.2

- The floating **External Agents** drawer and its run/session UI are gone.
- The connection lives in **Settings → Google** and only signs in.
- Google models are a first-class DSH LLM provider, selectable from the chat
  model picker like any other model.
- The original programmatic connector remains available: the model-facing
  `connector_*` tools and the `connector:antigravity` subagent provider are
  still registered unless the plugin config disables them.

## Requirements

- A local installation of the Antigravity CLI (`agy`, verified against
  `1.5.21`) and an authenticated Google account (Google AI Pro / Gemini
  Enterprise) **or** another authentication path `agy` supports.
- DSH `0.1.1-rc.2`-compatible web profile (`llm`, `subprocess`, `tools`,
  `subagents`, `webServer` services).

## Installation

1. Install the CLI and sign in once (the Settings page can also start the
   sign-in for you):

   ```bash
   agy acp --login
   ```

2. Symlink the package into the profile's `node_modules`:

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
           # Optional:
           # binaries:
           #   antigravity: /Users/you/.gemini/bin/agy
   ```

4. Restart DSH. The web surface disables HMR/config watching, so plugin changes
   mount on the next harness start.

## Using it

1. Open **Settings → Google**.
2. Click **Connect Google account**.
3. Open the displayed Google consent link, approve access, then paste the
   authorization code (or the complete callback URL) back into Settings and
   click **Finish connection**.
4. The page reports **Google account connected** and the models it found.
5. Open the chat composer's model picker and choose a **Google Antigravity**
   model.

If the account was already signed in through the CLI, Settings shows the
connection immediately; **Refresh** re-probes `agy models`, and **Reconnect**
starts a fresh sign-in without touching the existing token until it succeeds.

## How a Google model turn works

The provider is intentionally a thin bridge, not a second agent runtime:

- `ctx.llm.registerAdapter(["google-antigravity"], adapter)` publishes the
  provider route. `listModels()` probes `agy models` (cached for 60 s) and only
  advertises models while the account is signed in.
- `resolveModel()` reports the model name and an estimated context window
  (1,000,000 for Gemini ids, 200,000 for Claude ids, configurable with
  `modelContextWindow`). It advertises no selectable reasoning levels because
  the `agy` model id itself already names the effort
  (`gemini-4-neon-high`, `gemini-4-neon-low`, …).
- One `stream()` call runs one headless `agy` turn in the **DSH session's
  working directory**:
  `agy --output-format=stream-json --disable-slash-commands --mode=auto
  --sandbox --model=<id>` with the transcript on stdin.
- `step_update.text_delta` events become harness `text-delta` chunks; the
  terminal `result.usage` becomes a `usage` chunk; the `result.status` decides
  `{kind: "stop"}` or a terminal error. Cancel/abort terminates the CLI process
  tree.
- The conversation is replayed as a readable transcript on every turn. The
  CLI's own saved conversations are not resumed, so history cannot diverge
  when a session is compacted, branched, or restored from disk.

### Deliberate limitations

- **DSH tools are not forwarded.** `agy` is its own agent with its own toolset;
  it cannot call DSH's `bash`/`read`/`edit` implementations, and the harness
  cannot execute tool calls it never sees. Google-model conversations therefore
  use the CLI's tools in the session workspace. If you need DSH's own tool loop,
  use a native DSH model (or delegate explicitly through `connector_run`).
- **The harness system prompt is not forwarded** for ordinary conversation
  turns. It is the tool-oriented DSH prompt and would describe tools this route
  cannot call. It *is* forwarded for the auxiliary session-title call, whose
  entire instruction lives in the system slot. Set `forwardSystem: true` to
  always forward it, or `false` to never do so.
- **Text only.** Model metadata declares `inputModalities: ["text"]`; the
  harness projects image attachments to deterministic placeholders before they
  reach this route.
- **Not an OpenAI-compatible endpoint.** There is no HTTP `/v1` surface here;
  the adapter is a DSH-internal bridge to the local CLI.
- **Estimated context windows.** `agy models` does not disclose capacity, so
  the adapter uses the documented Gemini/Claude estimates.

## Configuration

All fields are optional; the defaults are safe.

```yaml
- id: agent-connector
  name: '@dsh-plugins/agent-connector'
  config:
    binaries:
      antigravity: /Users/you/.gemini/bin/agy
    antigravityMode: auto        # auto | accept-edits | plan
    antigravitySandbox: true     # pass --sandbox to the CLI
    modelTimeoutMs: 600000       # one Google model turn
    loginTimeoutMs: 600000       # interactive sign-in window
    modelContextWindow: 1000000  # fallback for non-Claude ids
    forwardSystem: null          # null = title calls only; true | false
    registerTools: true          # model-facing connector_* tools
    registerSubagentProviders: true
    allowEnvPassthrough:
      antigravity: [GEMINI_API_KEY]  # explicit opt-in, scrubbed by default
    extraArgs:
      antigravity: ["--verbose"]
```

`allowEnvPassthrough` exists for deployments that authenticate `agy` through an
explicit environment variable. DSH's subprocess seam removes credential-shaped
environment names from the inherited child environment unless they are listed
here.

## Web API (loopback only)

The Settings page talks to `/agent-connector/api/*`:

| Method | Path | Purpose |
| --- | --- | --- |
| `GET` | `/connection` | cached installation/auth/model facts; `?refresh=1` re-probes |
| `POST` | `/login/start` | start `agy acp --login`, return the consent URL |
| `GET` | `/login/<id>` | poll one sign-in flow |
| `POST` | `/login/<id>/code` | submit the authorization code or callback URL |
| `POST` | `/login/<id>/cancel` | terminate the sign-in process |
| `GET` | `/harnesses` | legacy connector discovery (kept for API compatibility) |
| `GET/POST/DELETE` | `/runs`, `/sessions`, `/harnesses/<id>/models` | legacy external-agent surface, no longer rendered by this plugin |

Every route enforces the loopback Host allowlist (`localhost` / `127.0.0.1` /
`::1`), a 64 KiB request-body cap, and `application/json` on JSON POSTs. The
start/code/cancel routes are addition-only: the authorization code is written
to the child's stdin and is never echoed, logged, or returned.

## Development

```bash
npm run check
npm test
```

The suite runs offline against a deterministic fake CLI
(`test/fixtures/fake-agy.mjs`): model catalog parsing, one streamed turn,
authentication-failure classification, the interactive login state machine,
the loopback HTTP surface, and the browser bundle's `settings.section`
contract. A real-CLI smoke test is not part of CI because it needs a signed-in
account.

## Security posture

- The plugin registers loopback HTTP routes on the harness web server, which
  binds loopback by default and ships without auth by design. Do not widen the
  bind without adding authentication first.
- `agy` executes with the full privileges of the harness process. Google-model
  turns run with `--sandbox` by default, in the DSH session's working directory,
  with approval behavior owned by the CLI (not by DSH's permission presets).
  Setting `antigravitySandbox: false` or `antigravityMode: accept-edits` widens
  what a model turn can do; do it deliberately.
- The plugin never reads OAuth token files. Sign-in is delegated to
  `agy acp --login`; tokens live in the CLI's own keychain/file store.

## License

MIT
