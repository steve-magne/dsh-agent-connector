/**
 * Minimal zero-dependency Agent Client Protocol (ACP) JSON-RPC 2.0 stdio client.
 * Supports `initialize`, `session/new`, `session/load`, `session/prompt`,
 * `session/cancel` notifications, incoming `session/update` notifications,
 * and deterministic `session/request_permission` policy handling.
 */

import { StringDecoder } from "node:string_decoder";
import { ConnectorError, limitDiagnostic } from "../core/errors.js";
import { createNdjsonParser } from "./ndjson.js";

const DEFAULT_RPC_TIMEOUT_MS = 60_000;

function selectPermissionOption(params, permissionPolicy) {
	const options = Array.isArray(params?.options) ? params.options : [];
	const kindOf = (opt) => String(opt?.kind ?? opt?.optionId ?? "").toLowerCase();

	const findAllowOnce = () =>
		options.find((o) => kindOf(o).includes("allow_once")) ??
		options.find((o) => kindOf(o).includes("allow"));
	const findAllowAlways = () =>
		options.find((o) => kindOf(o).includes("allow_always")) ?? findAllowOnce();
	const findReject = () =>
		options.find((o) => kindOf(o).includes("reject_once")) ??
		options.find((o) => kindOf(o).includes("reject"));

	const toolKind = String(params?.toolCall?.kind ?? "").toLowerCase();
	const isReadOnlyTool = toolKind === "read" || toolKind === "search";

	if (permissionPolicy === "bypass") {
		const chosen = findAllowAlways();
		if (chosen) return { outcome: { outcome: "selected", optionId: chosen.optionId } };
	}
	if (permissionPolicy === "workspace-write") {
		const chosen = findAllowOnce();
		if (chosen) return { outcome: { outcome: "selected", optionId: chosen.optionId } };
	}
	if (permissionPolicy === "read-only" && isReadOnlyTool) {
		const chosen = findAllowOnce();
		if (chosen) return { outcome: { outcome: "selected", optionId: chosen.optionId } };
	}

	const reject = findReject();
	if (reject) return { outcome: { outcome: "selected", optionId: reject.optionId } };
	return { outcome: { outcome: "cancelled" } };
}

/**
 * Spawn an ACP server subprocess and manage its JSON-RPC 2.0 session over stdio.
 */
