#!/usr/bin/env node
/**
 * Deterministic fake Google Antigravity CLI (`agy 1.5.21`) for offline CI tests.
 * Mirrors real `agy`:
 * - `--version` -> `1.5.21`
 * - `models` -> ANSI spinner + model table
 * - `acp` -> JSON-RPC 2.0 stdio server (`initialize`, `session/new`, `session/load`,
 *   `session/set_config_option`, `session/set_model`, `session/prompt`, `session/cancel`,
 *   `session/request_permission`)
 * - `--output-format=stream-json` -> NDJSON (`init`, `step_update`, `result`)
 */

import { createInterface } from "node:readline";

const args = process.argv.slice(2);
const mode = process.env.FAKE_AGY_MODE ?? "success";

function readStdin() {
	return new Promise((resolve) => {
		if (process.stdin.isTTY) {
			resolve("");
			return;
		}
		let data = "";
		process.stdin.setEncoding("utf8");
		process.stdin.on("data", (chunk) => {
			data += chunk;
		});
		process.stdin.on("end", () => resolve(data));
		process.stdin.on("error", () => resolve(data));
	});
}

if (args.includes("--version")) {
	console.log("1.5.21");
	process.exit(0);
}

if (args[0] === "models") {
	process.stdout.write(
		"\r\x1b[36m⠋\x1b[0m Fetching available models...\r" +
			"gemini-4-neon-high             Gemini 4 Neon (High)\n" +
			"gemini-4-hydrogen-high         Gemini 4 Hydrogen (High)\n" +
			"claude-sonnet-5-5-high         Claude Sonnet 5.5 (High)\n",
	);
	process.exit(0);
}

