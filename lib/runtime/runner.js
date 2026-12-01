/**
 * Subprocess execution helpers built strictly on DSH's `ctx.subprocess` seam.
 * Handles executable lookup, piped streaming, bounded stderr diagnostics,
 * AbortSignal + timeout composition, and graceful tree-scoped termination.
 */

import { StringDecoder } from "node:string_decoder";
import { ConnectorError, limitDiagnostic } from "../core/errors.js";
import { createNdjsonParser } from "./ndjson.js";

const DEFAULT_MAX_STDERR_BYTES = 16 * 1024;
const DEFAULT_MAX_STDOUT_BYTES = 2 * 1024 * 1024;

/**
 * Append a bounded tail string without unbounded memory growth.
 */
function appendTail(current, chunkText, maxBytes) {
	const next = current + chunkText;
	if (Buffer.byteLength(next, "utf8") <= maxBytes) return next;
	const buf = Buffer.from(next, "utf8");
	return buf.subarray(buf.byteLength - maxBytes).toString("utf8");
}

/**
 * Build explicit env map for a child process from `allowEnvPassthrough`.
 * Note: `ctx.subprocess.spawn` already scrubs credential-shaped names
 * (`*KEY*`, `*SECRET*`, `*TOKEN*`, `*PASSWORD*`) and `DSH_*` from `process.env`
 * before merging `spec.env`.
 */
export function buildChildEnv(allowlist = [], extraEnv = {}, sourceEnv = process.env) {
	const env = {};
	for (const key of allowlist) {
		if (Object.hasOwn(sourceEnv, key) && sourceEnv[key] !== undefined) {
			env[key] = sourceEnv[key];
		}
	}
	for (const [key, value] of Object.entries(extraEnv)) {
		if (value === undefined) {
			env[key] = undefined;
		} else {
			env[key] = String(value);
		}
	}
	return Object.keys(env).length > 0 ? env : undefined;
}

/**
 * Resolve the first matching executable name/path using `ctx.subprocess.resolveExecutable`.
 */
export async function resolveBinary(resolveExecutable, candidates, signal) {
	for (const candidate of candidates) {
		if (!candidate) continue;
		try {
			const resolved = await resolveExecutable(candidate, undefined, signal);
			if (resolved) return resolved;
		} catch {
			// Try next candidate
		}
	}
	return null;
}

/**
 * Run a short-lived probe command (e.g. `--version` or `auth status --json`).
 */
export async function runProbeCommand(deps, options) {
	const {
		argv,
		cwd,
		timeoutMs = 10_000,
		graceMs = 1_500,
		signal,
		env,
	} = options;

	const timeoutController = new AbortController();
	const timer = setTimeout(() => timeoutController.abort(), timeoutMs);
	timer.unref?.();

	const combinedSignal = signal
		? AbortSignal.any([signal, timeoutController.signal])
		: timeoutController.signal;

	let handle;
	try {
		handle = deps.spawn({
			argv,
			cwd,
			stdio: {
				stdin: "ignore",
				stdout: { maxBytes: 128 * 1024 },
				stderr: { maxBytes: 32 * 1024 },
			},
			graceMs,
			signal: combinedSignal,
			env,
		});
		const outcome = await handle.done;
		const stdout = handle.collected?.stdout?.readFrom(0)?.text ?? "";
		const stderr = handle.collected?.stderr?.readFrom(0)?.text ?? "";
		return {
			exitCode: outcome?.exitCode ?? null,
			signal: outcome?.signal ?? null,
			timedOut: timeoutController.signal.aborted,
			aborted: Boolean(signal?.aborted),
			stdout,
			stderr,
		};
	} finally {
		clearTimeout(timer);
		if (handle) {
			try {
				handle.terminate();
			} catch {
				// Already settled
			}
		}
	}
}

/**
 * Run a streaming NDJSON CLI process via `ctx.subprocess.spawn`.
 * Delivers parsed JSON objects line-by-line, tracks bounded stderr tail,
 * and cleans up the child process tree on abort, timeout, or completion.
 */
