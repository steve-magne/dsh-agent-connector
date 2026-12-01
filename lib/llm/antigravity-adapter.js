/**
 * Google Antigravity LLM provider (`google-antigravity`).
 *
 * The provider advertises the live `agy models` catalog, so the DSH composer
 * model picker offers every model the signed-in Google account can serve. One
 * chat request is one `agy --print --output-format=stream-json` turn in the
 * DSH session's working directory; its NDJSON `step_update.text_delta` events
 * become harness `text-delta` chunks and the terminal `result` supplies usage.
 *
 * Deliberate boundary: the CLI is an agent with its own tools. DSH tool
 * schemas and the harness system prompt are not forwarded (except for the
 * auxiliary session-title call, whose instruction lives in the system slot),
 * because the CLI cannot call DSH tools and the harness would never execute
 * tool calls it cannot see.
 */

import { statSync } from "node:fs";
import { homedir } from "node:os";
import { resolve } from "node:path";
import { agyBinaryCandidates, AUTH_ERROR_RE } from "../adapters/antigravity.js";
import { limitDiagnostic } from "../core/errors.js";
import { buildChildEnv, streamNdjsonCommand } from "../runtime/runner.js";
import { buildConversationPrompt } from "./prompt.js";

export const ANTIGRAVITY_PROVIDER = "google-antigravity";
export const ANTIGRAVITY_PROVIDER_NAME = "Google Antigravity";

const DEFAULT_CONTEXT_WINDOW = 1_000_000;
const DEFAULT_TURN_TIMEOUT_MS = 10 * 60_000;
const MODES = new Set(["auto", "accept-edits", "plan"]);

function adapterError(code, message, status) {
	const error = new Error(message);
	error.code = code;
	if (status !== undefined) error.status = status;
	return error;
}

function positiveOr(value, fallback) {
	return Number.isFinite(value) && value > 0 ? value : fallback;
}

function contextWindowFor(model, configured) {
	if (/^claude/i.test(String(model))) return 200_000;
	return positiveOr(configured, DEFAULT_CONTEXT_WINDOW);
}

function mapUsage(usage) {
	if (!usage || typeof usage !== "object") return undefined;
	const input = Number(usage.input_tokens);
	const output = Number(usage.output_tokens);
	const cacheRead = Number(usage.cache_read_tokens);
	const thinking = Number(usage.thinking_tokens);
	if (!Number.isFinite(input) && !Number.isFinite(output)) return undefined;
	const cacheReadTokens =
		Number.isFinite(cacheRead) && cacheRead > 0 ? Math.floor(cacheRead) : undefined;
	const inputTokens = Math.max(
		0,
		Math.floor((Number.isFinite(input) ? input : 0) - (cacheReadTokens ?? 0)),
	);
	const outputTokens = Math.max(0, Math.floor(Number.isFinite(output) ? output : 0));
	const reasoningTokens =
		Number.isFinite(thinking) && thinking > 0 ? Math.floor(thinking) : undefined;
	return {
		inputTokens,
		outputTokens,
		...(cacheReadTokens === undefined ? {} : { cacheReadTokens }),
		...(reasoningTokens === undefined ? {} : { reasoningTokens }),
	};
}

function classifyFailure(diagnostic) {
	const text = String(diagnostic ?? "");
	if (AUTH_ERROR_RE.test(text) || /\b(401|403|unauthorized|sign[- ]?in)\b/i.test(text)) {
		return "AUTH";
	}
	if (/quota|credits?|balance|resource[_ ]?exhausted|billing/i.test(text)) {
		return "QUOTA";
	}
	if (/rate limit|too many requests|\b429\b/i.test(text)) {
		return "RATE_LIMIT";
	}
	if (/context window|maximum context|token limit|too long/i.test(text)) {
		return "CONTEXT_WINDOW_EXCEEDED";
	}
	return "PROVIDER_ERROR";
}

/**
 * Duck-typed `LlmAdapter` implementation (the harness accepts plain objects).
 */
