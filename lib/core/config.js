/**
 * Configuration normalization and security ceiling helpers for
 * `@dsh-plugins/agent-connector`.
 */

import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { DEFAULT_HARNESS_PRIORITY } from "./contracts.js";
import {
	ConnectorError,
	normalizePermissionPolicy,
	validateExtraArgs,
} from "./errors.js";

export const DEFAULT_MAX_CONCURRENT_RUNS = 4;
export const DEFAULT_TIMEOUT_MS = 600_000;
export const DEFAULT_GRACE_MS = 3_000;
export const DEFAULT_MAX_SESSIONS = 100;
export const DEFAULT_RING_EVENTS = 2_000;
export const DEFAULT_MODEL_CONTEXT_WINDOW = 1_000_000;
export const ANTIGRAVITY_MODES = Object.freeze(["auto", "accept-edits", "plan"]);

function normalizeAntigravityMode(value) {
	if (value === undefined || value === null || value === "") return "auto";
	if (ANTIGRAVITY_MODES.includes(value)) return value;
	throw new ConnectorError(
		"INVALID_ARGUMENT",
		`antigravityMode must be one of: ${ANTIGRAVITY_MODES.join(", ")}`,
		{ status: 400 },
	);
}

/** Default durable session-mapping store path under `$DSH_HOME` or `~/.dsh`. */
export function defaultStorePath(env = process.env) {
	const raw =
		typeof env.DSH_HOME === "string" && env.DSH_HOME.trim()
			? env.DSH_HOME.trim()
			: null;
	return raw
		? join(resolve(raw), "agent-connector.json")
		: join(homedir(), ".dsh", "agent-connector.json");
}

function positiveInt(value, fallback, name) {
	if (value === undefined || value === null) return fallback;
	if (!Number.isInteger(value) || value <= 0) {
		throw new ConnectorError(
			"INVALID_ARGUMENT",
			`${name} must be a positive integer`,
			{ status: 400 },
		);
	}
	return value;
}

function normalizeStringList(value, name) {
	if (value === undefined || value === null) return null;
	if (!Array.isArray(value)) {
		throw new ConnectorError(
			"INVALID_ARGUMENT",
			`${name} must be an array of strings`,
			{ status: 400 },
		);
	}
	const out = [];
	for (const item of value) {
		if (typeof item !== "string" || !item.trim()) {
			throw new ConnectorError(
				"INVALID_ARGUMENT",
				`${name} entries must be non-empty strings`,
				{ status: 400 },
			);
		}
		out.push(item.trim());
	}
	return out;
}

function normalizeStringRecord(value, name) {
	if (value === undefined || value === null) return {};
	if (typeof value !== "object" || Array.isArray(value)) {
		throw new ConnectorError(
			"INVALID_ARGUMENT",
			`${name} must be a plain object`,
			{ status: 400 },
		);
	}
	const out = {};
	for (const [k, v] of Object.entries(value)) {
		if (typeof v === "string" && v.trim()) {
			out[k] = v.trim();
		}
	}
	return out;
}

function normalizeExtraArgsMap(value) {
	if (value === undefined || value === null) return {};
	if (typeof value !== "object" || Array.isArray(value)) {
		throw new ConnectorError(
			"INVALID_ARGUMENT",
			"extraArgs must be a per-harness map of string arrays",
			{ status: 400 },
		);
	}
	const out = {};
	for (const [harnessId, args] of Object.entries(value)) {
		out[harnessId] = validateExtraArgs(args);
	}
	return out;
}

function normalizeEnvAllowlistMap(value) {
	if (value === undefined || value === null) return {};
	if (typeof value !== "object" || Array.isArray(value)) {
		throw new ConnectorError(
			"INVALID_ARGUMENT",
			"allowEnvPassthrough must be a per-harness map of env-var arrays",
			{ status: 400 },
		);
	}
	const out = {};
	for (const [harnessId, list] of Object.entries(value)) {
		const normalized = normalizeStringList(
			list,
			`allowEnvPassthrough.${harnessId}`,
		);
		if (normalized) out[harnessId] = normalized;
	}
	return out;
}

/**
 * Normalize raw plugin/factory configuration into a validated, frozen object.
 * @param {object} [raw]
 */
