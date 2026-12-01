/**
 * Model-facing DSH Tool definitions registered on `ctx.tools`.
 *
 * Uses plain ToolDefinition objects strictly compliant with `@deepseek-ai/dsh-tools`'s
 * `assertSupportedJsonSchema` subset so the plugin keeps zero runtime dependencies.
 */

import { ConnectorError } from "../core/errors.js";

const ANY_JSON_OBJECT_SCHEMA = {
	type: "object",
	additionalProperties: true,
};

function formatRunOutput(run) {
	const lines = [
		`[harness=${run.harnessId} status=${run.status}${run.sessionId ? ` session_id=${run.sessionId}` : ""}]`,
	];
	if (run.finalText) {
		lines.push(run.finalText);
	}
	if (run.diagnostic) {
		lines.push(`Diagnostic: ${run.diagnostic}`);
	}
	return lines.join("\n\n");
}

function assertRunSucceeded(run) {
	if (run.status !== "completed") {
		const msg =
			run.diagnostic ||
			`external agent run ended with status "${run.status}" (${run.stopReason ?? "error"})`;
		throw new ConnectorError("PROCESS_CRASHED", msg, {
			harnessId: run.harnessId,
		});
	}
}

/**
 * Register connector tools onto `ctx.tools` and return a single disposer.
 * @param {object} toolsService - `ctx.tools`
 * @param {import("../core/connector.js").AgentConnector} connector
 */