export function openAcpSession(deps, options) {
	const {
		harnessId,
		argv,
		cwd,
		env,
		graceMs = 3_000,
		permissionPolicy = "workspace-write",
		onNotification,
		onStderr,
	} = options;

	let nextId = 1;
	const pending = new Map();
	let closed = false;
	let stderrTail = "";
	const stderrDecoder = new StringDecoder("utf8");

	const handle = deps.spawn({
		argv,
		cwd,
		stdio: {
			stdin: "pipe",
			stdout: "pipe",
			stderr: "pipe",
		},
		graceMs,
		env,
	});

	function writeJson(payload) {
		if (closed || !handle.stdin || handle.stdin.destroyed) {
			throw new ConnectorError(
				"PROCESS_CRASHED",
				`${harnessId} ACP stdin is closed`,
				{ status: 502, harnessId },
			);
		}
		handle.stdin.write(`${JSON.stringify(payload)}\n`);
	}

	function rejectAllPending(error) {
		for (const [, entry] of pending) {
			clearTimeout(entry.timer);
			entry.reject(error);
		}
		pending.clear();
	}

	async function handleServerRequest(msg) {
		const id = msg.id;
		try {
			if (msg.method === "session/request_permission") {
				const result = selectPermissionOption(msg.params, permissionPolicy);
				writeJson({ jsonrpc: "2.0", id, result });
				return;
			}
			writeJson({
				jsonrpc: "2.0",
				id,
				error: {
					code: -32601,
					message: `Method not supported by dsh-agent-connector: ${msg.method}`,
				},
			});
		} catch {
			// Transport already closing
		}
	}

	const parser = createNdjsonParser({
		onJson: (msg) => {
			if (!msg || typeof msg !== "object") return;
			// Response to a client request
			if (Object.hasOwn(msg, "id") && !Object.hasOwn(msg, "method")) {
				const entry = pending.get(msg.id);
				if (!entry) return;
				pending.delete(msg.id);
				clearTimeout(entry.timer);
				if (msg.error) {
					entry.reject(
						new ConnectorError(
							"PROCESS_CRASHED",
							`${harnessId} ACP error (${msg.error.code ?? "rpc"}): ${msg.error.message ?? "unknown error"}`,
							{ status: 502, harnessId },
						),
					);
				} else {
					entry.resolve(msg.result);
				}
				return;
			}
			// Server-initiated request (e.g., permission prompt)
			if (Object.hasOwn(msg, "id") && typeof msg.method === "string") {
				void handleServerRequest(msg);
				return;
			}
			// Notification
			if (typeof msg.method === "string") {
				onNotification?.(msg.method, msg.params);
			}
		},
		onMalformed: (line) => {
			onStderr?.(`ACP non-JSON line: ${line.slice(0, 200)}`);
		},
	});

	if (handle.stdout) {
		handle.stdout.on("data", (chunk) => parser.push(chunk));
		handle.stdout.on("error", () => {});
	}
	if (handle.stderr) {
		handle.stderr.on("data", (chunk) => {
			const text =
				typeof chunk === "string"
					? chunk
					: stderrDecoder.write(Buffer.from(chunk));
			if (text) {
				stderrTail = (stderrTail + text).slice(-16 * 1024);
				onStderr?.(text);
			}
		});
		handle.stderr.on("error", () => {});
	}

	const donePromise = handle.done
		.then((outcome) => {
			closed = true;
			parser.flush();
			const rem = stderrDecoder.end();
			if (rem) stderrTail = (stderrTail + rem).slice(-16 * 1024);
			rejectAllPending(
				new ConnectorError(
					"PROCESS_CRASHED",
					`${harnessId} ACP process exited (code=${outcome?.exitCode ?? "null"})`,
					{ status: 502, harnessId },
				),
			);
			return outcome;
		})
		.catch((err) => {
			closed = true;
			rejectAllPending(
				new ConnectorError(
					"PROCESS_CRASHED",
					`${harnessId} ACP process failed: ${err?.message ?? err}`,
					{ cause: err, status: 502, harnessId },
				),
			);
			throw err;
		});

	function request(method, params, options = {}) {
		if (closed) {
			return Promise.reject(
				new ConnectorError("PROCESS_CRASHED", `${harnessId} ACP closed`, {
					status: 502,
					harnessId,
				}),
			);
		}
		const id = nextId;
		nextId += 1;
		const timeoutMs = options.timeoutMs ?? DEFAULT_RPC_TIMEOUT_MS;
		const signal = options.signal;

		return new Promise((resolve, reject) => {
			let settled = false;
			const cleanup = () => {
				if (signal && onAbort) signal.removeEventListener("abort", onAbort);
			};
			const timer = setTimeout(() => {
				if (settled) return;
				settled = true;
				pending.delete(id);
				cleanup();
				reject(
					new ConnectorError(
						"TURN_TIMEOUT",
						`${harnessId} ACP request "${method}" timed out after ${timeoutMs}ms`,
						{ status: 504, harnessId },
					),
				);
			}, timeoutMs);
			timer.unref?.();

			const onAbort = () => {
				if (settled) return;
				settled = true;
				pending.delete(id);
				clearTimeout(timer);
				cleanup();
				reject(
					new ConnectorError("TURN_ABORTED", `${harnessId} ACP request aborted`, {
						status: 499,
						harnessId,
					}),
				);
			};

			if (signal) {
				if (signal.aborted) {
					clearTimeout(timer);
					reject(
						new ConnectorError(
							"TURN_ABORTED",
							`${harnessId} ACP request aborted`,
							{ status: 499, harnessId },
						),
					);
					return;
				}
				signal.addEventListener("abort", onAbort, { once: true });
			}

			pending.set(id, {
				timer,
				resolve: (val) => {
					if (settled) return;
					settled = true;
					cleanup();
					resolve(val);
				},
				reject: (err) => {
					if (settled) return;
					settled = true;
					cleanup();
					reject(err);
				},
			});

			try {
				writeJson({ jsonrpc: "2.0", id, method, params });
			} catch (err) {
				pending.delete(id);
				clearTimeout(timer);
				cleanup();
				reject(err);
			}
		});
	}

	function notify(method, params) {
		try {
			writeJson({ jsonrpc: "2.0", method, params });
		} catch {
			// Best effort for cancellation/shutdown notifications
		}
	}

	async function close() {
		closed = true;
		try {
			if (handle.stdin && !handle.stdin.destroyed) handle.stdin.end();
		} catch {
			// Ignore
		}
		try {
			handle.terminate();
			await handle
				.waitForExit?.(AbortSignal.timeout(graceMs + 1_000))
				.catch(() => {});
		} catch {
			// Ignore
		}
		await donePromise.catch(() => {});
	}

	return {
		request,
		notify,
		close,
		stderrDiagnostic: () => limitDiagnostic(stderrTail),
	};
}

export function mapAcpStopReason(reason) {
	switch (reason) {
		case "end_turn":
		case undefined:
			return "completed";
		case "cancelled":
			return "aborted";
		case "max_tokens":
			return "max-tokens";
		case "refusal":
			return "refusal";
		default:
			return "error";
	}
}

/**
 * Shared ACP turn lifecycle used by ACP-capable adapters (`antigravity`, `gemini`).
 * Handles `initialize`, `session/load` vs `session/new`, `session/update` translation,
 * `session/cancel` on abort, and guaranteed cleanup.
 */