export function normalizeConfig(raw = {}) {
	const input = raw && typeof raw === "object" ? raw : {};
	const allowBypassPolicy = input.allowBypassPolicy === true;
	const defaultPermissionPolicy = normalizePermissionPolicy(
		input.defaultPermissionPolicy,
		"workspace-write",
	);
	if (defaultPermissionPolicy === "bypass" && !allowBypassPolicy) {
		throw new ConnectorError(
			"INVALID_ARGUMENT",
			'defaultPermissionPolicy cannot be "bypass" unless allowBypassPolicy is true',
			{ status: 400 },
		);
	}

	const allowedWorkspaceRoots =
		normalizeStringList(input.allowedWorkspaceRoots, "allowedWorkspaceRoots") ??
		[];

	const enabledHarnesses = normalizeStringList(
		input.enabledHarnesses,
		"enabledHarnesses",
	);
	const priority =
		normalizeStringList(input.priority, "priority") ?? [
			...DEFAULT_HARNESS_PRIORITY,
		];

	return Object.freeze({
		defaultHarness:
			typeof input.defaultHarness === "string" && input.defaultHarness.trim()
				? input.defaultHarness.trim()
				: undefined,
		enabledHarnesses,
		priority,
		binaries: normalizeStringRecord(input.binaries, "binaries"),
		allowedWorkspaceRoots,
		defaultPermissionPolicy,
		allowBypassPolicy,
		maxConcurrentRuns: positiveInt(
			input.maxConcurrentRuns,
			DEFAULT_MAX_CONCURRENT_RUNS,
			"maxConcurrentRuns",
		),
		defaultTimeoutMs: positiveInt(
			input.defaultTimeoutMs,
			DEFAULT_TIMEOUT_MS,
			"defaultTimeoutMs",
		),
		graceMs: positiveInt(input.graceMs, DEFAULT_GRACE_MS, "graceMs"),
		maxSessions: positiveInt(
			input.maxSessions,
			DEFAULT_MAX_SESSIONS,
			"maxSessions",
		),
		storePath:
			typeof input.storePath === "string" && input.storePath.trim()
				? resolve(input.storePath.trim())
				: defaultStorePath(),
		registerTools: input.registerTools !== false,
		registerSubagentProviders: input.registerSubagentProviders !== false,
		allowEnvPassthrough: normalizeEnvAllowlistMap(input.allowEnvPassthrough),
		extraArgs: normalizeExtraArgsMap(input.extraArgs),
		antigravityMode: normalizeAntigravityMode(input.antigravityMode),
		antigravitySandbox: input.antigravitySandbox !== false,
		forwardSystem:
			typeof input.forwardSystem === "boolean" ? input.forwardSystem : undefined,
		modelTimeoutMs: positiveInt(
			input.modelTimeoutMs,
			DEFAULT_TIMEOUT_MS,
			"modelTimeoutMs",
		),
		loginTimeoutMs: positiveInt(
			input.loginTimeoutMs,
			600_000,
			"loginTimeoutMs",
		),
		modelContextWindow: positiveInt(
			input.modelContextWindow,
			DEFAULT_MODEL_CONTEXT_WINDOW,
			"modelContextWindow",
		),
		adapters:
			input.adapters && typeof input.adapters === "object"
				? input.adapters
				: {},
		defaultCwd:
			typeof input.defaultCwd === "string" && input.defaultCwd.trim()
				? resolve(input.defaultCwd.trim())
				: typeof input.cwd === "string" && input.cwd.trim()
					? resolve(input.cwd.trim())
					: undefined,
	});
}

/**
 * Enforce the configured permission ceiling (`bypass` requires `allowBypassPolicy`).
 */
export function resolveEffectivePermissionPolicy(requested, config) {
	const policy = normalizePermissionPolicy(
		requested,
		config.defaultPermissionPolicy,
	);
	if (policy === "bypass" && !config.allowBypassPolicy) {
		throw new ConnectorError(
			"PERMISSION_DENIED",
			'permission_policy "bypass" is disabled; enable allowBypassPolicy in plugin config to permit it',
			{ status: 403 },
		);
	}
	return policy;
}
