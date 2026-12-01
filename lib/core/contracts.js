/**
 * Canonical capability, priority, and adapter contract helpers.
 * No runtime dependencies.
 */

export const ALL_CAPABILITIES = Object.freeze([
	"streaming",
	"sessions",
	"session_resume",
	"session_fork",
	"cancellation",
	"model_selection",
	"model_listing",
	"reasoning_effort",
	"structured_output",
	"approval_controls",
	"working_directory",
	"usage_reporting",
	"multi_turn_stream",
]);

/**
 * Default harness priority order: Google Antigravity (`agy`) first,
 * followed by future adapters (Claude Code, Codex, OpenCode).
 */
export const DEFAULT_HARNESS_PRIORITY = Object.freeze([
	"antigravity",
	"claude",
	"codex",
	"opencode",
]);

/**
 * Parse a version string like `1.5.20` or `2.1.251 (Claude Code)` into a
 * normalized short version token.
 */
export function normalizeVersion(raw) {
	if (typeof raw !== "string") return undefined;
	const firstLine = raw.trim().split(/\r?\n/, 1)[0]?.trim();
	if (!firstLine) return undefined;
	const match = firstLine.match(/v?\d+\.\d+\.\d+(?:[-+][\w.-]+)?/);
	return match ? match[0] : firstLine.slice(0, 64);
}

/**
 * Check if an adapter supports a required capability, throwing a typed
 * `CAPABILITY_UNSUPPORTED` error otherwise.
 */
export function assertCapability(adapter, capability) {
	if (!adapter.meta.capabilities.includes(capability)) {
		throw Object.assign(
			new Error(`harness "${adapter.meta.id}" does not support capability "${capability}"`),
			{ code: "CAPABILITY_UNSUPPORTED", status: 400, harnessId: adapter.meta.id },
		);
	}
}