export async function runNdjsonCommand(deps, options) {
	const {
		harnessId,
		argv,
		cwd,
		stdinData,
		env,
		graceMs = 3_000,
		timeoutMs = 600_000,
		signal,
		onJson,
		onMalformedLine,
		onStderr,
	} = options;

	const timeoutController = new AbortController();
	let timedOut = false;
	const timer = setTimeout(() => {
		timedOut = true;
		timeoutController.abort();
	}, timeoutMs);
	timer.unref?.();

	const combinedSignal = signal
		? AbortSignal.any([signal, timeoutController.signal])
		: timeoutController.signal;

	let handle;
	let stderrTail = "";
	const stderrDecoder = new StringDecoder("utf8");

	const parser = createNdjsonParser({
		onJson: (obj, raw) => {
			onJson?.(obj, raw);
		},
		onMalformed: (raw, err) => {
			onMalformedLine?.(raw, err);
		},
	});

	try {
		handle = deps.spawn({
			argv,
			cwd,
			stdio: {
				stdin: stdinData !== undefined ? { data: stdinData } : "ignore",
				stdout: "pipe",
				stderr: "pipe",
			},
			graceMs,
			signal: combinedSignal,
			env,
		});

		if (handle.stdout) {
			handle.stdout.on("data", (chunk) => {
				parser.push(chunk);
			});
			handle.stdout.on("error", () => {});
		}

		if (handle.stderr) {
			handle.stderr.on("data", (chunk) => {
				const text =
					typeof chunk === "string"
						? chunk
						: stderrDecoder.write(Buffer.from(chunk));
				if (text) {
					stderrTail = appendTail(stderrTail, text, DEFAULT_MAX_STDERR_BYTES);
					onStderr?.(text);
				}
			});
			handle.stderr.on("error", () => {});
		}

		const outcome = await handle.done;
		parser.flush();
		const remErr = stderrDecoder.end();
		if (remErr) {
			stderrTail = appendTail(stderrTail, remErr, DEFAULT_MAX_STDERR_BYTES);
		}

		return {
			exitCode: outcome?.exitCode ?? null,
			signal: outcome?.signal ?? null,
			timedOut,
			aborted: Boolean(signal?.aborted),
			stderrDiagnostic: limitDiagnostic(stderrTail),
		};
	} catch (error) {
		throw new ConnectorError(
			"PROCESS_CRASHED",
			`failed to run ${harnessId}: ${error?.message ?? error}`,
			{ cause: error, status: 502, harnessId },
		);
	} finally {
		clearTimeout(timer);
		if (handle) {
			try {
				handle.terminate();
				await handle
					.waitForExit?.(AbortSignal.timeout(graceMs + 1_000))
					.catch(() => {});
			} catch {
				// Ignore cleanup errors
			}
		}
	}
}

/**
 * Run one streaming NDJSON CLI process and yield each parsed event as it
 * arrives. The generator's return value carries the exit facts, so a caller
 * can map live events into a response protocol and still classify the final
 * outcome (abort, timeout, auth failure, exit code) after the stream ends.
 *
 * Structurally this mirrors {@link runNdjsonCommand}, but it does not buffer
 * stdout: it consumes the stdout pipe itself and applies backpressure while
 * the consumer is paused. Teardown is tree-scoped like every runner here.
 *
 * @param {object} deps - `{ spawn }` subprocess seam.
 * @param {object} options
 * @returns {AsyncGenerator<unknown, object>} parsed JSON events, returning exit facts.
 */
export async function* streamNdjsonCommand(deps, options) {
	const {
		harnessId = "process",
		argv,
		cwd,
		stdinData,
		env,
		graceMs = 3_000,
		timeoutMs = 600_000,
		signal,
	} = options;

	const timeoutController = new AbortController();
	let timedOut = false;
	const timer = setTimeout(() => {
		timedOut = true;
		timeoutController.abort();
	}, timeoutMs);
	timer.unref?.();

	const combinedSignal = signal
		? AbortSignal.any([signal, timeoutController.signal])
		: timeoutController.signal;

	let handle;
	let stderrTail = "";
	const stderrDecoder = new StringDecoder("utf8");
	const queue = [];
	const parser = createNdjsonParser({
		onJson: (parsed) => queue.push(parsed),
		onMalformed: (rawLine) => queue.push({ __malformed: rawLine }),
	});

	try {
		handle = deps.spawn({
			argv,
			cwd,
			stdio: {
				stdin: stdinData !== undefined ? { data: stdinData } : "ignore",
				stdout: "pipe",
				stderr: "pipe",
			},
			graceMs,
			signal: combinedSignal,
			env,
		});

		if (!handle.stdout) {
			throw new Error("streaming runner requires a stdout pipe");
		}
		handle.stdout.on("error", () => {});

		if (handle.stderr) {
			handle.stderr.on("data", (chunk) => {
				const text =
					typeof chunk === "string"
						? chunk
						: stderrDecoder.write(Buffer.from(chunk));
				if (text) {
					stderrTail = appendTail(stderrTail, text, DEFAULT_MAX_STDERR_BYTES);
				}
			});
			handle.stderr.on("error", () => {});
		}

		for await (const chunk of handle.stdout) {
			parser.push(chunk);
			while (queue.length > 0) {
				yield queue.shift();
			}
		}
		parser.flush();
		while (queue.length > 0) {
			yield queue.shift();
		}

		const outcome = await handle.done;
		const remErr = stderrDecoder.end();
		if (remErr) {
			stderrTail = appendTail(stderrTail, remErr, DEFAULT_MAX_STDERR_BYTES);
		}

		return {
			exitCode: outcome?.exitCode ?? null,
			signal: outcome?.signal ?? null,
			timedOut,
			aborted: Boolean(signal?.aborted),
			stderrDiagnostic: limitDiagnostic(stderrTail),
		};
	} catch (error) {
		throw new ConnectorError(
			"PROCESS_CRASHED",
			`failed to run ${harnessId}: ${error?.message ?? error}`,
			{ cause: error, status: 502, harnessId },
		);
	} finally {
		clearTimeout(timer);
		if (handle) {
			try {
				handle.terminate();
				await handle
					.waitForExit?.(AbortSignal.timeout(graceMs + 1_000))
					.catch(() => {});
			} catch {
				// Ignore cleanup errors
			}
		}
	}
}