if (args[0] === "acp" && args.includes("--login")) {
	process.stdout.write(
		"Open this link in a browser to log in with Google:\n\n" +
			"  https://accounts.google.com/o/oauth2/auth?access_type=offline&fake=1\n\n" +
			"Then paste the authorization code, or the full URL of the page you land on, and press Enter:\n",
	);
	const rl = createInterface({ input: process.stdin, crlfDelay: Infinity });
	rl.once("line", (line) => {
		const value = line.trim();
		if (mode === "login_fail" || value === "bad") {
			process.stderr.write("Error: invalid authorization code\n");
			process.exit(1);
		}
		process.stdout.write("Successfully signed in.\n");
		process.exit(0);
	});
} else if (args[0] === "acp") {
	if (mode === "auth_fail") {
		process.stderr.write("Error: Please sign in via `agy acp --login`\n");
		process.exit(1);
	}

	const rl = createInterface({ input: process.stdin, crlfDelay: Infinity });
	let sessionId = "agy-sess-1";
	let selectedModel = "gemini-4-neon-high";
	let selectedMode = "default";
	let selectedThought = "high";
	let cancelled = false;

	rl.on("line", (line) => {
		const trimmed = line.trim();
		if (!trimmed) return;
		let msg;
		try {
			msg = JSON.parse(trimmed);
		} catch {
			return;
		}

		if (msg.method === "initialize") {
			process.stdout.write(
				`${JSON.stringify({
					jsonrpc: "2.0",
					id: msg.id,
					result: {
						protocolVersion: 1,
						agentCapabilities: { loadSession: true },
					},
				})}\n`,
			);
			return;
		}

		if (msg.method === "session/new") {
			sessionId = "agy-sess-new-42";
			process.stdout.write(
				`${JSON.stringify({
					jsonrpc: "2.0",
					id: msg.id,
					result: {
						sessionId,
						models: { currentModelId: selectedModel },
					},
				})}\n`,
			);
			return;
		}

		if (msg.method === "session/load") {
			sessionId = msg.params?.sessionId ?? sessionId;
			// Mirror real `agy acp`: replay prior history during session/load
			process.stdout.write(
				`${JSON.stringify({
					jsonrpc: "2.0",
					method: "session/update",
					params: {
						sessionId,
						update: {
							sessionUpdate: "agent_message_chunk",
							content: { type: "text", text: "HISTORICAL_REPLAY" },
						},
					},
				})}\n`,
			);
			process.stdout.write(
				`${JSON.stringify({
					jsonrpc: "2.0",
					id: msg.id,
					result: { models: { currentModelId: selectedModel } },
				})}\n`,
			);
			return;
		}

		if (msg.method === "session/set_model") {
			selectedModel = msg.params?.modelId ?? selectedModel;
			process.stdout.write(
				`${JSON.stringify({ jsonrpc: "2.0", id: msg.id, result: {} })}\n`,
			);
			return;
		}

		if (msg.method === "session/set_config_option") {
			if (msg.params?.configId === "mode") selectedMode = msg.params.value;
			if (msg.params?.configId === "thought_level") selectedThought = msg.params.value;
			if (msg.params?.configId === "model") selectedModel = msg.params.value;
			process.stdout.write(
				`${JSON.stringify({ jsonrpc: "2.0", id: msg.id, result: { configOptions: [] } })}\n`,
			);
			return;
		}

		if (msg.method === "session/cancel") {
			cancelled = true;
			return;
		}

		if (msg.method === "session/prompt") {
			const promptText = msg.params?.prompt?.[0]?.text ?? "";
			const promptId = msg.id;

			if (mode === "permission_test") {
				process.stdout.write(
					`${JSON.stringify({
						jsonrpc: "2.0",
						id: 9001,
						method: "session/request_permission",
						params: {
							sessionId,
							toolCall: { toolCallId: "tc-edit", kind: "edit", title: "Edit file" },
							options: [
								{ optionId: "allow_once", kind: "allow_once", name: "Allow once" },
								{ optionId: "reject_once", kind: "reject_once", name: "Reject" },
							],
						},
					})}\n`,
				);
				const waitHandler = (respLine) => {
					try {
						const resp = JSON.parse(respLine.trim());
						if (resp.id === 9001) {
							rl.off("line", waitHandler);
							const chosen = resp.result?.outcome?.optionId ?? "none";
							process.stdout.write(
								`${JSON.stringify({
									jsonrpc: "2.0",
									method: "session/update",
									params: {
										sessionId,
										update: {
											sessionUpdate: "agent_message_chunk",
											content: { type: "text", text: `perm=${chosen}` },
										},
									},
								})}\n`,
							);
							process.stdout.write(
								`${JSON.stringify({
									jsonrpc: "2.0",
									id: promptId,
									result: { stopReason: "end_turn" },
								})}\n`,
							);
						}
					} catch {
						// Ignore
					}
				};
				rl.on("line", waitHandler);
				return;
			}

			if (mode === "slow") {
				const check = setInterval(() => {
					if (cancelled) {
						clearInterval(check);
						process.stdout.write(
							`${JSON.stringify({
								jsonrpc: "2.0",
								id: promptId,
								result: { stopReason: "cancelled" },
							})}\n`,
						);
					}
				}, 20);
				return;
			}

			process.stdout.write(
				`${JSON.stringify({
					jsonrpc: "2.0",
					method: "session/update",
					params: {
						sessionId,
						update: {
							sessionUpdate: "agent_thought_chunk",
							content: { type: "text", text: "planning..." },
						},
					},
				})}\n`,
			);
			process.stdout.write(
				`${JSON.stringify({
					jsonrpc: "2.0",
					method: "session/update",
					params: {
						sessionId,
						update: {
							sessionUpdate: "tool_call",
							toolCallId: "tc-1",
							title: "Inspect repo",
							kind: "read",
						},
					},
				})}\n`,
			);
			process.stdout.write(
				`${JSON.stringify({
					jsonrpc: "2.0",
					method: "session/update",
					params: {
						sessionId,
						update: {
							sessionUpdate: "tool_call_update",
							toolCallId: "tc-1",
							title: "Inspect repo",
							status: "completed",
						},
					},
				})}\n`,
			);
			process.stdout.write(
				`${JSON.stringify({
					jsonrpc: "2.0",
					method: "session/update",
					params: {
						sessionId,
						update: {
							sessionUpdate: "agent_message_chunk",
							content: {
								type: "text",
								text: `agy[${selectedModel}/${selectedMode}/${selectedThought}]:${promptText}`,
							},
						},
					},
				})}\n`,
			);
			process.stdout.write(
				`${JSON.stringify({
					jsonrpc: "2.0",
					id: promptId,
					result: {
						stopReason: "end_turn",
						usage: {
							inputTokens: 100,
							outputTokens: 25,
							cachedReadTokens: 10,
							totalTokens: 125,
						},
					},
				})}\n`,
			);
		}
	});
} else {
	// Headless NDJSON (--output-format=stream-json) mode
	const flagVal = (prefix) => {
		const found = args.find((a) => a.startsWith(prefix));
		return found ? found.slice(prefix.length) : undefined;
	};
	const prompt = flagVal("-p=") ?? (await readStdin());
	const convId = flagVal("--conversation=") ?? "agy-ndjson-100";
	const agyMode = flagVal("--mode=") ?? "accept-edits";
	const effort = flagVal("--effort=") ?? "default";
	const jsonSchema = flagVal("--json-schema=");

	if (mode === "auth_fail") {
		process.stderr.write("Authentication required: please run `agy acp --login`\n");
		process.exit(1);
	}

	if (mode === "leak_secret") {
		process.stderr.write(
			"Failed with key sk-testsecret1234567890 AIzaSyFakeGoogleKey1234567890 for dev@example.com\n",
		);
		process.exit(1);
	}

	if (mode === "slow") {
		if (process.env.FAKE_IGNORE_SIGTERM === "1") {
			process.on("SIGTERM", () => {});
		}
		process.stdout.write(
			`${JSON.stringify({
				event: "init",
				conversation_id: convId,
				init: { cwd: process.cwd() },
			})}\n`,
		);
		setInterval(() => {}, 10_000);
	} else {
		const initLine = `${JSON.stringify({
			event: "init",
			conversation_id: convId,
			init: { cwd: process.cwd() },
		})}\n`;
		// Split UTF-8 chunk to verify incremental NDJSON buffering
		process.stdout.write(initLine.slice(0, 10));
		setTimeout(() => {
			process.stdout.write(initLine.slice(10));
			const text = `ndjson[${agyMode}/${effort}]:${prompt} — café 🚀`;
			process.stdout.write(
				`${JSON.stringify({
					event: "step_update",
					step_update: {
						conversation_id: convId,
						step_index: 1,
						state: "ACTIVE",
						step_type: "agent_response",
						text_delta: text,
					},
				})}\n`,
			);
			process.stdout.write(
				`${JSON.stringify({
					event: "result",
					result: {
						conversation_id: convId,
						status: "SUCCESS",
						response: text,
						...(jsonSchema ? { structured_output: { ok: true } } : {}),
						usage: { input_tokens: 15, output_tokens: 25, total_tokens: 40 },
					},
				})}\n`,
			);
			process.exit(0);
		}, 15);
	}
}