export function registerConnectorTools(toolsService, connector) {
	const disposers = [];

	disposers.push(
		toolsService.register({
			name: "connector_discover",
			description:
				"Discover installed external coding agent harnesses (e.g., Google Antigravity `agy`), their versions, authentication status, capabilities, and available models.",
			parameters: {
				type: "object",
				properties: {
					refresh: {
						type: "boolean",
						description: "Bypass cached detection and re-probe installed binaries.",
					},
					include_models: {
						type: "boolean",
						description: "Query live `listModels()` on harnesses that support `model_listing`.",
					},
				},
				additionalProperties: false,
			},
			output: {
				schema: {
					type: "object",
					properties: {
						harnesses: {
							type: "array",
							items: ANY_JSON_OBJECT_SCHEMA,
						},
					},
					required: ["harnesses"],
					additionalProperties: false,
				},
				render(_args, value) {
					const summary = value.harnesses
						.map(
							(h) =>
								`- ${h.id} (${h.displayName}): installed=${h.installed} version=${h.version ?? "n/a"} auth=${h.authStatus}${h.authHint ? ` (${h.authHint})` : ""}`,
						)
						.join("\n");
					return [{ type: "text", text: summary || "(no harnesses registered)" }];
				},
			},
			isConcurrencySafe: () => true,
			presentCall() {
				return {
					card: "generic",
					title: "Discover external coding agents",
					kind: "search",
				};
			},
			async execute(args, exec) {
				const harnesses = await connector.discover({
					refresh: args?.refresh === true,
					signal: exec.signal,
				});
				if (args?.include_models === true) {
					for (const h of harnesses) {
						if (h.installed && h.capabilities?.includes("model_listing")) {
							try {
								h.models = await connector.listModels(h.id, { signal: exec.signal });
							} catch {
								h.models = [];
							}
						}
					}
				}
				return { harnesses };
			},
		}),
	);

	disposers.push(
		toolsService.register({
			name: "connector_run",
			description:
				"Delegate a coding task to an external AI coding agent harness (such as `antigravity` via `agy`) using the user's native CLI authentication and working directory.",
			parameters: {
				type: "object",
				properties: {
					prompt: {
						type: "string",
						description: "Task instructions to send to the external agent.",
					},
					cwd: {
						type: "string",
						description:
							"Absolute working directory for the external agent. Defaults to the configured workspace when omitted.",
					},
					harness: {
						type: "string",
						description:
							"Optional harness ID (`antigravity`, ...). Auto-selects the highest-priority authenticated harness if omitted.",
					},
					model: {
						type: "string",
						description: "Optional model ID supported by the chosen harness.",
					},
					effort: {
						type: "string",
						enum: ["low", "medium", "high", "xhigh"],
						description: "Optional reasoning effort / thinking level.",
					},
					permission_policy: {
						type: "string",
						enum: ["read-only", "workspace-write", "prompt", "bypass"],
						description: "Tool permission policy for the external agent.",
					},
					create_session: {
						type: "boolean",
						description:
							"Persist a resumable connector session (default true). Set false for strictly one-shot runs.",
					},
					timeout_ms: {
						type: "number",
						description: "Optional per-turn timeout in milliseconds.",
					},
				},
				required: ["prompt"],
				additionalProperties: false,
			},
			output: {
				schema: ANY_JSON_OBJECT_SCHEMA,
				render(_args, value) {
					return [{ type: "text", text: formatRunOutput(value) }];
				},
			},
			isConcurrencySafe: () => true,
			presentCall(args) {
				const target = args?.harness || "auto";
				return {
					card: "generic",
					title: `Run external agent (${target})`,
					kind: "execute",
				};
			},
			async execute(args, exec) {
				const run = await connector.runSync(
					{
						harness: args?.harness,
						prompt: args?.prompt,
						cwd: args?.cwd,
						model: args?.model,
						effort: args?.effort,
						permissionPolicy: args?.permission_policy,
						createSession: args?.create_session,
						timeoutMs: args?.timeout_ms,
					},
					{ signal: exec.signal },
				);
				assertRunSucceeded(run);
				return run;
			},
		}),
	);

	disposers.push(
		toolsService.register({
			name: "connector_session_send",
			description:
				"Continue an existing external agent session by sending a follow-up prompt.",
			parameters: {
				type: "object",
				properties: {
					session_id: {
						type: "string",
						description: "Connector session ID returned by a prior `connector_run`.",
					},
					prompt: {
						type: "string",
						description: "Follow-up prompt for the existing session.",
					},
					model: {
						type: "string",
						description: "Optional model override for this turn.",
					},
					permission_policy: {
						type: "string",
						enum: ["read-only", "workspace-write", "prompt", "bypass"],
					},
					timeout_ms: {
						type: "number",
					},
				},
				required: ["session_id", "prompt"],
				additionalProperties: false,
			},
			output: {
				schema: ANY_JSON_OBJECT_SCHEMA,
				render(_args, value) {
					return [{ type: "text", text: formatRunOutput(value) }];
				},
			},
			isConcurrencySafe: () => true,
			presentCall(args) {
				return {
					card: "generic",
					title: `Continue external session ${String(args?.session_id ?? "").slice(0, 8)}`,
					kind: "execute",
				};
			},
			async execute(args, exec) {
				const { done } = await connector.resumeSession(
					args?.session_id,
					args?.prompt,
					{
						signal: exec.signal,
						input: {
							model: args?.model,
							permissionPolicy: args?.permission_policy,
							timeoutMs: args?.timeout_ms,
						},
					},
				);
				const run = await done;
				assertRunSucceeded(run);
				return run;
			},
		}),
	);

	disposers.push(
		toolsService.register({
			name: "connector_session_stop",
			description: "Abort an active external agent run or session turn.",
			parameters: {
				type: "object",
				properties: {
					target_id: {
						type: "string",
						description: "Active runId or sessionId to cancel.",
					},
				},
				required: ["target_id"],
				additionalProperties: false,
			},
			output: {
				schema: ANY_JSON_OBJECT_SCHEMA,
				render(_args, value) {
					return [
						{
							type: "text",
							text: `Stopped active external run ${value.stopped}`,
						},
					];
				},
			},
			isConcurrencySafe: () => true,
			async execute(args) {
				return connector.stopRun(args?.target_id);
			},
		}),
	);

	disposers.push(
		toolsService.register({
			name: "connector_sessions",
			description:
				"List persisted external coding agent sessions managed by dsh-agent-connector.",
			parameters: {
				type: "object",
				properties: {},
				additionalProperties: false,
			},
			output: {
				schema: {
					type: "object",
					properties: {
						sessions: {
							type: "array",
							items: ANY_JSON_OBJECT_SCHEMA,
						},
					},
					required: ["sessions"],
					additionalProperties: false,
				},
				render(_args, value) {
					if (value.sessions.length === 0) {
						return [{ type: "text", text: "(no external agent sessions)" }];
					}
					const lines = value.sessions.map(
						(s) =>
							`- ${s.id} [${s.harnessId}] status=${s.status} turns=${s.turnCount} cwd=${s.cwd}`,
					);
					return [{ type: "text", text: lines.join("\n") }];
				},
			},
			isConcurrencySafe: () => true,
			async execute() {
				const sessions = await connector.listSessions();
				return { sessions };
			},
		}),
	);

	return () => {
		for (const dispose of disposers) {
			try {
				dispose();
			} catch {
				// Ignore double-dispose
			}
		}
	};
}