/**
 * Run a plain text/print CLI process (non-JSON stdout fallback, e.g., `agy -p`).
 */
export async function runTextCommand(deps, options) {
	const {
		harnessId,
		argv,
		cwd,
		stdinData,
		env,
		graceMs = 3_000,
		timeoutMs = 600_000,
		signal,
		onTextChunk,
		onStderr,
	} = options;

	const timeoutController = new AbortController();
	let timedOut = false;
	const timer = setTimeout(() => {
		timedOut = true;
		timeoutController.abort();
	}, timeoutMs);
	timer.unref?.();

	const combinedSignal = signal
		? AbortSignal.any([signal, timeoutController.signal])
		: timeoutController.signal;

	let handle;
	let stdoutText = "";
	let stderrTail = "";
	const stdoutDecoder = new StringDecoder("utf8");
	const stderrDecoder = new StringDecoder("utf8");

	try {
		handle = deps.spawn({
			argv,
			cwd,
			stdio: {
				stdin: stdinData !== undefined ? { data: stdinData } : "ignore",
				stdout: "pipe",
				stderr: "pipe",
			},
			graceMs,
			signal: combinedSignal,
			env,
		});

		if (handle.stdout) {
			handle.stdout.on("data", (chunk) => {
				const text =
					typeof chunk === "string"
						? chunk
						: stdoutDecoder.write(Buffer.from(chunk));
				if (text) {
					stdoutText = appendTail(stdoutText, text, DEFAULT_MAX_STDOUT_BYTES);
					onTextChunk?.(text);
				}
			});
			handle.stdout.on("error", () => {});
		}

		if (handle.stderr) {
			handle.stderr.on("data", (chunk) => {
				const text =
					typeof chunk === "string"
						? chunk
						: stderrDecoder.write(Buffer.from(chunk));
				if (text) {
					stderrTail = appendTail(stderrTail, text, DEFAULT_MAX_STDERR_BYTES);
					onStderr?.(text);
				}
			});
			handle.stderr.on("error", () => {});
		}

		const outcome = await handle.done;
		const remOut = stdoutDecoder.end();
		if (remOut) {
			stdoutText = appendTail(stdoutText, remOut, DEFAULT_MAX_STDOUT_BYTES);
			onTextChunk?.(remOut);
		}
		const remErr = stderrDecoder.end();
		if (remErr) {
			stderrTail = appendTail(stderrTail, remErr, DEFAULT_MAX_STDERR_BYTES);
		}

		return {
			exitCode: outcome?.exitCode ?? null,
			signal: outcome?.signal ?? null,
			timedOut,
			aborted: Boolean(signal?.aborted),
			stdout: stdoutText,
			stderrDiagnostic: limitDiagnostic(stderrTail),
		};
	} catch (error) {
		throw new ConnectorError(
			"PROCESS_CRASHED",
			`failed to run ${harnessId}: ${error?.message ?? error}`,
			{ cause: error, status: 502, harnessId },
		);
	} finally {
		clearTimeout(timer);
		if (handle) {
			try {
				handle.terminate();
				await handle
					.waitForExit?.(AbortSignal.timeout(graceMs + 1_000))
					.catch(() => {});
			} catch {
				// Ignore cleanup errors
			}
		}
	}
}
