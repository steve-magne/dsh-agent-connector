/**
 * Google Antigravity account connection facts.
 *
 * One cache serves both the Settings connection page and the Google model
 * adapter: "is the CLI installed?", "is a Google account signed in?", and
 * "which models does that account currently serve?". The CLI's own `agy models`
 * command is the authoritative probe — it succeeds only for an authenticated
 * account and prints the live model catalog — so nothing here reads or
 * extracts OAuth tokens.
 */

import { homedir } from "node:os";
import { agyBinaryCandidates, AUTH_ERROR_RE, parseAgyModelsOutput } from "../adapters/antigravity.js";
import { normalizeVersion } from "./contracts.js";
import { ConnectorError, limitDiagnostic } from "./errors.js";
import { buildChildEnv, resolveBinary, runProbeCommand } from "../runtime/runner.js";

export const CONNECTION_PROBE_TTL_MS = 60_000;

const VERSION_TIMEOUT_MS = 8_000;
const MODELS_TIMEOUT_MS = 20_000;

function logTailFromProbe(probe) {
	return limitDiagnostic(
		[probe?.stderr, probe?.stdout].filter(Boolean).join("\n"),
	);
}

function isAuthFailure(probe) {
	const text = `${probe?.stderr ?? ""}\n${probe?.stdout ?? ""}`;
	return AUTH_ERROR_RE.test(text) || /not logged|sign in|authenticate/i.test(text);
}

/**
 * Cache and probe the local Google Antigravity CLI connection.
 */
export class AntigravityConnection {
	/**
	 * @param {object} deps
	 * @param {(spec: object) => object} deps.spawn
	 * @param {(cmd: string, env?: object, signal?: AbortSignal) => Promise<string>} deps.resolveExecutable
	 * @param {object} deps.config - normalized plugin config
	 * @param {NodeJS.ProcessEnv} [deps.env]
	 * @param {() => number} [deps.now]
	 * @param {(state: object) => void} [deps.onChange] - fired when the
	 *   connection signature changes, so the model provider can republish.
	 */
	constructor(deps) {
		if (typeof deps?.spawn !== "function" || typeof deps?.resolveExecutable !== "function") {
			throw new ConnectorError(
				"INVALID_ARGUMENT",
				"AntigravityConnection requires subprocess spawn and resolveExecutable",
			);
		}
		this.deps = deps;
		this.config = deps.config;
		this.sourceEnv = deps.env ?? process.env;
		this.now = typeof deps.now === "function" ? deps.now : Date.now;
		this.onChange = typeof deps.onChange === "function" ? deps.onChange : undefined;
		this.state = null;
		this.inFlight = null;
		this.signature = null;
	}

	/** Drop the cached facts so the next read probes the live CLI again. */
	invalidate() {
		this.state = null;
	}

	/** Last cached facts, or null when nothing has been probed yet. */
	cached() {
		return this.state;
	}

	/**
	 * Read connection facts, reusing a settled probe for the TTL.
	 * @param {{ force?: boolean }} [options]
	 * @returns {Promise<object>} detached status facts.
	 */
	async probe(options = {}) {
		if (options.force === true && this.inFlight !== null) {
			// A forced probe must observe the CLI *now*, not a probe that was
			// already running before the caller asked (typically right after a
			// sign-in invalidated the cache).
			await this.inFlight.catch(() => {});
		}
		if (
			options.force !== true &&
			this.state !== null &&
			this.now() - this.state.checkedAt < CONNECTION_PROBE_TTL_MS
		) {
			return this.state;
		}
		if (this.inFlight !== null) return this.inFlight;

		this.inFlight = this.#probe()
			.then((state) => {
				const signature = JSON.stringify([
					state.installed,
					state.executablePath ?? null,
					state.version ?? null,
					state.authStatus,
					state.models.map((model) => model.id),
				]);
				// Publish the new facts BEFORE notifying: the `llm/adapters-updated`
				// event makes clients refetch the catalog synchronously enough to
				// observe this state, never the previous one.
				this.state = state;
				if (signature !== this.signature) {
					this.signature = signature;
					try {
						this.onChange?.(state);
					} catch {
						// A model-registry notification cannot fail a probe.
					}
				}
				return state;
			})
			.catch((error) => {
				const state = {
					installed: this.state?.installed ?? false,
					executablePath: this.state?.executablePath ?? null,
					version: this.state?.version ?? null,
					authStatus: "error",
					authHint: limitDiagnostic(error?.message ?? String(error)) ?? "probe failed",
					models: [],
					checkedAt: this.now(),
				};
				this.state = state;
				return state;
			})
			.finally(() => {
				this.inFlight = null;
			});

		return this.inFlight;
	}