export class AntigravityLlmAdapter {
	/**
	 * @param {object} deps
	 * @param {import("../core/connection.js").AntigravityConnection} deps.connection
	 * @param {(spec: object) => object} deps.spawn
	 * @param {(cmd: string, env?: object, signal?: AbortSignal) => Promise<string>} deps.resolveExecutable
	 * @param {object} deps.config
	 * @param {NodeJS.ProcessEnv} [deps.env]
	 * @param {(sessionId: string | undefined) => string | undefined} [deps.getSessionCwd]
	 * @param {{ warn: (message: string) => void }} [deps.logger]
	 */
	constructor(deps) {
		this.connection = deps.connection;
		this.deps = { spawn: deps.spawn };
		this.resolveExecutable = deps.resolveExecutable;
		this.config = deps.config ?? {};
		this.sourceEnv = deps.env ?? process.env;
		this.getSessionCwd = deps.getSessionCwd;
		this.logger = deps.logger;
		this.registration = null;
	}

	/** Keep the live registration so a connection change can republish routes. */
	setRegistration(handle) {
		this.registration = handle;
	}

	/**
	 * Republish the provider route after the model catalog or auth state
	 * changed. Replacing the same route is the public way to emit the
	 * `llm/adapters-updated` event that makes the composer refetch catalogs.
	 */
	refreshRegistration() {
		if (!this.registration) return;
		try {
			this.registration.replace([ANTIGRAVITY_PROVIDER]);
		} catch (error) {
			this.logger?.warn?.(
				`agent-connector: could not republish the Google model route: ${String(error)}`,
			);
		}
	}

	providerInfo(provider) {
		return { id: provider, name: ANTIGRAVITY_PROVIDER_NAME };
	}

	providerRetryPolicy() {
		return undefined;
	}

	async listModels(provider) {
		const models = await this.connection.listModels();
		return models.map((model) => ({
			provider,
			id: model.id,
			name: model.name,
			inputModalities: ["text"],
		}));
	}

	async resolveModel(provider, model, _signal) {
		const models = await this.connection.listModels();
		const found = models.find((candidate) => candidate.id === model);
		return {
			provider,
			id: model,
			name: found?.name ?? model,
			inputModalities: ["text"],
			context: {
				contextWindow: contextWindowFor(model, this.config.modelContextWindow),
			},
		};
	}

	async prepareCall(provider, model, signal) {
		return {
			model: await this.resolveModel(provider, model, signal),
			stream: (options) => this.stream(options),
		};
	}

