/**
 * Connector Core facade: orchestrates harness discovery, capability checks,
 * session lifecycle, concurrency limits, active run tracking, and shutdown.
 */

import { randomUUID } from "node:crypto";
import { EventRing } from "../runtime/ring.js";
import { buildChildEnv, resolveBinary, runNdjsonCommand, runProbeCommand, runTextCommand } from "../runtime/runner.js";
import { openAcpSession } from "../runtime/acp-client.js";
import { normalizeConfig, resolveEffectivePermissionPolicy } from "./config.js";
import { assertCapability } from "./contracts.js";
import {
	ConnectorError,
	limitDiagnostic,
	redactDiagnostic,
	validateWorkspaceCwd,
} from "./errors.js";
import { HarnessRegistry } from "./registry.js";
import { SessionStore } from "./sessions.js";

const MAX_RETAINED_RUNS = 50;

export class AgentConnector {
	/**
	 * @param {object} deps
	 * @param {(spec: object) => object} deps.spawn
	 * @param {(cmd: string, env?: object, signal?: AbortSignal) => Promise<string>} deps.resolveExecutable
	 * @param {object} [deps.config]
	 * @param {Array<object>} [deps.adapters]
	 * @param {NodeJS.ProcessEnv} [deps.env]
	 * @param {() => number} [deps.now]
	 */
	constructor(deps) {
		if (typeof deps?.spawn !== "function" || typeof deps?.resolveExecutable !== "function") {
			throw new ConnectorError(
				"INVALID_ARGUMENT",
				"AgentConnector requires subprocess spawn and resolveExecutable",
			);
		}
		this.deps = deps;
		this.config = normalizeConfig(deps.config);
		this.now = typeof deps.now === "function" ? deps.now : Date.now;
		this.sourceEnv = deps.env ?? process.env;
		this.shutdownController = new AbortController();

		this.sessions = new SessionStore({
			filePath: this.config.storePath,
			maxSessions: this.config.maxSessions,
			now: this.now,
		});

		this.registry = new HarnessRegistry({
			config: this.config,
			buildRuntime: (harnessId) => this.#buildAdapterRuntime(harnessId),
		});

		for (const adapter of deps.adapters ?? []) {
			this.registry.register(adapter);
		}

		/** @type {Map<string, object>} */
		this.runs = new Map();
		this.activeRunCount = 0;
	}

	#buildAdapterRuntime(harnessId) {
		const configuredBinary = this.config.binaries[harnessId];
		const allowEnv = this.config.allowEnvPassthrough[harnessId] ?? [];
		const extraArgs = this.config.extraArgs[harnessId] ?? [];
		const adapterConfig = this.config.adapters[harnessId] ?? {};