export async function runAcpTurn(runtime, options) {
	const {
		harnessId,
		argv,
		request,
		emit,
		acpMode,
		onErrorDiagnostic,
	} = options;

	let accumulatedText = "";
	let nativeSessionId = request.nativeSessionId ?? null;
	let promptStarted = false;

	const acp = runtime.openAcp({
		harnessId,
		argv,
		cwd: request.cwd,
		env: runtime.env,
		permissionPolicy: request.permissionPolicy,
		onNotification(method, params) {
			if (method !== "session/update" || !params?.update) return;
			// `session/load` replays prior turn chunks before `session/prompt` starts;
			// ignore historical replay so resumed turns emit only new turn output.
			if (!promptStarted) return;
			const update = params.update;
			const kind = update.sessionUpdate;
			if (kind === "agent_message_chunk" && update.content?.text) {
				accumulatedText += update.content.text;
				emit({ type: "text.delta", text: update.content.text });
			} else if (kind === "agent_thought_chunk" && update.content?.text) {
				emit({ type: "reasoning.delta", text: update.content.text });
			} else if (kind === "tool_call") {
				emit({
					type: "tool.start",
					toolCallId: update.toolCallId,
					name: update.title ?? update.kind ?? "tool",
				});
			} else if (kind === "tool_call_update") {
				if (update.status === "completed" || update.status === "failed") {
					emit({
						type: "tool.end",
						toolCallId: update.toolCallId,
						name: update.title ?? "tool",
						isError: update.status === "failed",
					});
				}
			}
		},
		onStderr(text) {
			emit({ type: "diagnostic", stream: "stderr", text });
		},
	});

	const onAbort = () => {
		if (nativeSessionId) {
			acp.notify("session/cancel", { sessionId: nativeSessionId });
		}
	};
	request.signal?.addEventListener("abort", onAbort, { once: true });

	try {
		const initRes = await acp.request(
			"initialize",
			{
				protocolVersion: 1,
				clientCapabilities: {},
				clientInfo: { name: "dsh-agent-connector", version: "0.1.0" },
			},
			{ signal: request.signal, timeoutMs: 20_000 },
		);

		let sessionModels;
		if (
			request.nativeSessionId &&
			initRes?.agentCapabilities?.loadSession === true
		) {
			const loaded = await acp.request(
				"session/load",
				{
					sessionId: request.nativeSessionId,
					cwd: request.cwd,
					mcpServers: [],
				},
				{ signal: request.signal, timeoutMs: 20_000 },
			);
			nativeSessionId = request.nativeSessionId;
			sessionModels = loaded?.models;
		} else {
			const created = await acp.request(
				"session/new",
				{ cwd: request.cwd, mcpServers: [] },
				{ signal: request.signal, timeoutMs: 20_000 },
			);
			nativeSessionId = created?.sessionId ?? nativeSessionId;
			sessionModels = created?.models;
		}

		if (acpMode) {
			await acp
				.request(
					"session/set_config_option",
					{ sessionId: nativeSessionId, configId: "mode", value: acpMode },
					{ signal: request.signal, timeoutMs: 10_000 },
				)
				.catch(() => {});
		}

		if (request.model) {
			try {
				await acp.request(
					"session/set_model",
					{ sessionId: nativeSessionId, modelId: request.model },
					{ signal: request.signal, timeoutMs: 10_000 },
				);
			} catch {
				await acp
					.request(
						"session/set_config_option",
						{ sessionId: nativeSessionId, configId: "model", value: request.model },
						{ signal: request.signal, timeoutMs: 10_000 },
					)
					.catch(() => {});
			}
		}

		if (request.effort) {
			await acp
				.request(
					"session/set_config_option",
					{
						sessionId: nativeSessionId,
						configId: "thought_level",
						value: request.effort,
					},
					{ signal: request.signal, timeoutMs: 10_000 },
				)
				.catch(() => {});
		}

		emit({
			type: "session.init",
			nativeSessionId,
			model: request.model ?? sessionModels?.currentModelId ?? null,
		});

		promptStarted = true;
		const promptRes = await acp.request(
			"session/prompt",
			{
				sessionId: nativeSessionId,
				prompt: [{ type: "text", text: request.prompt }],
			},
			{ signal: request.signal, timeoutMs: request.timeoutMs },
		);

		let usage;
		if (promptRes?.usage && typeof promptRes.usage === "object") {
			usage = {
				inputTokens: promptRes.usage.inputTokens,
				outputTokens: promptRes.usage.outputTokens,
				cacheReadTokens: promptRes.usage.cachedReadTokens,
				totalTokens: promptRes.usage.totalTokens,
			};
			emit({ type: "usage", ...usage });
		}

		return {
			stopReason: mapAcpStopReason(promptRes?.stopReason),
			finalText: accumulatedText,
			nativeSessionId,
			diagnostic: acp.stderrDiagnostic(),
			usage,
		};
	} catch (error) {
		if (error instanceof ConnectorError && error.code === "TURN_ABORTED") {
			return {
				stopReason: "aborted",
				finalText: accumulatedText,
				nativeSessionId,
				diagnostic: acp.stderrDiagnostic(),
			};
		}
		if (typeof onErrorDiagnostic === "function") {
			onErrorDiagnostic(acp.stderrDiagnostic() ?? error?.message ?? "", error);
		}
		throw error;
	} finally {
		request.signal?.removeEventListener("abort", onAbort);
		await acp.close();
	}
}
