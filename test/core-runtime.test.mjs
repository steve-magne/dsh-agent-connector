/**
 * Core & runtime unit tests: error redaction, workspace confinement,
 * extraArgs blocking, NDJSON streaming parser, EventRing, and config ceilings.
 */

import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, rmSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { normalizeConfig, resolveEffectivePermissionPolicy } from "../lib/core/config.js";
import { assertCapability, normalizeVersion } from "../lib/core/contracts.js";
import {
	ConnectorError,
	MAX_DIAGNOSTIC_BYTES,
	limitDiagnostic,
	redactDiagnostic,
	validateExtraArgs,
	validateWorkspaceCwd,
} from "../lib/core/errors.js";
import { createNdjsonParser } from "../lib/runtime/ndjson.js";
import { EventRing } from "../lib/runtime/ring.js";

test("redactDiagnostic and limitDiagnostic scrub secrets and bound UTF-8 size", () => {
	const dirty =
		"Bearer token=abc12345 sk-secretkey99999 AIzaSyFakeApiKey1234567890 user@example.com";
	const clean = redactDiagnostic(dirty);
	assert.doesNotMatch(clean, /sk-secretkey99999/);
	assert.doesNotMatch(clean, /AIzaSyFakeApiKey1234567890/);
	assert.doesNotMatch(clean, /user@example\.com/);
	assert.doesNotMatch(clean, /abc12345/);

	const huge = "é".repeat(3000);
	const bounded = limitDiagnostic(huge);
	assert.ok(Buffer.byteLength(bounded, "utf8") <= MAX_DIAGNOSTIC_BYTES);
	assert.match(bounded, /\[diagnostic truncated\]$/);
});

test("validateWorkspaceCwd rejects relative paths and symlink escapes", () => {
	const root = mkdtempSync(join(tmpdir(), "ac-cwd-"));
	const allowed = join(root, "allowed");
	const outside = join(root, "outside");
	mkdirSync(allowed);
	mkdirSync(outside);
	const escapeLink = join(allowed, "escape");
	symlinkSync(outside, escapeLink);

	try {
		assert.throws(
			() => validateWorkspaceCwd("relative/dir", [allowed]),
			(err) => err instanceof ConnectorError && err.code === "INVALID_WORKSPACE",
		);
		assert.throws(
			() => validateWorkspaceCwd(escapeLink, [allowed]),
			(err) => err instanceof ConnectorError && err.code === "INVALID_WORKSPACE",
		);
		const valid = validateWorkspaceCwd(allowed, [allowed]);
		assert.ok(valid.endsWith("allowed"));
	} finally {
		rmSync(root, { recursive: true, force: true });
	}
});

test("validateExtraArgs blocks security-controlled flags", () => {
	assert.deepEqual(validateExtraArgs(["--verbose", "--add-dir=/tmp"]), [
		"--verbose",
		"--add-dir=/tmp",
	]);
	for (const bad of [
		"--settings=/tmp/s.json",
		"--mcp-config=evil.json",
		"--dangerously-skip-permissions",
		"--plugin-dir=./x",
	]) {
		assert.throws(
			() => validateExtraArgs([bad]),
			(err) => err instanceof ConnectorError && err.code === "INVALID_ARGUMENT",
		);
	}
});

test("normalizeConfig and resolveEffectivePermissionPolicy enforce bypass ceiling", () => {
	assert.throws(
		() => normalizeConfig({ defaultPermissionPolicy: "bypass" }),
		(err) => err.code === "INVALID_ARGUMENT",
	);
	const strict = normalizeConfig({});
	assert.throws(
		() => resolveEffectivePermissionPolicy("bypass", strict),
		(err) => err.code === "PERMISSION_DENIED",
	);
	const permissive = normalizeConfig({ allowBypassPolicy: true });
	assert.equal(resolveEffectivePermissionPolicy("bypass", permissive), "bypass");

	const defaults = normalizeConfig({});
	assert.equal(defaults.antigravityMode, "auto");
	assert.equal(defaults.antigravitySandbox, true);
	assert.equal(defaults.forwardSystem, undefined);
	assert.equal(defaults.modelContextWindow, 1_000_000);
	assert.equal(defaults.modelTimeoutMs, 600_000);
	assert.throws(
		() => normalizeConfig({ antigravityMode: "holodeck" }),
		(err) => err.code === "INVALID_ARGUMENT",
	);
});

test("contracts helpers normalize versions and assert capabilities", () => {
	assert.equal(normalizeVersion("2.1.251 (Claude Code)\nextra"), "2.1.251");
	assert.equal(normalizeVersion("v0.18.4"), "v0.18.4");
	assert.throws(
		() => assertCapability({ meta: { id: "gemini", capabilities: ["streaming"] } }, "session_fork"),
		(err) => err.code === "CAPABILITY_UNSUPPORTED",
	);
});

test("createNdjsonParser handles split multibyte UTF-8 and malformed lines", () => {
	const events = [];
	const malformed = [];
	const parser = createNdjsonParser({
		onJson: (obj) => events.push(obj),
		onMalformed: (line) => malformed.push(line),
		maxLineBytes: 512,
	});

	const line1 = `${JSON.stringify({ msg: "café 🚀" })}\nnot-json\n`;
	const buf = Buffer.from(line1, "utf8");
	// Split right inside multi-byte UTF-8 rocket emoji
	const rocketPos = buf.indexOf(Buffer.from("🚀", "utf8")) + 2;
	parser.push(buf.subarray(0, rocketPos));
	parser.push(buf.subarray(rocketPos));
	parser.push(JSON.stringify({ tail: true }));
	parser.flush();

	assert.deepEqual(events, [{ msg: "café 🚀" }, { tail: true }]);
	assert.deepEqual(malformed, ["not-json"]);
});

test("EventRing tracks monotonic offsets and lossy overflow", () => {
	const ring = new EventRing(3);
	ring.append("a");
	ring.append("b");
	ring.append("c");
	ring.append("d");

	const lossy = ring.readFrom(0);
	assert.equal(lossy.lossy, true);
	assert.deepEqual(lossy.items, ["b", "c", "d"]);
	assert.equal(lossy.nextOffset, 4);

	const exact = ring.readFrom(2);
	assert.equal(exact.lossy, false);
	assert.deepEqual(exact.items, ["c", "d"]);
});
