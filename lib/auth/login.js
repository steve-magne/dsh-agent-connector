/**
 * Google Antigravity interactive sign-in, managed from the Settings page.
 *
 * `agy acp --login` is a terminal-auth flow: it prints a Google consent URL,
 * then reads the authorization code (or the full callback URL) from stdin.
 * The process is kept alive between the two HTTP requests the browser makes,
 * so the authorization code never has to be stored: it is written to the
 * child's stdin and forgotten. Tokens stay owned by `agy` itself.
 */

import { randomUUID } from "node:crypto";
import { homedir } from "node:os";
import { agyBinaryCandidates } from "../adapters/antigravity.js";
import { limitDiagnostic } from "../core/errors.js";
import { resolveBinary } from "../runtime/runner.js";

const LOGIN_TIMEOUT_MS = 10 * 60_000;
const MAX_LOGIN_OUTPUT_BYTES = 64 * 1024;
const MAX_CODE_LENGTH = 8 * 1024;
const ANSI_RE = /\x1b\[[0-9;?]*[A-Za-z]/g;
const CONSENT_URL_RE = /https:\/\/(?:accounts\.google\.com|antigravity\.google)\/[^\s"'<>]+/;
const AUTH_CODE_PROMPT_RE = /paste the authorization code|authorization code/i;

function stripAnsi(text) {
	return String(text ?? "").replace(ANSI_RE, "");
}

function appendTail(current, chunkText) {
	const next = current + chunkText;
	if (Buffer.byteLength(next, "utf8") <= MAX_LOGIN_OUTPUT_BYTES) return next;
	const buf = Buffer.from(next, "utf8");
	return buf.subarray(buf.byteLength - MAX_LOGIN_OUTPUT_BYTES).toString("utf8");
}

function loginErrorLine(state) {
	const text = stripAnsi(
		[state.stderrTail, state.stdoutTail].filter(Boolean).join("\n"),
	);
	const lines = text
		.split(/[\r\n]+/)
		.map((line) => line.trim())
		.filter((line) => line.length > 0)
		// The CLI's structured log prefixes are `I…`, `W…`, `E…`; prefer the
		// human error line that follows them.
		.filter((line) => !/^[IWE]\d{4}\s/.test(line));
	const errorLine =
		[...lines].reverse().find((line) => /error|denied|cancel|fail|invalid/i.test(line)) ??
		lines[lines.length - 1];
	return (
		limitDiagnostic(errorLine ?? "Google sign-in failed") ??
		"Google sign-in failed"
	);
}

/**
 * Owns at most one in-flight `agy acp --login` process and exposes it to the
 * Settings page as a small pollable state machine.
 */
export class AntigravityLoginManager {
	/**
	 * @param {object} deps
	 * @param {(spec: object) => object} deps.spawn
	 * @param {(cmd: string, env?: object, signal?: AbortSignal) => Promise<string>} deps.resolveExecutable
	 * @param {object} deps.config
	 * @param {NodeJS.ProcessEnv} [deps.env]
	 * @param {() => number} [deps.now]
	 * @param {() => void} [deps.onSuccess]
	 * @param {{ warn: (message: string) => void }} [deps.logger]
	 */
	constructor(deps) {
		if (typeof deps?.spawn !== "function" || typeof deps?.resolveExecutable !== "function") {
			throw new TypeError("AntigravityLoginManager requires subprocess spawn and resolveExecutable");
		}
		this.deps = deps;
		this.config = deps.config;
		this.sourceEnv = deps.env ?? process.env;
		this.now = typeof deps.now === "function" ? deps.now : Date.now;
		this.onSuccess = typeof deps.onSuccess === "function" ? deps.onSuccess : undefined;
		this.logger = deps.logger;
		this.timeoutMs =
			Number.isFinite(deps.config?.loginTimeoutMs) && deps.config.loginTimeoutMs > 0
				? deps.config.loginTimeoutMs
				: LOGIN_TIMEOUT_MS;
		this.active = null;
		this.settled = new Map();
		this.starting = null;
		this.disposed = false;
	}

	/**
	 * Start a sign-in flow. A second call while one is waiting returns the
	 * existing flow instead of spawning a competing process.
	 * @returns {Promise<object>} public login state.
	 */
	async start() {
		if (this.disposed) throw new Error("login manager is disposed");
		if (
			this.active !== null &&
			["starting", "waiting", "submitted"].includes(this.active.status)
		) {
			return this.#public(this.active);
		}
		if (this.starting !== null) return this.starting;

		this.starting = this.#start();
		try {
			return await this.starting;
		} finally {
			this.starting = null;
		}
	}

	async #start() {
		const binary = await resolveBinary(
			this.deps.resolveExecutable,
			[this.config?.binaries?.antigravity, ...agyBinaryCandidates()].filter(Boolean),
			undefined,
		);
		if (!binary) {
			const error = new Error(
				"Google Antigravity CLI (`agy`) was not found; install it or set `binaries.antigravity`.",
			);
			error.code = "HARNESS_UNAVAILABLE";
			error.status = 503;
			throw error;
		}

		const controller = new AbortController();
		const state = {
			id: randomUUID(),
			status: "starting",
			url: null,
			message: null,
			startedAt: this.now(),
			finishedAt: null,
			handle: null,
			controller,
			stdoutTail: "",
			stderrTail: "",
			timer: null,
		};

		const handle = this.deps.spawn({
			argv: [binary, "acp", "--login"],
			cwd: this.config?.defaultCwd ?? homedir(),
			stdio: {
				stdin: "pipe",
				stdout: "pipe",
				stderr: "pipe",
			},
			graceMs: this.config?.graceMs ?? 3_000,
			signal: controller.signal,
			env: undefined,
		});
		state.handle = handle;

		const onData = (stream, chunk) => {
			const decoded = Buffer.isBuffer(chunk) ? chunk.toString("utf8") : String(chunk);
			if (!decoded) return;
			if (stream === "stdout") {
				state.stdoutTail = appendTail(state.stdoutTail, decoded);
			} else {
				state.stderrTail = appendTail(state.stderrTail, decoded);
			}
			const combined = stripAnsi(`${state.stdoutTail}\n${state.stderrTail}`);
			if (state.url === null) {
				const match = combined.match(CONSENT_URL_RE);
				if (match) {
					state.url = match[0];
					state.status = "waiting";
				}
			}
			if (state.status === "starting" && AUTH_CODE_PROMPT_RE.test(combined)) {
				state.status = "waiting";
			}
		};

		handle.stdout?.on("data", (chunk) => onData("stdout", chunk));
		handle.stderr?.on("data", (chunk) => onData("stderr", chunk));
		handle.stdout?.on("error", () => {});
		handle.stderr?.on("error", () => {});

		state.timer = setTimeout(() => {
			if (["starting", "waiting", "submitted"].includes(state.status)) {
				state.status = "expired";
				state.message = "Google sign-in timed out; start again from Settings.";
				this.#settle(state, { terminate: true });
			}
		}, this.timeoutMs);

		void handle.done
			.then((outcome) => this.#finish(state, outcome))
			.catch((error) => {
				if (state.status === "cancelled" || state.status === "success") return;
				state.status = "error";
				state.message = limitDiagnostic(error?.message ?? String(error)) ?? "Google sign-in failed";
				this.#settle(state, { terminate: false });
			});

		this.active = state;
		return this.#public(state);
	}

	#finish(state, outcome) {
		if (state.status === "cancelled" || state.status === "success" || state.status === "expired") {
			return;
		}
		clearTimeout(state.timer);
		state.finishedAt = this.now();
		if ((outcome?.exitCode ?? 1) === 0) {
			state.status = "success";
			state.message = "Google account connected.";
			this.#settle(state, { terminate: false });
			try {
				this.onSuccess?.();
			} catch (error) {
				this.logger?.warn?.(
					`agent-connector: the sign-in succeeded but the model catalog refresh failed: ${String(error)}`,
				);
			}
			return;
		}
		state.status = "error";
		state.message = loginErrorLine(state);
		this.#settle(state, { terminate: false });
	}

	/**
	 * Write one authorization code (or full callback URL) to the waiting process.
	 * @param {string} id - login id.
	 * @param {string} code - pasted authorization code or callback URL.
	 * @returns {Promise<object>} public login state.
	 */
	async submit(id, code) {
		const state = this.#require(id);
		if (state.status !== "waiting" && state.status !== "submitted") {
			throw Object.assign(new Error(`login ${id} is not waiting for a code`), {
				code: "LOGIN_NOT_WAITING",
				status: 409,
			});
		}
		if (typeof code !== "string") {
			throw Object.assign(new Error("authorization code must be a string"), {
				code: "INVALID_ARGUMENT",
				status: 400,
			});
		}
		const trimmed = code.trim();
		if (trimmed.length === 0) {
			throw Object.assign(new Error("authorization code is empty"), {
				code: "INVALID_ARGUMENT",
				status: 400,
			});
		}
		if (trimmed.length > MAX_CODE_LENGTH || /[\r\n]/.test(trimmed)) {
			throw Object.assign(new Error("authorization code is not a single reasonable line"), {
				code: "INVALID_ARGUMENT",
				status: 400,
			});
		}
		const stdin = state.handle?.stdin;
		if (!stdin || typeof stdin.write !== "function") {
			throw Object.assign(new Error("the sign-in process is no longer accepting input"), {
				code: "LOGIN_CLOSED",
				status: 409,
			});
		}
		try {
			state.status = "submitted";
			state.message = "Waiting for Google to confirm the authorization…";
			stdin.write(`${trimmed}\n`);
		} catch (error) {
			state.status = "error";
			state.message = limitDiagnostic(error?.message ?? String(error)) ?? "could not submit the code";
			this.#settle(state, { terminate: true });
		}
		return this.#public(state);
	}

	/**
	 * Abort the in-flight sign-in process.
	 * @param {string} id - login id.
	 * @returns {Promise<object>} public login state.
	 */
	async cancel(id) {
		const state = this.#require(id);
		if (["success", "error", "cancelled", "expired"].includes(state.status)) {
			return this.#public(state);
		}
		state.status = "cancelled";
		state.message = "Google sign-in cancelled.";
		this.#settle(state, { terminate: true });
		return this.#public(state);
	}

	/**
	 * Read one login flow, active or recently settled.
	 * @param {string} id - login id.
	 * @returns {object | null} public login state.
	 */
	get(id) {
		if (this.active?.id === id) return this.#public(this.active);
		const settled = this.settled.get(id);
		return settled ? this.#public(settled) : null;
	}

	/**
	 * Public snapshot of the active flow while it still needs the page's
	 * attention. Settled flows stay readable through {@link get} for the last
	 * poll, but they do not come back on a Settings reconnect.
	 */
	current() {
		if (!this.active || !this.#pending(this.active.status)) return null;
		return this.#public(this.active);
	}

	#pending(status) {
		return status === "starting" || status === "waiting" || status === "submitted";
	}

	#require(id) {
		const state = this.active?.id === id ? this.active : this.settled.get(id);
		if (!state) {
			throw Object.assign(new Error(`unknown login flow "${id}"`), {
				code: "LOGIN_NOT_FOUND",
				status: 404,
			});
		}
		return state;
	}

	#settle(state, { terminate }) {
		clearTimeout(state.timer);
		state.timer = null;
		state.finishedAt ??= this.now();
		if (terminate) {
			try {
				state.handle?.terminate?.();
			} catch {
				// Already gone.
			}
		}
		this.settled.set(state.id, state);
		// Bound the settled-history map; one page only ever polls the latest flow.
		while (this.settled.size > 8) {
			const oldest = this.settled.keys().next().value;
			this.settled.delete(oldest);
		}
	}

	#public(state) {
		return {
			id: state.id,
			status: state.status,
			url: state.url,
			message: state.message,
			startedAt: state.startedAt,
			finishedAt: state.finishedAt,
		};
	}

	/** Terminate the active process and forget every flow. */
	dispose() {
		this.disposed = true;
		if (this.active && !["success", "error", "cancelled", "expired"].includes(this.active.status)) {
			this.active.status = "cancelled";
			this.active.message = "Google sign-in cancelled.";
		}
		clearTimeout(this.active?.timer);
		this.active?.handle?.terminate?.();
		this.active = null;
		this.settled.clear();
	}
}
