/**
 * `@dsh-plugins/agent-connector` — DSH host half.
 *
 * Connects DeepSeek Harness to external coding agent harnesses
 * (MVP: Google Antigravity + Gemini CLI) using the user's native CLI
 * installation and authentication.
 *
 * Required Cordis service: `subprocess`.
 * Optional Cordis integrations attached via `ctx.inject(...)`:
 * - `tools`      -> global `connector_*` tools
 * - `subagents`  -> `connector:<id>` out-of-process SubagentProviders
 * - `webServer`  -> loopback `/agent-connector/api/*` HTTP surface
 */

import { createDefaultAdapters } from "./adapters/index.js";
import { AgentConnector } from "./core/connector.js";
import { API_PREFIX, createHttpHandler } from "./dsh/http.js";
import { registerSubagentProviders } from "./dsh/subagent-provider.js";
import { registerConnectorTools } from "./dsh/tools.js";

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
	const handleHttp = createHttpHandler(connector, {
		listWorkspaces: deps.listWorkspaces,
	});
	return { connector, handleHttp };
}

/**
 * Cordis plugin entry point.
 */
export function apply(ctx, config = {}) {
	const { connector, handleHttp } = createAgentConnectorController({
		spawn: (spec) => ctx.subprocess.spawn(spec),
		resolveExecutable: (command, env, signal) =>
			ctx.subprocess.resolveExecutable(command, env, signal),
		config,
		listWorkspaces: () => {
			const registry = ctx.get?.("workspaceRegistry");
			if (!registry || typeof registry.list !== "function") return [];
			return registry.list();
		},
	});

	void connector.init().catch(() => {});

	const disposers = [];

	if (typeof ctx.inject === "function") {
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
		void connector.shutdown();
	});
}

export { AgentConnector } from "./core/connector.js";
export { ConnectorError } from "./core/errors.js";
export { createDefaultAdapters } from "./adapters/index.js";
