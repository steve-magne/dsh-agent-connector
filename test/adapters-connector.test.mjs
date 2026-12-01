/**
 * Antigravity (`agy`) adapter & Connector tests using deterministic fake `agy` binary.
 * Verifies detection, live model listing, ACP & NDJSON streaming, session persistence/resume,
 * permission policy enforcement, cancellation, timeout SIGKILL escalation, and error redaction.
 */

import assert from "node:assert/strict";
import { chmodSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";
import { parseAgyModelsOutput } from "../lib/adapters/antigravity.js";
import { createDefaultAdapters } from "../lib/adapters/index.js";
import { AgentConnector } from "../lib/core/connector.js";
import { makeStubSubprocess } from "./helpers/stub-subprocess.mjs";

const FAKE_AGY = fileURLToPath(
	new URL("./fixtures/fake-agy.mjs", import.meta.url),
);
chmodSync(FAKE_AGY, 0o755);

function makeTestConnector(options = {}) {
	const dir = mkdtempSync(join(tmpdir(), "ac-test-"));
	const subprocess = makeStubSubprocess({
		agy: options.agyBin === null ? null : FAKE_AGY,
	});
	const connector = new AgentConnector({
		spawn: (spec) => subprocess.spawn(spec),
		resolveExecutable: (cmd) => subprocess.resolveExecutable(cmd),
		adapters: createDefaultAdapters(),
		env: options.env ?? {},
		config: {
			storePath: join(dir, "sessions.json"),
			defaultCwd: dir,
			graceMs: 150,
			...options.config,
		},
	});
	return {
		dir,
		connector,
		cleanup: () => rmSync(dir, { recursive: true, force: true }),
	};
}

test("detects Antigravity CLI, version, and parses agy models", async () => {
	const { connector, cleanup } = makeTestConnector({
		env: { GOOGLE_APPLICATION_CREDENTIALS: "/tmp/adc.json" },
		config: {
			allowEnvPassthrough: { antigravity: ["GOOGLE_APPLICATION_CREDENTIALS"] },
		},
	});
	try {
		const harnesses = await connector.discover({ refresh: true });
		assert.equal(harnesses.length, 1);
		const agy = harnesses[0];
		assert.equal(agy.id, "antigravity");
		assert.equal(agy.installed, true);
		assert.equal(agy.version, "1.5.21");
		assert.equal(agy.authStatus, "authenticated");
		assert.equal(agy.authMethod, "vertex_adc");

		const models = await connector.listModels("antigravity");
		assert.deepEqual(models, [
			{ id: "gemini-4-neon-high", name: "Gemini 4 Neon (High)" },
			{ id: "gemini-4-hydrogen-high", name: "Gemini 4 Hydrogen (High)" },
			{ id: "claude-sonnet-5-5-high", name: "Claude Sonnet 5.5 (High)" },
		]);

		assert.deepEqual(
			parseAgyModelsOutput("\rFetching available models...\nfoo-1\tFoo One\nbar-2  Bar Two\n"),
			[
				{ id: "foo-1", name: "Foo One" },
				{ id: "bar-2", name: "Bar Two" },
			],
		);
	} finally {
		await connector.shutdown();
		cleanup();
	}
});

test("Antigravity ACP runs initialize -> session/new -> set_model/effort/mode -> prompt and resumes across restart", async () => {
	const dir = mkdtempSync(join(tmpdir(), "ac-resume-"));
	const storePath = join(dir, "sessions.json");
	const subprocess = makeStubSubprocess({ agy: FAKE_AGY });

	const makeInstance = () =>
		new AgentConnector({
			spawn: (spec) => subprocess.spawn(spec),
			resolveExecutable: (cmd) => subprocess.resolveExecutable(cmd),
			adapters: createDefaultAdapters(),
			config: { storePath, defaultCwd: dir },
		});

	const c1 = makeInstance();
	const events = [];
	try {
		const first = await c1.runSync(
			{
				harness: "antigravity",
				prompt: "hello agy",
				cwd: dir,
				model: "gemini-4-hydrogen-high",
				effort: "low",
				permissionPolicy: "read-only",
			},
			{ onEvent: (ev) => events.push(ev) },
		);
		assert.equal(first.status, "completed");
		assert.equal(first.nativeSessionId, "agy-sess-new-42");
		assert.equal(
			first.finalText,
			"agy[gemini-4-hydrogen-high/plan/low]:hello agy",
		);
		assert.equal(first.usage?.totalTokens, 125);
		assert.ok(events.some((e) => e.type === "reasoning.delta" && e.text === "planning..."));
		assert.ok(events.some((e) => e.type === "tool.start" && e.name === "Inspect repo"));

		// Cold restart connector against persisted storePath
		const c2 = makeInstance();
		const sessions = await c2.listSessions();
		assert.equal(sessions.length, 1);
		assert.equal(sessions[0].nativeSessionId, "agy-sess-new-42");

		const { done } = await c2.resumeSession(first.sessionId, "follow up");
		const second = await done;
		assert.equal(second.status, "completed");
		assert.doesNotMatch(second.finalText, /HISTORICAL_REPLAY/);
		assert.match(second.finalText, /:follow up$/);
		await c2.shutdown();
	} finally {
		await c1.shutdown();
		rmSync(dir, { recursive: true, force: true });
	}
});

test("Antigravity ACP enforces permission policies on session/request_permission", async () => {
	const prevMode = process.env.FAKE_AGY_MODE;
	const { dir, connector, cleanup } = makeTestConnector();
	try {
		process.env.FAKE_AGY_MODE = "permission_test";
		const roRun = await connector.runSync({
			harness: "antigravity",
			prompt: "try edit",
			cwd: dir,
			permissionPolicy: "read-only",
		});
		assert.equal(roRun.finalText, "perm=reject_once");

		const rwRun = await connector.runSync({
			harness: "antigravity",
			prompt: "try edit",
			cwd: dir,
			permissionPolicy: "workspace-write",
		});
		assert.equal(rwRun.finalText, "perm=allow_once");
	} finally {
		if (prevMode === undefined) delete process.env.FAKE_AGY_MODE;
		else process.env.FAKE_AGY_MODE = prevMode;
		await connector.shutdown();
		cleanup();
	}
});

test("Antigravity NDJSON stream-json handles split UTF-8 chunks, effort, and jsonSchema", async () => {
	const { dir, connector, cleanup } = makeTestConnector({
		config: {
			adapters: { antigravity: { transport: "ndjson" } },
		},
	});
	try {
		const run = await connector.runSync({
			harness: "antigravity",
			prompt: "inspect",
			cwd: dir,
			effort: "high",
			jsonSchema: { type: "object", properties: { ok: { type: "boolean" } } },
		});
		assert.equal(run.status, "completed");
		assert.equal(run.nativeSessionId, "agy-ndjson-100");
		assert.equal(run.finalText, "ndjson[accept-edits/high]:inspect — café 🚀");
		assert.equal(run.usage?.totalTokens, 40);
	} finally {
		await connector.shutdown();
		cleanup();
	}
});

test("stopRun cancels active runs cleanly and timeout escalates SIGKILL", async () => {
	const prevMode = process.env.FAKE_AGY_MODE;
	const prevIgnore = process.env.FAKE_IGNORE_SIGTERM;
	process.env.FAKE_AGY_MODE = "slow";
	process.env.FAKE_IGNORE_SIGTERM = "1";

	const { dir, connector, cleanup } = makeTestConnector({
		config: {
			graceMs: 100,
			adapters: { antigravity: { transport: "ndjson" } },
		},
	});
	try {
		const { run, done } = await connector.startRun({
			harness: "antigravity",
			prompt: "hang",
			cwd: dir,
		});
		await new Promise((r) => setTimeout(r, 40));
		connector.stopRun(run.runId);
		const settled = await done;
		assert.equal(settled.status, "aborted");

		await assert.rejects(
			() =>
				connector.runSync({
					harness: "antigravity",
					prompt: "timeout",
					cwd: dir,
					timeoutMs: 80,
				}),
			(err) => err.code === "TURN_TIMEOUT",
		);
	} finally {
		if (prevMode === undefined) delete process.env.FAKE_AGY_MODE;
		else process.env.FAKE_AGY_MODE = prevMode;
		if (prevIgnore === undefined) delete process.env.FAKE_IGNORE_SIGTERM;
		else process.env.FAKE_IGNORE_SIGTERM = prevIgnore;
		await connector.shutdown();
		cleanup();
	}
});

test("auth failures classify as AUTH_REQUIRED and redact leaked secrets", async () => {
	const prevMode = process.env.FAKE_AGY_MODE;
	const { dir, connector, cleanup } = makeTestConnector({
		config: { adapters: { antigravity: { transport: "ndjson" } } },
	});
	try {
		process.env.FAKE_AGY_MODE = "auth_fail";
		await assert.rejects(
			() => connector.runSync({ harness: "antigravity", prompt: "hi", cwd: dir }),
			(err) => err.code === "AUTH_REQUIRED",
		);

		process.env.FAKE_AGY_MODE = "leak_secret";
		const res = await connector.runSync({
			harness: "antigravity",
			prompt: "hi",
			cwd: dir,
		});
		assert.equal(res.status, "error");
		assert.doesNotMatch(res.diagnostic, /sk-testsecret/);
		assert.doesNotMatch(res.diagnostic, /AIzaSyFakeGoogleKey/);
		assert.doesNotMatch(res.diagnostic, /dev@example\.com/);
	} finally {
		if (prevMode === undefined) delete process.env.FAKE_AGY_MODE;
		else process.env.FAKE_AGY_MODE = prevMode;
		await connector.shutdown();
		cleanup();
	}
});

test("enforces maxConcurrentRuns limit", async () => {
	const prevMode = process.env.FAKE_AGY_MODE;
	process.env.FAKE_AGY_MODE = "slow";
	const { dir, connector, cleanup } = makeTestConnector({
		config: { maxConcurrentRuns: 1, graceMs: 100 },
	});
	try {
		const { run, done } = await connector.startRun({
			harness: "antigravity",
			prompt: "first",
			cwd: dir,
		});
		await assert.rejects(
			() => connector.startRun({ harness: "antigravity", prompt: "second", cwd: dir }),
			(err) => err.code === "CONCURRENCY_LIMIT",
		);
		connector.stopRun(run.runId);
		await done;
	} finally {
		if (prevMode === undefined) delete process.env.FAKE_AGY_MODE;
		else process.env.FAKE_AGY_MODE = prevMode;
		await connector.shutdown();
		cleanup();
	}
});
