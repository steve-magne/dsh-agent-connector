/**
 * Shared error taxonomy, redaction, and boundary validation helpers for
 * `@dsh-plugins/agent-connector`.
 */

import { accessSync, constants, realpathSync, statSync } from "node:fs";
import { isAbsolute, relative, resolve } from "node:path";

export const MAX_DIAGNOSTIC_BYTES = 4096;
const TRUNCATION_SUFFIX = "\n[diagnostic truncated]";
const utf8Encoder = new TextEncoder();
const utf8Decoder = new TextDecoder();

/**
 * Redact common credential/token/email patterns from user-facing diagnostics.
 * Never leak bearer tokens, API keys, or PII into tool results or logs.
 */
export function redactDiagnostic(text) {
	if (typeof text !== "string" || text.length === 0) return "";
	return text
		.replace(/\b(sk-[A-Za-z0-9_-]{8,}|AIza[0-9A-Za-z_-]{16,}|gh[pousr]_[A-Za-z0-9]{16,}|ya29\.[0-9A-Za-z._-]{16,})\b/g, "[REDACTED_KEY]")
		.replace(/(Authorization\s*:\s*Bearer\s+)[^\s"']+/gi, "$1[REDACTED]")
		.replace(/((?:api[-_]?key|token|secret|password)\s*[=:]\s*)[^\s"',;]+/gi, "$1[REDACTED]")
		.replace(/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g, "[REDACTED_EMAIL]");
}

/**
 * Limit diagnostic text to <= 4096 UTF-8 bytes without splitting multibyte chars.
 */
export function limitDiagnostic(text) {
	const clean = redactDiagnostic(String(text ?? "").trim());
	if (!clean) return undefined;
	const bytes = utf8Encoder.encode(clean);
	if (bytes.byteLength <= MAX_DIAGNOSTIC_BYTES) return clean;
	const suffixBytes = utf8Encoder.encode(TRUNCATION_SUFFIX).byteLength;
	let end = Math.max(0, MAX_DIAGNOSTIC_BYTES - suffixBytes);
	while (end > 0 && (bytes[end] & 0b1100_0000) === 0b1000_0000) {
		end -= 1;
	}
	return utf8Decoder.decode(bytes.subarray(0, end)) + TRUNCATION_SUFFIX;
}

/** Typed connector error matching DSH's `code`-based error convention. */
export class ConnectorError extends Error {
	/**
	 * @param {string} code
	 * @param {string} message
	 * @param {{ cause?: unknown, status?: number, harnessId?: string }} [options]
	 */
	constructor(code, message, options = {}) {
		super(redactDiagnostic(message), options.cause !== undefined ? { cause: options.cause } : undefined);
		this.name = "ConnectorError";
		this.code = code;
		if (options.status !== undefined) this.status = options.status;
		if (options.harnessId !== undefined) this.harnessId = options.harnessId;
	}
}

export const PERMISSION_POLICIES = Object.freeze([
	"read-only",
	"workspace-write",
	"prompt",
	"bypass",
]);

export function normalizePermissionPolicy(value, fallback = "workspace-write") {
	if (value === undefined || value === null || value === "") return fallback;
	if (PERMISSION_POLICIES.includes(value)) return value;
	throw new ConnectorError(
		"INVALID_ARGUMENT",
		`invalid permission_policy "${String(value)}"; expected one of: ${PERMISSION_POLICIES.join(", ")}`,
		{ status: 400 },
	);
}

/**
 * Verify a candidate working directory is absolute, enterable, and inside any
 * configured `allowedWorkspaceRoots` (after realpath resolution).
 */
export function validateWorkspaceCwd(cwd, allowedRoots = []) {
	if (typeof cwd !== "string" || cwd.trim().length === 0) {
		throw new ConnectorError("INVALID_WORKSPACE", "working directory must be a non-empty absolute path", { status: 400 });
	}
	const trimmed = cwd.trim();
	if (!isAbsolute(trimmed)) {
		throw new ConnectorError("INVALID_WORKSPACE", `working directory must be absolute: ${trimmed}`, { status: 400 });
	}
	let resolved;
	try {
		const st = statSync(trimmed);
		if (!st.isDirectory()) {
			throw new ConnectorError("INVALID_WORKSPACE", `working directory is not a directory: ${trimmed}`, { status: 400 });
		}
		accessSync(trimmed, constants.X_OK);
		resolved = realpathSync(trimmed);
	} catch (err) {
		if (err instanceof ConnectorError) throw err;
		throw new ConnectorError("INVALID_WORKSPACE", `working directory is not accessible: ${trimmed}`, { cause: err, status: 400 });
	}

	if (Array.isArray(allowedRoots) && allowedRoots.length > 0) {
		const withinAny = allowedRoots.some((root) => {
			if (typeof root !== "string" || !root.trim()) return false;
			try {
				const realRoot = realpathSync(resolve(root.trim()));
				const rel = relative(realRoot, resolved);
				return rel === "" || (!rel.startsWith("..") && !isAbsolute(rel));
			} catch {
				return false;
			}
		});
		if (!withinAny) {
			throw new ConnectorError(
				"INVALID_WORKSPACE",
				`working directory "${resolved}" is outside allowedWorkspaceRoots`,
				{ status: 403 },
			);
		}
	}
	return resolved;
}

const DISALLOWED_EXTRA_ARG_PREFIXES = [
	"--settings",
	"--plugin-dir",
	"--plugin-url",
	"--mcp-config",
	"--dangerously-skip-permissions",
];

/**
 * Reject obviously dangerous extra CLI flags configured outside permission policy.
 */
export function validateExtraArgs(extraArgs) {
	if (extraArgs === undefined) return [];
	if (!Array.isArray(extraArgs)) {
		throw new ConnectorError("INVALID_ARGUMENT", "extraArgs must be an array of strings", { status: 400 });
	}
	const clean = [];
	for (const item of extraArgs) {
		if (typeof item !== "string" || item.includes("\0")) {
			throw new ConnectorError("INVALID_ARGUMENT", "extraArgs entries must be valid strings", { status: 400 });
		}
		const flag = item.split("=")[0];
		if (DISALLOWED_EXTRA_ARG_PREFIXES.includes(flag)) {
			throw new ConnectorError(
				"INVALID_ARGUMENT",
				`extraArgs cannot override security-controlled flag "${flag}"`,
				{ status: 400 },
			);
		}
		clean.push(item);
	}
	return clean;
}