	async *stream(options) {
		if (!options || options.provider !== ANTIGRAVITY_PROVIDER) {
			throw adapterError(
				"NO_ADAPTER",
				`AntigravityLlmAdapter only serves "${ANTIGRAVITY_PROVIDER}"`,
			);
		}
		const signal = options.signal;
		if (signal?.aborted) {
			yield {
				type: "finish",
				reason: {
					kind: "aborted",
					failure: { code: "ABORTED", message: "the request was aborted" },
				},
			};
			return;
		}

		const executablePath = await this.#resolveBinary(signal);
		if (!executablePath) {
			throw adapterError(
				"HARNESS_UNAVAILABLE",
				"Google Antigravity CLI (`agy`) was not found; install it or set `binaries.antigravity`.",
				503,
			);
		}

		const prompt = buildConversationPrompt(options, {
			forwardSystem: this.config.forwardSystem,
		});
		const argv = this.#buildArgv(executablePath, options.model);
		const cwd = this.#workingDirectory(options.sessionId);
		const timeoutMs = positiveOr(this.config.modelTimeoutMs, DEFAULT_TURN_TIMEOUT_MS);
		const env = buildChildEnv(
			this.config?.allowEnvPassthrough?.antigravity ?? [],
			{},
			this.sourceEnv,
		);

		const iterator = streamNdjsonCommand(this.deps, {
			harnessId: "antigravity",
			argv,
			cwd,
			stdinData: prompt,
			env,
			timeoutMs,
			graceMs: positiveOr(this.config.graceMs, 3_000),
			signal,
		});

		let text = "";
		let blockStarted = false;
		let result = null;
		let outcome = null;
		let malformed = "";

		try {
			while (true) {
				const next = await iterator.next();
				if (next.done) {
					outcome = next.value;
					break;
				}
				const event = next.value;
				if (event && typeof event === "object" && "__malformed" in event) {
					malformed += `${String(event.__malformed).slice(0, 512)}\n`;
					continue;
				}
				if (event?.event === "step_update") {
					const update = event.step_update;
					const delta =
						typeof update?.text_delta === "string" ? update.text_delta : "";
					if (!delta) continue;
					if (update.step_type === "thinking" || update.step_type === "thought") {
						continue;
					}
					if (!blockStarted) {
						blockStarted = true;
						yield { type: "block-start", index: 0, blockType: "text" };
					}
					text += delta;
					yield { type: "text-delta", index: 0, text: delta };
					continue;
				}
				if (event?.event === "result" && event.result && typeof event.result === "object") {
					result = event.result;
				}
			}
		} finally {
			// A consumer that stopped early (cancel, model switch, tool abort)
			// must not leave the CLI tree running.
			try {
				await iterator.return?.();
			} catch {
				// Teardown is best-effort.
			}
		}

		const resultText =
			typeof result?.response === "string" ? result.response : "";
		if (text.length === 0 && resultText.length > 0) {
			if (!blockStarted) {
				blockStarted = true;
				yield { type: "block-start", index: 0, blockType: "text" };
			}
			text = resultText;
			yield { type: "text-delta", index: 0, text: resultText };
		}
		if (blockStarted) {
			yield { type: "block-end", index: 0, block: { type: "text", text } };
		}

		const usage = mapUsage(result?.usage);
		if (usage) yield { type: "usage", usage };

		const aborted = Boolean(signal?.aborted) || outcome?.aborted === true;
		if (aborted) {
			yield {
				type: "finish",
				reason: {
					kind: "aborted",
					failure: { code: "ABORTED", message: "the request was aborted" },
				},
			};
			return;
		}

		if (outcome?.timedOut === true) {
			yield {
				type: "finish",
				reason: {
					kind: "error",
					failure: {
						code: "TIMEOUT",
						message: `Google Antigravity turn timed out after ${timeoutMs}ms`,
					},
				},
			};
			return;
		}

		const diagnostic = limitDiagnostic(
			[
				outcome?.stderrDiagnostic,
				typeof result?.error === "string" ? result.error : undefined,
				malformed.trim() || undefined,
			]
				.filter(Boolean)
				.join("\n"),
		);
		const exitCode = outcome?.exitCode;
		const failed =
			(exitCode !== null && exitCode !== undefined && exitCode !== 0) ||
			(result?.status !== undefined && result.status !== "SUCCESS");

		if (failed) {
			yield {
				type: "finish",
				reason: {
					kind: "error",
					failure: {
						code: classifyFailure(diagnostic),
						message:
							diagnostic ??
							`Google Antigravity exited with code ${exitCode ?? "unknown"}`,
					},
				},
			};
			return;
		}

		if (text.trim().length === 0) {
			yield {
				type: "finish",
				reason: {
					kind: "error",
					failure: {
						code: "EMPTY_RESPONSE",
						message: "the Google model produced no text",
					},
				},
			};
			return;
		}

		yield { type: "finish", reason: { kind: "stop" } };
	}

	async #resolveBinary(signal) {
		const candidates = [
			this.config?.binaries?.antigravity,
			...agyBinaryCandidates(),
		].filter(Boolean);
		for (const candidate of candidates) {
			try {
				const resolved = await this.resolveExecutable(candidate, undefined, signal);
				if (resolved) return resolved;
			} catch {
				// Try the next candidate.
			}
		}
		return null;
	}

	#buildArgv(executablePath, model) {
		const configuredMode = this.config.antigravityMode;
		const mode = MODES.has(configuredMode) ? configuredMode : "auto";
		const argv = [
			executablePath,
			"--output-format=stream-json",
			"--disable-slash-commands",
			`--mode=${mode}`,
		];
		if (this.config.antigravitySandbox !== false) argv.push("--sandbox");
		if (typeof model === "string" && model.length > 0) {
			argv.push(`--model=${model}`);
		}
		const extraArgs = this.config?.extraArgs?.antigravity;
		if (Array.isArray(extraArgs)) argv.push(...extraArgs);
		return argv;
	}

	#workingDirectory(sessionId) {
		let sessionCwd;
		try {
			sessionCwd = this.getSessionCwd?.(sessionId);
		} catch {
			sessionCwd = undefined;
		}
		for (const candidate of [sessionCwd, this.config.defaultCwd, process.cwd()]) {
			if (typeof candidate !== "string" || candidate.trim() === "") continue;
			try {
				const absolute = resolve(candidate.trim());
				if (statSync(absolute).isDirectory()) return absolute;
			} catch {
				// Try the next candidate.
			}
		}
		return homedir();
	}
}
