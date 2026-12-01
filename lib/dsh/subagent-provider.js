/**
 * Out-of-process `SubagentProvider` bridge for `@deepseek-ai/dsh-subagent`.
 *
 * Registers `connector:<harnessId>` providers with `NO_START_CAPABILITIES`
 * so DSH's `dsh-tool-subagent` / `dsh-tool-workflow` can delegate one-shot
 * tasks to external coding agents without duplicating subagent lifecycle logic.
 */

import { ConnectorError, limitDiagnostic, validateWorkspaceCwd } from "../core/errors.js";

const NO_START_CAPABILITIES = Object.freeze({
	outputSchema: false,
	depthLimit: false,
	toolFilter: false,
	persona: false,
});

function extractPromptText(blocks) {
	if (typeof blocks === "string") return blocks;
	if (!Array.isArray(blocks)) return "";
	return blocks
		.map((b) => (b && b.type === "text" && typeof b.text === "string" ? b.text : ""))
		.filter(Boolean)
		.join("\n");
}

function mapStopReason(status, stopReason) {
	if (stopReason === "completed" || status === "completed") return "completed";
	if (stopReason === "aborted" || status === "aborted") return "aborted";
	if (stopReason === "max-tokens") return "max-tokens";
	if (stopReason === "refusal") return "refusal";
	return "error";
}

/**
 * Register one `SubagentProvider` per enabled adapter on `ctx.subagents`.
 * @param {object} subagentsService - `ctx.subagents`
 * @param {import("../core/connector.js").AgentConnector} connector
 */
export function registerSubagentProviders(subagentsService, connector) {
	const disposers = [];

	for (const adapter of connector.registry.listAdapters()) {
		const harnessId = adapter.meta.id;
		const providerName = `connector:${harnessId}`;

		const dispose = subagentsService.registerProvider({
			name: providerName,
			capabilities: NO_START_CAPABILITIES,
			inheritsParentContext: false,

			async start(request) {
				const promptText = extractPromptText(request.prompt);
				const parentCwd = request.parent?.session?.cwd;
				const candidateCwd = connector.config.defaultCwd ?? parentCwd;
				const cwd = validateWorkspaceCwd(
					candidateCwd,
					connector.config.allowedWorkspaceRoots,
				);

				let settledText = "";
				let settledStopReason = "completed";
				let settledDiagnostic;

				const { run, done } = await connector.startRun(
					{
						harness: harnessId,
						prompt: promptText,
						cwd,
						model: request.agentOptions?.model,
						createSession: false,
					},
					{
						signal: request.signal,
						onEvent(ev) {
							if (ev.type === "text.delta" && typeof ev.text === "string") {
								settledText += ev.text;
							}
						},
					},
				);

				const resultPromise = done.then(
					(finalRun) => ({
						output: finalRun.finalText
							? [{ type: "text", text: finalRun.finalText }]
							: [],
						...(finalRun.diagnostic ? { diagnostic: finalRun.diagnostic } : {}),
						stopReason: mapStopReason(finalRun.status, finalRun.stopReason),
					}),
					(error) => {
						const isAborted =
							request.signal?.aborted ||
							(error instanceof ConnectorError && error.code === "TURN_ABORTED");
						settledStopReason = isAborted ? "aborted" : "error";
						settledDiagnostic = limitDiagnostic(error?.message ?? String(error));
						return {
							output: settledText ? [{ type: "text", text: settledText }] : [],
							...(settledDiagnostic ? { diagnostic: settledDiagnostic } : {}),
							stopReason: settledStopReason,
						};
					},
				);

				let disposalPromise;
				return {
					id: run.runId,
					localAgent: undefined,
					result: resultPromise,
					dispose() {
						if (disposalPromise !== undefined) return disposalPromise;
						try {
							connector.stopRun(run.runId);
						} catch {
							// Already settled
						}
						disposalPromise = resultPromise.then(() => undefined);
						return disposalPromise;
					},
				};
			},
		});

		disposers.push(dispose);
	}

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
