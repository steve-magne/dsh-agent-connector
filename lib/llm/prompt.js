/**
 * Provider-neutral conversation → single text prompt.
 *
 * The Antigravity CLI is an agent, not an HTTP chat endpoint: it takes one
 * prompt and runs its own loop. The adapter therefore replays the DSH message
 * history as a readable transcript instead of pretending to speak the
 * provider's wire protocol. DSH tool schemas are deliberately NOT forwarded:
 * the CLI owns its own toolset, so offering a second, unenforced one would
 * only produce tool calls the harness never sees.
 */

function renderBlocks(blocks) {
	const parts = [];
	for (const block of Array.isArray(blocks) ? blocks : []) {
		switch (block?.type) {
			case "text":
				if (typeof block.text === "string" && block.text.length > 0) {
					parts.push(block.text);
				}
				break;
			case "tool-call": {
				const name = typeof block.name === "string" && block.name ? block.name : "unknown";
				const args = typeof block.arguments === "string" ? block.arguments : "";
				parts.push(`[tool call: ${name}${args ? ` ${args}` : ""}]`);
				break;
			}
			case "tool-result": {
				const body = renderBlocks(block.content);
				parts.push(
					`[tool result${block.isError ? " (error)" : ""}${body ? `: ${body}` : ""}]`,
				);
				break;
			}
			case "image":
				parts.push("[image attached]");
				break;
			case "reasoning":
				// Private thinking is not part of the visible transcript.
				break;
			default:
				break;
		}
	}
	return parts.join("\n");
}

function renderMessage(message) {
	const body = renderBlocks(message?.content).trim();
	if (!body) return null;
	const role =
		message.role === "assistant"
			? "Assistant"
			: message.role === "system"
				? "System"
				: "User";
	const source = message?.source;
	const label =
		role === "User" && source?.kind === "plugin" && source?.form === "instructions"
			? "User (workspace instructions)"
			: role;
	return `### ${label}\n${body}`;
}

/**
 * Whether the host system prompt belongs in the prompt. Conversation turns
 * omit it (it is the tool-oriented harness prompt), while auxiliary calls such
 * as session title generation carry their own instruction there.
 * @param {{ purpose?: string, system?: string }} options
 * @param {boolean | undefined} configured - explicit config override.
 * @returns {boolean}
 */
export function shouldForwardSystem(options, configured) {
	if (configured === true) return true;
	if (configured === false) return false;
	return options?.purpose === "session-title";
}

/**
 * Build the one text prompt `agy --print` receives.
 * @param {object} options - DSH GenerateOptions.
 * @param {{ forwardSystem?: boolean }} [config]
 * @returns {string}
 */
export function buildConversationPrompt(options, config = {}) {
	const messages = Array.isArray(options?.messages) ? options.messages : [];
	const sections = [];

	if (shouldForwardSystem(options, config.forwardSystem)) {
		const system = typeof options.system === "string" ? options.system.trim() : "";
		if (system) sections.push(`## System instructions\n${system}`);
	}

	const transcript = messages
		.map(renderMessage)
		.filter((line) => line !== null)
		.join("\n\n");
	if (transcript) sections.push(`## Conversation\n${transcript}`);

	sections.push(
		options?.purpose === "session-title"
			? "Return only the requested title now."
			: "Answer the last user message now. Return only your reply.",
	);

	return sections.join("\n\n");
}
