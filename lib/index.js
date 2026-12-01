/**
 * `@dsh-plugins/agent-connector` — DSH host half.
 *
 * Two faces share one Google Antigravity connection:
 * - the `google-antigravity` LLM provider puts the account's `agy models`
 *   catalog in the composer model picker and streams chat turns through the
 *   local CLI;
 * - the Settings page manages the CLI installation and the Google sign-in.
 *
 * The original connector remains available to the model as `connector_*`
 * tools and as the `connector:antigravity` subagent provider.
 *
 * Required Cordis service: `subprocess`.
 * Optional Cordis integrations attached via `ctx.inject(...)`:
 * - `llm`        -> `google-antigravity` LLM provider route
 * - `tools`      -> global `connector_*` tools
 * - `subagents`  -> `connector:<id>` out-of-process SubagentProviders
 * - `webServer`  -> loopback `/agent-connector/api/*` HTTP surface
 */

import { createDefaultAdapters } from "./adapters/index.js";
import { AntigravityLoginManager } from "./auth/login.js";
import { AgentConnector } from "./core/connector.js";
import { AntigravityConnection } from "./core/connection.js";
import { API_PREFIX, createHttpHandler } from "./dsh/http.js";
import { registerSubagentProviders } from "./dsh/subagent-provider.js";
import { registerConnectorTools } from "./dsh/tools.js";
import {
	ANTIGRAVITY_PROVIDER,
	AntigravityLlmAdapter,
} from "./llm/antigravity-adapter.js";

export const name = "agent-connector";
export const inject = ["subprocess"];

/**
 * Factory decoupled from Cordis for unit/integration testing.
 */
export function createAgentConnectorController(deps) {
	const connector = new AgentConnector({
		spawn: deps.spawn,
		resolveExecutable: deps.resolveExecutable,
		config: deps.config,
		adapters: deps.adapters ?? createDefaultAdapters(),
		env: deps.env,
		now: deps.now,
	});

	let adapter;
	const connection =
		deps.connection ??
		new AntigravityConnection({
			spawn: deps.spawn,
			resolveExecutable: deps.resolveExecutable,
			config: connector.config,
			env: deps.env,
			now: deps.now,
			onChange: () => adapter?.refreshRegistration(),
		});

	adapter =
		deps.llmAdapter ??
		new AntigravityLlmAdapter({
			connection,
			spawn: deps.spawn,
			resolveExecutable: deps.resolveExecutable,
			config: connector.config,
			env: deps.env,
			getSessionCwd: deps.getSessionCwd,
			logger: deps.logger,
		});

	const login =
		deps.login ??
		new AntigravityLoginManager({
			spawn: deps.spawn,
			resolveExecutable: deps.resolveExecutable,
			config: connector.config,
			env: deps.env,
			now: deps.now,
			logger: deps.logger,
			onSuccess: () => {
				connection.invalidate();
				adapter.refreshRegistration();
			},
		});

	const handleHttp = createHttpHandler(connector, {
		listWorkspaces: deps.listWorkspaces,
		connection,
		login,
	});

	return { connector, connection, adapter, login, handleHttp };
}

/**
 * Cordis plugin entry point.
 */
export function apply(ctx, config = {}) {
	const { connector, connection, adapter, login, handleHttp } =
		createAgentConnectorController({
			spawn: (spec) => ctx.subprocess.spawn(spec),
			resolveExecutable: (command, env, signal) =>
				ctx.subprocess.resolveExecutable(command, env, signal),
			config,
			logger: ctx.logger,
			getSessionCwd: (sessionId) => {
				if (!sessionId) return undefined;
				const sessions = ctx.get?.("sessions");
				if (!sessions || typeof sessions.get !== "function") return undefined;
				const session = sessions.get(sessionId);
				return session?.header?.cwd;
			},
			listWorkspaces: () => {
				const registry = ctx.get?.("workspaceRegistry");
				if (!registry || typeof registry.list !== "function") return [];
				return registry.list();
			},
		});

	void connector.init().catch(() => {});
	// Warm the model catalog so the first composer opening is not the first
	// `agy models` call. The probe is cached and shared with Settings.
	void connection.probe().catch(() => {});

	const disposers = [];

	if (typeof ctx.inject === "function") {
		disposers.push(
			ctx.inject(["llm"], (llmCtx) => {
				const handle = llmCtx.llm.registerAdapter([ANTIGRAVITY_PROVIDER], adapter);
				adapter.setRegistration(handle);
				return () => {
					adapter.setRegistration(null);
					try {
						handle();
					} catch {
						// The registration may already be disposed with the fiber.
					}
				};
			}),
		);

		if (connector.config.registerTools) {
			disposers.push(
				ctx.inject(["tools"], (toolsCtx) =>
					registerConnectorTools(toolsCtx.tools, connector),
				),
			);
		}
		if (connector.config.registerSubagentProviders) {
			disposers.push(
				ctx.inject(["subagents"], (subCtx) =>
					registerSubagentProviders(subCtx.subagents, connector),
				),
			);
		}
		disposers.push(
			ctx.inject(["webServer"], (webCtx) =>
				webCtx.webServer.register({
					kind: "prefix",
					path: API_PREFIX,
					handler: (req, res) => {
						void handleHttp(req, res);
					},
				}),
			),
		);
	}

	ctx.on("dispose", () => {
		for (const dispose of disposers) {
			try {
				dispose?.();
			} catch {
				// Ignore
			}
		}
		try {
			login.dispose();
		} catch {
			// Ignore
		}
		connection.invalidate();
		void connector.shutdown();
	});
}

export { AgentConnector } from "./core/connector.js";
export { AntigravityConnection } from "./core/connection.js";
export { AntigravityLoginManager } from "./auth/login.js";
export { ANTIGRAVITY_PROVIDER, AntigravityLlmAdapter } from "./llm/antigravity-adapter.js";
export { ConnectorError } from "./core/errors.js";
export { createDefaultAdapters } from "./adapters/index.js";
