/**
 * Google Antigravity CLI (`agy`) adapter — verified against `agy 1.5.21`.
 *
 * Primary transport: ACP (`agy acp`, JSON-RPC 2.0 over stdio).
 * Structured / headless NDJSON transport (`adapters.antigravity.transport === "ndjson"`,
 * or automatically used when `jsonSchema` is requested):
 *   `agy --output-format=stream-json --mode=... -p=<prompt>`
 *
 * Auth: reuses existing `agy acp --login` / `agy` authentication (OAuth / Google AI Pro /
 * Gemini Enterprise / Vertex ADC) or explicit `allowEnvPassthrough` API key without
 * reading or extracting OAuth tokens.
 */

import { existsSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { normalizeVersion } from "../core/contracts.js";
import { ConnectorError, limitDiagnostic } from "../core/errors.js";
import { runAcpTurn } from "../runtime/acp-client.js";

const ACP_MODE_MAP = Object.freeze({
	"read-only": "plan",
	"workspace-write": "accept-edits",
	prompt: "default",
	bypass: "auto",
});

export const AUTH_ERROR_RE =
	/\b(unauthenticated|not logged in|authentication required|agy acp --login|please sign in|sign in|oauth|invalid api key|unauthorized)\b/i;

/**
 * Executable candidates shared by the connector runtime, the Google model
 * adapter, and the Settings connection page.
 */
export function agyBinaryCandidates() {
	return ["agy", join(homedir(), ".gemini", "bin", "agy")];
}

function readNonSecretProviderSetting() {
	const settingsPath = join(
		homedir(),
		".gemini",
		"antigravity-cli",
		"settings.json",
	);
	if (!existsSync(settingsPath)) return null;
	try {
		const raw = JSON.parse(readFileSync(settingsPath, "utf8"));
		return typeof raw?.modelProvider === "string" ? raw.modelProvider : null;
	} catch {
		return null;
	}
}

function probeAntigravityAuthState(env) {
	const modelProvider = readNonSecretProviderSetting();
	if (modelProvider === "gemini" && env?.GEMINI_API_KEY) {
		return {
			authStatus: "authenticated",
			authMethod: "api_key",
			authHint: "Using modelProvider=gemini with explicit GEMINI_API_KEY",
		};
	}
	if (env?.GOOGLE_APPLICATION_CREDENTIALS) {
		return {
			authStatus: "authenticated",
			authMethod: "vertex_adc",
			authHint: "Using GOOGLE_APPLICATION_CREDENTIALS",
		};
	}
	// File existence check only — never read token contents.
	const hasOauthToken =
		existsSync(join(homedir(), ".gemini", "antigravity-acp", "antigravity-oauth-token")) ||
		existsSync(join(homedir(), ".gemini", "antigravity-cli", "antigravity-oauth-token"));
	if (hasOauthToken) {
		return {
			authStatus: "authenticated",
			authMethod: "oauth",
			authHint: "Authenticated via `agy acp --login` (Google account / AI Pro)",
		};
	}
	const hasStateDir =
		existsSync(join(homedir(), ".gemini", "antigravity-cli")) ||
		existsSync(join(homedir(), ".gemini", "antigravity-acp"));
	if (hasStateDir) {
		return {
			authStatus: "unknown",
			authMethod: "oauth_or_keyring",
			authHint:
				"Antigravity state directory present; run `agy acp --login` if authentication fails",
		};
	}
	return {
		authStatus: "unauthenticated",
		authMethod: "none",
		authHint:
			"Run `agy acp --login` to sign in with Google, or configure Vertex ADC / GEMINI_API_KEY",
	};
}

/**
 * Parse `agy models` output (`<modelId>  <Display Name>`) while stripping ANSI/spinner lines.
 */
export function parseAgyModelsOutput(raw) {
	const models = [];
	const seen = new Set();
	for (const rawLine of String(raw ?? "").split(/[\r\n]+/)) {
		// Strip ANSI escapes (colors, cursor control, erase-line codes)
		const clean = rawLine
			.replace(/\x1b\[[0-9;?]*[A-Za-z]/g, "")
			.trim();
		if (!clean || clean.includes("Fetching available models")) continue;
		const match = clean.match(/^([A-Za-z0-9][A-Za-z0-9._:/-]+)(?:\t|\s{2,})(.+)$/);
		if (!match) continue;
		const id = match[1].trim();
		const name = match[2].trim();
		if (!seen.has(id)) {
			seen.add(id);
			models.push({ id, name });
		}
	}
	return models;
}

export const antigravityAdapter = {
	meta: Object.freeze({
		id: "antigravity",
		displayName: "Google Antigravity",
		executable: "agy",
		transport: "acp",
		capabilities: Object.freeze([
			"streaming",
			"sessions",
			"session_resume",
			"cancellation",
			"model_selection",
			"model_listing",
			"reasoning_effort",
			"structured_output",
			"approval_controls",
			"working_directory",
			"usage_reporting",
		]),
		knownModels: Object.freeze([
			"gemini-4-neon-high",
			"gemini-4-hydrogen-high",
			"gemini-4-carbon-high",
			"gemini-pro-orchestrator",
			"claude-sonnet-5-5-high",
			"claude-opus-5-5-high",
		]),
	}),

	async detect(runtime, { signal } = {}) {
		const executablePath = await runtime.resolveBinary(
			agyBinaryCandidates(),
			signal,
		);
		if (!executablePath) {
			const hasDesktopApp = existsSync("/Applications/Antigravity.app");
			return {
				installed: false,
				authStatus: "unknown",
				authHint: hasDesktopApp
					? "Antigravity.app is installed, but the `agy` CLI binary was not found; install `agy` or set binaries.antigravity"
					: "Install antigravity-cli (`agy`) or set binaries.antigravity in plugin config",
			};
		}

		let version;
		try {
			const probe = await runtime.runProbe({
				argv: [executablePath, "--version"],
				cwd: runtime.config.defaultCwd ?? homedir(),
				timeoutMs: 8_000,
				signal,
				env: runtime.env,
			});
			version = normalizeVersion(probe.stdout || probe.stderr);
		} catch {
			// Ignore version probe errors
		}

		const auth = probeAntigravityAuthState(runtime.env);
		return {
			installed: true,
			executablePath,
			version,
			...auth,
		};
	},

	async listModels(runtime, { signal } = {}) {
		const executablePath = await runtime.resolveBinary(
			agyBinaryCandidates(),
			signal,
		);
		if (!executablePath) return [];
		const probe = await runtime.runProbe({
			argv: [executablePath, "models"],
			cwd: runtime.config.defaultCwd ?? homedir(),
			timeoutMs: 15_000,
			signal,
			env: runtime.env,
		});
		if (probe.exitCode !== 0 && !probe.stdout.trim()) {
			return [];
		}
		return parseAgyModelsOutput(probe.stdout);
	},

	async executeTurn(request, emit, runtime) {
		const executablePath = await runtime.resolveBinary(
			agyBinaryCandidates(),
			request.signal,
		);
		if (!executablePath) {
			throw new ConnectorError(
				"HARNESS_UNAVAILABLE",
				"Google Antigravity CLI (`agy`) executable not found",
				{ status: 503, harnessId: "antigravity" },
			);
		}

		const configuredTransport = runtime.adapterConfig?.transport ?? "acp";
		if (configuredTransport === "ndjson" || request.jsonSchema !== undefined) {
			return executeAntigravityNdjson(executablePath, request, emit, runtime);
		}
		return executeAntigravityAcp(executablePath, request, emit, runtime);
	},
};

async function executeAntigravityAcp(executablePath, request, emit, runtime) {
	const argv = [executablePath, "acp"];
	if (
		request.permissionPolicy === "read-only" ||
		request.permissionPolicy === "workspace-write"
	) {
		argv.push("--sandbox");
	} else if (request.permissionPolicy === "bypass") {
		argv.push("--dangerously-skip-permissions");
	}
	if (runtime.extraArgs.length > 0) {
		argv.push(...runtime.extraArgs);
	}

	const acpMode = ACP_MODE_MAP[request.permissionPolicy] ?? "accept-edits";

	return runAcpTurn(runtime, {
		harnessId: "antigravity",
		argv,
		request,
		emit,
		acpMode,
		onErrorDiagnostic(diag, error) {
			if (diag && AUTH_ERROR_RE.test(diag)) {
				throw new ConnectorError("AUTH_REQUIRED", diag, {
					status: 401,
					harnessId: "antigravity",
					cause: error,
				});
			}
		},
	});
}

async function executeAntigravityNdjson(executablePath, request, emit, runtime) {
	const mode = ACP_MODE_MAP[request.permissionPolicy] ?? "accept-edits";
	// Note: `agy -p` requires `-p=<prompt>` so subsequent flags are not eaten as the prompt.
	const argv = [
		executablePath,
		"--output-format=stream-json",
		`--mode=${mode}`,
	];
	if (
		request.permissionPolicy === "read-only" ||
		request.permissionPolicy === "workspace-write"
	) {
		argv.push("--sandbox");
	} else if (request.permissionPolicy === "bypass") {
		argv.push("--dangerously-skip-permissions");
	}
	if (request.model) {
		argv.push(`--model=${request.model}`);
	}
	if (request.effort) {
		argv.push(`--effort=${request.effort}`);
	}
	if (request.nativeSessionId) {
		argv.push(`--conversation=${request.nativeSessionId}`);
	}
	if (request.jsonSchema !== undefined) {
		const schemaStr =
			typeof request.jsonSchema === "string"
				? request.jsonSchema
				: JSON.stringify(request.jsonSchema);
		argv.push(`--json-schema=${schemaStr}`);
	}
	if (runtime.extraArgs.length > 0) {
		argv.push(...runtime.extraArgs);
	}
	argv.push(`-p=${request.prompt}`);

	let nativeSessionId = request.nativeSessionId ?? null;
	let accumulatedText = "";
	let finalResponseText = "";
	let structured;
	let resultStatus = null;
	let errorDiagnostic = "";
	let usage;

	const outcome = await runtime.runNdjson({
		harnessId: "antigravity",
		argv,
		cwd: request.cwd,
		env: runtime.env,
		timeoutMs: request.timeoutMs,
		signal: request.signal,
		onJson(ev) {
			if (!ev || typeof ev !== "object") return;
			if (ev.event === "init") {
				if (typeof ev.conversation_id === "string" && ev.conversation_id) {
					nativeSessionId = ev.conversation_id;
				}
				emit({
					type: "session.init",
					nativeSessionId,
					model: request.model ?? null,
				});
				return;
			}
			if (ev.event === "step_update" && ev.step_update) {
				const su = ev.step_update;
				if (typeof su.text_delta === "string" && su.text_delta.length > 0) {
					accumulatedText += su.text_delta;
					if (su.step_type === "thinking" || su.step_type === "thought") {
						emit({ type: "reasoning.delta", text: su.text_delta });
					} else {
						emit({ type: "text.delta", text: su.text_delta });
					}
				}
				if (su.usage && typeof su.usage === "object") {
					usage = {
						inputTokens: su.usage.input_tokens,
						outputTokens: su.usage.output_tokens,
						cacheReadTokens: su.usage.cache_read_tokens,
						totalTokens: su.usage.total_tokens,
					};
					emit({ type: "usage", ...usage });
				}
				return;
			}
			if (ev.event === "result" && ev.result) {
				const res = ev.result;
				if (typeof res.conversation_id === "string" && res.conversation_id) {
					nativeSessionId = res.conversation_id;
				}
				resultStatus = res.status ?? "SUCCESS";
				if (typeof res.response === "string") {
					finalResponseText = res.response;
				}
				if (res.structured_output !== undefined) {
					structured = res.structured_output;
				}
				if (res.error) {
					errorDiagnostic = [errorDiagnostic, String(res.error)]
						.filter(Boolean)
						.join("\n");
				}
				if (res.usage && typeof res.usage === "object") {
					usage = {
						inputTokens: res.usage.input_tokens,
						outputTokens: res.usage.output_tokens,
						cacheReadTokens: res.usage.cache_read_tokens,
						totalTokens: res.usage.total_tokens,
					};
					emit({ type: "usage", ...usage });
				}
			}
		},
		onMalformedLine(line) {
			emit({ type: "diagnostic", stream: "adapter", text: line });
		},
		onStderr(text) {
			emit({ type: "diagnostic", stream: "stderr", text });
		},
	});

	const finalText = finalResponseText || accumulatedText;
	if (!accumulatedText && finalResponseText) {
		emit({ type: "text.delta", text: finalResponseText });
	}

	const combinedDiag = limitDiagnostic(
		[errorDiagnostic, outcome.stderrDiagnostic].filter(Boolean).join("\n"),
	);

	if (outcome.aborted) {
		return {
			stopReason: "aborted",
			finalText,
			nativeSessionId,
			diagnostic: combinedDiag,
			usage,
		};
	}

	if (outcome.timedOut) {
		throw new ConnectorError(
			"TURN_TIMEOUT",
			`Google Antigravity turn timed out after ${request.timeoutMs}ms`,
			{ status: 504, harnessId: "antigravity" },
		);
	}

	const failed =
		(outcome.exitCode !== null && outcome.exitCode !== 0) ||
		(resultStatus !== null && resultStatus !== "SUCCESS");

	if (failed) {
		if (combinedDiag && AUTH_ERROR_RE.test(combinedDiag)) {
			throw new ConnectorError("AUTH_REQUIRED", combinedDiag, {
				status: 401,
				harnessId: "antigravity",
			});
		}
		return {
			stopReason: "error",
			finalText,
			nativeSessionId,
			diagnostic:
				combinedDiag ?? `agy exited with code ${outcome.exitCode}`,
			usage,
		};
	}

	return {
		stopReason: "completed",
		finalText,
		nativeSessionId,
		structured,
		usage,
	};
}