		return {
			harnessId,
			config: this.config,
			adapterConfig,
			extraArgs,
			env: buildChildEnv(allowEnv, {}, this.sourceEnv),
			resolveBinary: (defaultExecutables, signal) => {
				const candidates = [
					configuredBinary,
					...(Array.isArray(defaultExecutables)
						? defaultExecutables
						: [defaultExecutables]),
				].filter(Boolean);
				return resolveBinary(this.deps.resolveExecutable, candidates, signal);
			},
			runProbe: (opts) => runProbeCommand(this.deps, opts),
			runNdjson: (opts) =>
				runNdjsonCommand(this.deps, {
					graceMs: this.config.graceMs,
					timeoutMs: this.config.defaultTimeoutMs,
					...opts,
				}),
			runText: (opts) =>
				runTextCommand(this.deps, {
					graceMs: this.config.graceMs,
					timeoutMs: this.config.defaultTimeoutMs,
					...opts,
				}),
			openAcp: (opts) =>
				openAcpSession(this.deps, {
					graceMs: this.config.graceMs,
					...opts,
				}),
		};
	}

	async init() {
		await this.sessions.load();
	}

	async discover(options = {}) {
		return this.registry.detectAll(options);
	}

	async listModels(harnessId, options = {}) {
		const { adapter } = await this.registry.selectAdapter(harnessId, options);
		assertCapability(adapter, "model_listing");
		if (typeof adapter.listModels !== "function") {
			return (adapter.meta.knownModels ?? []).map((id) => ({ id, name: id }));
		}
		const runtime = this.#buildAdapterRuntime(adapter.meta.id);
		return adapter.listModels(runtime, options);
	}

	async listSessions() {
		await this.sessions.load();
		return this.sessions.list();
	}

	async deleteSession(id) {
		await this.sessions.load();
		const removed = this.sessions.delete(id);
		if (!removed) {
			throw new ConnectorError(
				"SESSION_NOT_FOUND",
				`unknown connector session "${id}"`,
				{ status: 404 },
			);
		}
		await this.sessions.save();
		return { deleted: id };
	}

	listRuns() {
		return [...this.runs.values()]
			.map((r) => this.#publicRun(r))
			.sort((a, b) => b.startedAt - a.startedAt);
	}

	getRun(runId) {
		const entry = this.runs.get(runId);
		return entry ? this.#publicRun(entry) : undefined;
	}

	readRunEvents(runId, offset = 0) {
		const entry = this.runs.get(runId);
		if (!entry) {
			throw new ConnectorError("RUN_NOT_FOUND", `unknown run "${runId}"`, {
				status: 404,
			});
		}
		return {
			run: this.#publicRun(entry),
			...entry.ring.readFrom(offset),
		};
	}

	#publicRun(entry) {
		return {
			runId: entry.runId,
			sessionId: entry.sessionId,
			harnessId: entry.harnessId,
			nativeSessionId: entry.nativeSessionId,
			cwd: entry.cwd,
			model: entry.model,
			permissionPolicy: entry.permissionPolicy,
			status: entry.status,
			stopReason: entry.stopReason,
			finalText: entry.finalText,
			diagnostic: entry.diagnostic,
			usage: entry.usage,
			startedAt: entry.startedAt,
			finishedAt: entry.finishedAt,
		};
	}

	#pruneRuns() {
		if (this.runs.size <= MAX_RETAINED_RUNS) return;
		const settled = [...this.runs.entries()]
			.filter(([, r]) => r.status !== "running")
			.sort((a, b) => (a[1].finishedAt ?? 0) - (b[1].finishedAt ?? 0));
		while (this.runs.size > MAX_RETAINED_RUNS && settled.length > 0) {
			const [oldestId] = settled.shift();
			this.runs.delete(oldestId);
		}
	}

	/**
	 * Start a new external agent turn (one-shot or persistent session).
	 * Returns `{ run, done }` immediately so callers can either stream/poll
	 * or `await done`.
	 */
	async startRun(input, options = {}) {
		await this.sessions.load();
		if (this.shutdownController.signal.aborted) {
			throw new ConnectorError("SHUTDOWN", "connector is shutting down", {
				status: 503,
			});
		}

		const prompt = typeof input?.prompt === "string" ? input.prompt.trim() : "";
		if (!prompt) {
			throw new ConnectorError(
				"INVALID_ARGUMENT",
				"prompt must be a non-empty string",
				{ status: 400 },
			);
		}

		if (this.activeRunCount >= this.config.maxConcurrentRuns) {
			throw new ConnectorError(
				"CONCURRENCY_LIMIT",
				`maximum concurrent runs (${this.config.maxConcurrentRuns}) reached`,
				{ status: 429 },
			);
		}

		const permissionPolicy = resolveEffectivePermissionPolicy(
			input?.permissionPolicy,
			this.config,
		);

		let existingSession;
		let harnessId =
			typeof input?.harness === "string" && input.harness.trim()
				? input.harness.trim()
				: undefined;

		if (input?.sessionId) {
			existingSession = this.sessions.get(input.sessionId);
			if (!existingSession) {
				throw new ConnectorError(
					"SESSION_NOT_FOUND",
					`unknown connector session "${input.sessionId}"`,
					{ status: 404 },
				);
			}
			if (harnessId && harnessId !== existingSession.harnessId) {
				throw new ConnectorError(
					"INVALID_ARGUMENT",
					`session "${existingSession.id}" belongs to harness "${existingSession.harnessId}", not "${harnessId}"`,
					{ status: 400, harnessId: existingSession.harnessId },
				);
			}
			harnessId = existingSession.harnessId;
		}

		const rawCwd =
			typeof input?.cwd === "string" && input.cwd.trim()
				? input.cwd
				: existingSession?.cwd ?? this.config.defaultCwd;
		const cwd = validateWorkspaceCwd(rawCwd, this.config.allowedWorkspaceRoots);

		const { adapter } = await this.registry.selectAdapter(harnessId, {
			signal: options.signal,
		});

		if (existingSession) {
			assertCapability(adapter, "session_resume");
			if (!existingSession.nativeSessionId) {
				throw new ConnectorError(
					"SESSION_UNRESUMABLE",
					`session "${existingSession.id}" has no native session ID from "${adapter.meta.id}"`,
					{ status: 409, harnessId: adapter.meta.id },
				);
			}
		}
		if (input?.forkSession) {
			assertCapability(adapter, "session_fork");
		}
		if (input?.model) {
			assertCapability(adapter, "model_selection");
		}
		if (input?.effort) {
			assertCapability(adapter, "reasoning_effort");
		}
		if (input?.jsonSchema !== undefined) {
			assertCapability(adapter, "structured_output");
		}

		const timeoutMs =
			Number.isFinite(input?.timeoutMs) && input.timeoutMs > 0
				? Math.floor(input.timeoutMs)
				: this.config.defaultTimeoutMs;

		const createSession =
			existingSession !== undefined || input?.createSession !== false;
		const sessionId = existingSession ? existingSession.id : randomUUID();
		const model = input?.model ?? existingSession?.model ?? null;

		if (existingSession) {
			this.sessions.acquireLock(existingSession.id);
			this.sessions.update(existingSession.id, {
				status: "running",
				model,
				permissionPolicy,
				lastErrorCode: null,
			});
		} else if (createSession) {
			this.sessions.create({
				id: sessionId,
				harnessId: adapter.meta.id,
				cwd,
				model,
				permissionPolicy,
				status: "running",
			});
			this.sessions.acquireLock(sessionId);
		}

		const runId = randomUUID();
		const runAbort = new AbortController();
		const signals = [this.shutdownController.signal, runAbort.signal];
		if (options.signal) signals.push(options.signal);
		const combinedSignal = AbortSignal.any(signals);

		const runEntry = {
			runId,
			sessionId: createSession ? sessionId : null,
			harnessId: adapter.meta.id,
			nativeSessionId: existingSession?.nativeSessionId ?? null,
			cwd,
			model,
			permissionPolicy,
			status: "running",
			stopReason: null,
			finalText: "",
			structured: undefined,
			diagnostic: undefined,
			usage: undefined,
			startedAt: this.now(),
			finishedAt: null,
			abortController: runAbort,
			ring: new EventRing(),
		};

		this.runs.set(runId, runEntry);
		this.#pruneRuns();
		this.activeRunCount += 1;

		const emit = (ev) => {
			const safeEvent = { ...ev, ts: this.now(), runId, sessionId: runEntry.sessionId };
			if (typeof safeEvent.text === "string" && safeEvent.type === "diagnostic") {
				safeEvent.text = limitDiagnostic(safeEvent.text) ?? "";
			}
			if (safeEvent.type === "session.init" && safeEvent.nativeSessionId) {
				runEntry.nativeSessionId = safeEvent.nativeSessionId;
				if (runEntry.sessionId) {
					this.sessions.update(runEntry.sessionId, {
						nativeSessionId: safeEvent.nativeSessionId,
						model: safeEvent.model ?? runEntry.model,
					});
				}
			}
			if (safeEvent.type === "text.delta" && typeof safeEvent.text === "string") {
				runEntry.finalText += safeEvent.text;
			}
			if (safeEvent.type === "usage") {
				runEntry.usage = {
					inputTokens: safeEvent.inputTokens,
					outputTokens: safeEvent.outputTokens,
					cacheReadTokens: safeEvent.cacheReadTokens,
					totalTokens: safeEvent.totalTokens,
				};
			}
			runEntry.ring.append(safeEvent);
			try {
				options.onEvent?.(safeEvent);
			} catch {
				// Observer errors cannot crash the run
			}
		};

		const runtime = this.#buildAdapterRuntime(adapter.meta.id);
		const request = {
			runId,
			sessionId: runEntry.sessionId,
			nativeSessionId: existingSession?.nativeSessionId ?? undefined,
			forkSession: Boolean(input?.forkSession),
			prompt,
			cwd,
			model: model ?? undefined,
			effort: input?.effort,
			permissionPolicy,
			jsonSchema: input?.jsonSchema,
			timeoutMs,
			signal: combinedSignal,
		};

		const done = (async () => {
			try {
				const result = await adapter.executeTurn(request, emit, runtime);
				const stopReason = result?.stopReason ?? "completed";
				const finalText =
					typeof result?.finalText === "string" && result.finalText.length > 0
						? result.finalText
						: runEntry.finalText;
				const diagnostic = result?.diagnostic
					? limitDiagnostic(result.diagnostic)
					: undefined;
				const nativeId = result?.nativeSessionId ?? runEntry.nativeSessionId;

				runEntry.nativeSessionId = nativeId;
				runEntry.stopReason = stopReason;
				runEntry.finalText = finalText;
				runEntry.structured = result?.structured;
				runEntry.diagnostic = diagnostic;
				runEntry.usage = result?.usage ?? runEntry.usage;
				runEntry.status =
					stopReason === "completed"
						? "completed"
						: stopReason === "aborted"
							? "aborted"
							: "error";
				runEntry.finishedAt = this.now();

				runEntry.ring.append({
					type: "turn.end",
					ts: runEntry.finishedAt,
					runId,
					sessionId: runEntry.sessionId,
					stopReason,
					finalText,
					structured: runEntry.structured,
					diagnostic,
				});

				if (runEntry.sessionId) {
					const prev = this.sessions.get(runEntry.sessionId);
					this.sessions.update(runEntry.sessionId, {
						nativeSessionId: nativeId ?? prev?.nativeSessionId ?? null,
						status:
							stopReason === "completed"
								? "idle"
								: stopReason === "aborted"
									? "aborted"
									: "error",
						turnCount: (prev?.turnCount ?? 0) + 1,
						lastErrorCode: stopReason === "completed" ? null : stopReason,
					});
					await this.sessions.save().catch(() => {});
				}

				return this.#publicRun(runEntry);
			} catch (error) {
				const errCode =
					error instanceof ConnectorError ? error.code : "PROCESS_CRASHED";
				const stopReason =
					combinedSignal.aborted && errCode !== "TURN_TIMEOUT"
						? "aborted"
						: "error";
				const diagnostic = limitDiagnostic(
					redactDiagnostic(error?.message ?? String(error)),
				);

				runEntry.stopReason = stopReason;
				runEntry.diagnostic = diagnostic;
				runEntry.status = stopReason === "aborted" ? "aborted" : "error";
				runEntry.finishedAt = this.now();

				runEntry.ring.append({
					type: "turn.end",
					ts: runEntry.finishedAt,
					runId,
					sessionId: runEntry.sessionId,
					stopReason,
					finalText: runEntry.finalText,
					diagnostic,
				});

				if (runEntry.sessionId) {
					this.sessions.update(runEntry.sessionId, {
						status: stopReason === "aborted" ? "aborted" : "error",
						lastErrorCode: errCode,
					});
					await this.sessions.save().catch(() => {});
				}

				throw error instanceof ConnectorError
					? error
					: new ConnectorError(errCode, diagnostic ?? "execution failed", {
							cause: error,
							status: 502,
							harnessId: adapter.meta.id,
						});
			} finally {
				this.activeRunCount = Math.max(0, this.activeRunCount - 1);
				if (runEntry.sessionId) {
					this.sessions.releaseLock(runEntry.sessionId);
				}
			}
		})();

		// Prevent unhandled rejection if caller only polls via HTTP
		done.catch(() => {});

		return {
			run: this.#publicRun(runEntry),
			done,
		};
	}

	async runSync(input, options = {}) {
		const { done } = await this.startRun(input, options);
		return done;
	}

	async resumeSession(sessionId, prompt, options = {}) {
		return this.startRun(
			{
				...options.input,
				sessionId,
				prompt,
			},
			options,
		);
	}

	stopRun(runIdOrSessionId) {
		for (const entry of this.runs.values()) {
			if (
				(entry.runId === runIdOrSessionId ||
					entry.sessionId === runIdOrSessionId) &&
				entry.status === "running"
			) {
				entry.abortController.abort();
				return { stopped: entry.runId, sessionId: entry.sessionId };
			}
		}
		throw new ConnectorError(
			"RUN_NOT_FOUND",
			`no active run found for "${runIdOrSessionId}"`,
			{ status: 404 },
		);
	}

	async shutdown() {
		this.shutdownController.abort();
		const active = [...this.runs.values()].filter((r) => r.status === "running");
		for (const r of active) {
			r.abortController.abort();
		}
		// Wait briefly for in-flight saves to flush
		await this.sessions.writeChain.catch(() => {});
	}
}