	/**
	 * Model catalog for the LLM provider. Empty until a Google account is
	 * signed in, so the composer does not offer routes that cannot answer.
	 *
	 * This read is deliberately non-blocking: the model picker asks for every
	 * provider's catalog while it renders, and `agy models` takes a couple of
	 * seconds. The first call returns the last known catalog (or none) and
	 * starts a background probe; a changed result republishes the provider
	 * route through {@link AntigravityConnection}'s `onChange`, which makes the
	 * picker refetch. The Settings page still awaits `probe()` for exact facts.
	 *
	 * @returns {Promise<Array<{ id: string, name: string }>>}
	 */
	async listModels() {
		const stale =
			this.state !== null &&
			this.now() - this.state.checkedAt >= CONNECTION_PROBE_TTL_MS;
		if ((this.state === null || stale) && this.inFlight === null) {
			void this.probe().catch(() => {});
		}
		return this.state?.authStatus === "connected" ? this.state.models : [];
	}

	async #probe() {
		const candidates = [
			this.config?.binaries?.antigravity,
			...agyBinaryCandidates(),
		].filter(Boolean);

		const executablePath = await resolveBinary(
			this.deps.resolveExecutable,
			candidates,
			undefined,
		);
		if (!executablePath) {
			return {
				installed: false,
				executablePath: null,
				version: null,
				authStatus: "not-installed",
				authHint:
					"Install the Google Antigravity CLI (`agy`) or set `binaries.antigravity` in the plugin config.",
				models: [],
				checkedAt: this.now(),
			};
		}

		const env = buildChildEnv(
			this.config?.allowEnvPassthrough?.antigravity ?? [],
			{},
			this.sourceEnv,
		);
		const cwd = this.config?.defaultCwd ?? homedir();

		let version;
		try {
			const versionProbe = await runProbeCommand(this.deps, {
				argv: [executablePath, "--version"],
				cwd,
				timeoutMs: VERSION_TIMEOUT_MS,
				env,
			});
			version = normalizeVersion(versionProbe.stdout || versionProbe.stderr);
		} catch {
			// Version is presentation-only; a failed probe does not hide the route.
		}

		let modelsProbe;
		try {
			modelsProbe = await runProbeCommand(this.deps, {
				argv: [executablePath, "models"],
				cwd,
				timeoutMs: MODELS_TIMEOUT_MS,
				env,
			});
		} catch (error) {
			return {
				installed: true,
				executablePath,
				version,
				authStatus: "error",
				authHint: limitDiagnostic(error?.message ?? String(error)) ?? "`agy models` failed",
				models: [],
				checkedAt: this.now(),
			};
		}

		const models = parseAgyModelsOutput(modelsProbe.stdout);
		const diagnostic = logTailFromProbe(modelsProbe);
		const succeeded = modelsProbe.exitCode === 0;
		const authFailure = isAuthFailure(modelsProbe);

		if (succeeded && models.length > 0) {
			return {
				installed: true,
				executablePath,
				version,
				authStatus: "connected",
				authHint: "Signed in with Google through the Antigravity CLI.",
				models,
				checkedAt: this.now(),
			};
		}

		if (authFailure || !succeeded) {
			return {
				installed: true,
				executablePath,
				version,
				authStatus: authFailure ? "unauthenticated" : "error",
				authHint:
					authFailure
						? "Connect your Google account to load the models it serves."
						: diagnostic ?? `\`agy models\` exited with code ${modelsProbe.exitCode}`,
				models: [],
				checkedAt: this.now(),
			};
		}

		// Exit 0 with no parsed catalog means the account is signed in but the
		// account currently advertises no model; keep the connection fact.
		return {
			installed: true,
			executablePath,
			version,
			authStatus: "connected",
			authHint: "Signed in with Google, but the account currently advertises no model.",
			models: [],
			checkedAt: this.now(),
		};
	}
}
