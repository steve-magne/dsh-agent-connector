/**
 * Google model provider + Settings connection tests.
 *
 * Everything runs offline against the deterministic `test/fixtures/fake-agy.mjs`
 * CLI: catalog discovery, one streamed chat turn, authentication failure
 * classification, the interactive login state machine, and the loopback HTTP
 * surface the Settings page drives.
 */

import assert from "node:assert/strict";
import { chmodSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Readable } from "node:stream";
import { fileURLToPath } from "node:url";
import test from "node:test";
import { AntigravityLoginManager } from "../lib/auth/login.js";
import { normalizeConfig } from "../lib/core/config.js";
import { AntigravityConnection } from "../lib/core/connection.js";
import { apply, createAgentConnectorController } from "../lib/index.js";
import {
	ANTIGRAVITY_PROVIDER,
	AntigravityLlmAdapter,
} from "../lib/llm/antigravity-adapter.js";
import { makeStubSubprocess } from "./helpers/stub-subprocess.mjs";

const FAKE_AGY = fileURLToPath(
	new URL("./fixtures/fake-agy.mjs", import.meta.url),
);
chmodSync(FAKE_AGY, 0o755);

async function waitFor(predicate, timeoutMs = 5_000, intervalMs = 25) {
	const deadline = Date.now() + timeoutMs;
	while (Date.now() < deadline) {
		const value = await predicate();
		if (value) return value;
		await new Promise((resolve) => setTimeout(resolve, intervalMs));
	}
	throw new Error("timed out waiting for condition");
}

function makeHarness() {
	const dir = mkdtempSync(join(tmpdir(), "ac-google-"));
	const subprocess = makeStubSubprocess({ agy: FAKE_AGY });
	const config = normalizeConfig({
		storePath: join(dir, "sessions.json"),
		defaultCwd: dir,
	});
	const connection = new AntigravityConnection({
		spawn: (spec) => subprocess.spawn(spec),
		resolveExecutable: (command, env, signal) =>
			subprocess.resolveExecutable(command, env, signal),
		config,
	});
	const adapter = new AntigravityLlmAdapter({
		connection,
		spawn: (spec) => subprocess.spawn(spec),
		resolveExecutable: (command, env, signal) =>
			subprocess.resolveExecutable(command, env, signal),
		config,
		getSessionCwd: () => dir,
	});
	return { dir, subprocess, config, connection, adapter };
}

const userMessage = (text) => ({
	id: `msg-${text}`,
	role: "user",
	content: [{ type: "text", text }],
	source: { kind: "user" },
});

test("Google provider advertises the live agy model catalog and resolves capacity", async () => {
	const harness = makeHarness();
	try {
		const status = await harness.connection.probe({ force: true });
		assert.equal(status.installed, true);
		assert.equal(status.authStatus, "connected");
		assert.equal(status.version, "1.5.21");
		assert.equal(status.models.length, 3);

		const models = await harness.adapter.listModels(ANTIGRAVITY_PROVIDER);
		assert.deepEqual(
			models.map((model) => model.id),
			[
				"gemini-4-neon-high",
				"gemini-4-hydrogen-high",
				"claude-sonnet-5-5-high",
			],
		);
		assert.deepEqual(models[0].inputModalities, ["text"]);

		const gemini = await harness.adapter.resolveModel(
			ANTIGRAVITY_PROVIDER,
			"gemini-4-neon-high",
		);
		assert.equal(gemini.name, "Gemini 4 Neon (High)");
		assert.equal(gemini.context.contextWindow, 1_000_000);

		const claude = await harness.adapter.resolveModel(
			ANTIGRAVITY_PROVIDER,
			"claude-sonnet-5-5-high",
		);
		assert.equal(claude.context.contextWindow, 200_000);

		const prepared = await harness.adapter.prepareCall(
			ANTIGRAVITY_PROVIDER,
			"gemini-4-neon-high",
		);
		assert.equal(prepared.model.id, "gemini-4-neon-high");
		assert.equal(typeof prepared.stream, "function");
	} finally {
		await harness.connection.probe({ force: true }).catch(() => {});
		rmSync(harness.dir, { recursive: true, force: true });
	}
});

test("one chat turn streams text chunks, usage, and a stop finish through stdin", async () => {
	const harness = makeHarness();
	try {
		const chunks = [];
		for await (const chunk of harness.adapter.stream({
			provider: ANTIGRAVITY_PROVIDER,
			model: "gemini-4-neon-high",
			messages: [userMessage("hello from the composer")],
			sessionId: "session-1",
			signal: AbortSignal.timeout(15_000),
		})) {
			chunks.push(chunk);
		}

		const start = chunks.find((chunk) => chunk.type === "block-start");
		assert.equal(start.blockType, "text");
		const text = chunks
			.filter((chunk) => chunk.type === "text-delta")
			.map((chunk) => chunk.text)
			.join("");
		assert.match(text, /hello from the composer/);
		const end = chunks.find((chunk) => chunk.type === "block-end");
		assert.equal(end.block.text, text);
		const usage = chunks.find((chunk) => chunk.type === "usage");
		assert.deepEqual(usage.usage, { inputTokens: 15, outputTokens: 25 });
		const finish = chunks.find((chunk) => chunk.type === "finish");
		assert.deepEqual(finish.reason, { kind: "stop" });
	} finally {
		rmSync(harness.dir, { recursive: true, force: true });
	}
});

test("a CLI authentication failure becomes a terminal AUTH finish", async (t) => {
	const previous = process.env.FAKE_AGY_MODE;
	process.env.FAKE_AGY_MODE = "auth_fail";
	t.after(() => {
		if (previous === undefined) delete process.env.FAKE_AGY_MODE;
		else process.env.FAKE_AGY_MODE = previous;
	});
	const harness = makeHarness();
	try {
		const chunks = [];
		for await (const chunk of harness.adapter.stream({
			provider: ANTIGRAVITY_PROVIDER,
			model: "gemini-4-neon-high",
			messages: [userMessage("hello")],
			signal: AbortSignal.timeout(15_000),
		})) {
			chunks.push(chunk);
		}
		const finish = chunks.find((chunk) => chunk.type === "finish");
		assert.equal(finish.reason.kind, "error");
		assert.equal(finish.reason.failure.code, "AUTH");
		assert.match(finish.reason.failure.message, /authentication required|sign in/i);
	} finally {
		rmSync(harness.dir, { recursive: true, force: true });
	}
});

test("interactive login captures the consent URL and completes on a pasted code", async () => {
	const dir = mkdtempSync(join(tmpdir(), "ac-login-"));
	const subprocess = makeStubSubprocess({ agy: FAKE_AGY });
	const config = normalizeConfig({ storePath: join(dir, "sessions.json") });
	let successes = 0;
	const login = new AntigravityLoginManager({
		spawn: (spec) => subprocess.spawn(spec),
		resolveExecutable: (command, env, signal) =>
			subprocess.resolveExecutable(command, env, signal),
		config,
		onSuccess: () => {
			successes += 1;
		},
	});
	try {
		const started = await login.start();
		const waiting = await waitFor(() => {
			const state = login.get(started.id);
			return state?.status === "waiting" ? state : null;
		});
		assert.match(waiting.url, /^https:\/\/accounts\.google\.com\//);

		const submitted = await login.submit(started.id, "4/fake-authorization-code");
		assert.equal(submitted.status, "submitted");

		const settled = await waitFor(() => {
			const state = login.get(started.id);
			return state?.status === "success" ? state : null;
		});
		assert.equal(settled.status, "success");
		assert.equal(successes, 1);
	} finally {
		login.dispose();
		rmSync(dir, { recursive: true, force: true });
	}
});

test("interactive login reports a rejected code and cancellation", async () => {
	const dir = mkdtempSync(join(tmpdir(), "ac-login-fail-"));
	const subprocess = makeStubSubprocess({ agy: FAKE_AGY });
	const config = normalizeConfig({ storePath: join(dir, "sessions.json") });
	const login = new AntigravityLoginManager({
		spawn: (spec) => subprocess.spawn(spec),
		resolveExecutable: (command, env, signal) =>
			subprocess.resolveExecutable(command, env, signal),
		config,
	});
	try {
		const started = await login.start();
		await waitFor(() => login.get(started.id)?.status === "waiting");
		await login.submit(started.id, "bad");
		const failed = await waitFor(() => {
			const state = login.get(started.id);
			return state?.status === "error" ? state : null;
		});
		assert.match(failed.message, /invalid authorization code/i);

		const second = await login.start();
		await waitFor(() => login.get(second.id)?.status === "waiting");
		const cancelled = await login.cancel(second.id);
		assert.equal(cancelled.status, "cancelled");
	} finally {
		login.dispose();
		rmSync(dir, { recursive: true, force: true });
	}
});

function makeMockRes() {
	let statusCode = 200;
	let headers = {};
	let body = "";
	return {
		writeHead(code, hdrs) {
			statusCode = code;
			headers = hdrs ?? {};
		},
		end(chunk) {
			if (chunk) body += String(chunk);
		},
		snapshot() {
			return {
				statusCode,
				headers,
				json: body ? JSON.parse(body) : null,
			};
		},
	};
}

function makeMockReq({ method = "GET", url = "/", host = "127.0.0.1:3080", body } = {}) {
	const raw = body === undefined ? "" : JSON.stringify(body);
	const stream = Readable.from(raw ? [Buffer.from(raw, "utf8")] : []);
	stream.method = method;
	stream.url = url;
	stream.headers = {
		host,
		...(raw ? { "content-type": "application/json" } : {}),
	};
	return stream;
}

test("the Cordis entry point registers the Google provider and the loopback routes", async () => {
	const dir = mkdtempSync(join(tmpdir(), "ac-apply-"));
	const subprocess = makeStubSubprocess({ agy: FAKE_AGY });
	const registered = [];
	const routes = [];
	let disposeHandler = null;
	const services = {
		tools: { register: () => () => {} },
		subagents: { registerProvider: () => () => {} },
		llm: {
			registerAdapter(providers, adapter) {
				registered.push({ providers, adapter });
				return Object.assign(() => {}, { replace: () => {} });
			},
		},
		webServer: {
			register(route) {
				routes.push(route);
				return () => {};
			},
		},
	};
	const ctx = {
		subprocess: {
			spawn: (spec) => subprocess.spawn(spec),
			resolveExecutable: (command, env, signal) =>
				subprocess.resolveExecutable(command, env, signal),
		},
		inject(deps, callback) {
			const child = {
				...ctx,
				...Object.fromEntries(deps.map((name) => [name, services[name]])),
			};
			const result = callback(child);
			return typeof result === "function" ? result : () => {};
		},
		get(name) {
			return services[name];
		},
		on(event, callback) {
			if (event === "dispose") disposeHandler = callback;
		},
		logger: { warn: () => {} },
	};

	try {
		apply(ctx, { storePath: join(dir, "sessions.json"), defaultCwd: dir });
		await waitFor(() => registered.length === 1);
		assert.deepEqual(registered[0].providers, [ANTIGRAVITY_PROVIDER]);
		assert.equal(registered[0].adapter.providerInfo(ANTIGRAVITY_PROVIDER).name, "Google Antigravity");
		assert.ok(routes.some((route) => route.path === "/agent-connector/api"));
	} finally {
		disposeHandler?.();
		rmSync(dir, { recursive: true, force: true });
	}
});

test("the loopback HTTP surface exposes connection facts and login controls", async () => {
	const dir = mkdtempSync(join(tmpdir(), "ac-http-"));
	const subprocess = makeStubSubprocess({ agy: FAKE_AGY });
	const controller = createAgentConnectorController({
		spawn: (spec) => subprocess.spawn(spec),
		resolveExecutable: (command, env, signal) =>
			subprocess.resolveExecutable(command, env, signal),
		config: { storePath: join(dir, "sessions.json") },
	});
	const call = async (req) => {
		const res = makeMockRes();
		await controller.handleHttp(req, res);
		return res.snapshot();
	};
	try {
		const connection = await call(
			makeMockReq({ url: "/agent-connector/api/connection?refresh=1" }),
		);
		assert.equal(connection.statusCode, 200);
		assert.equal(connection.json.authStatus, "connected");
		assert.ok(connection.json.models.length >= 3);

		const started = await call(
			makeMockReq({ method: "POST", url: "/agent-connector/api/login/start" }),
		);
		assert.equal(started.statusCode, 202);
		assert.ok(started.json.login.id);

		const id = started.json.login.id;
		const waiting = await waitFor(async () => {
			const poll = await call(
				makeMockReq({ url: `/agent-connector/api/login/${id}` }),
			);
			return poll.json?.login?.status === "waiting" ? poll.json.login : null;
		});
		assert.match(waiting.url, /^https:\/\//);

		const submitted = await call(
			makeMockReq({
				method: "POST",
				url: `/agent-connector/api/login/${id}/code`,
				body: { code: "4/fake-code" },
			}),
		);
		assert.equal(submitted.statusCode, 200);
		assert.equal(submitted.json.login.status, "submitted");
	} finally {
		controller.login.dispose();
		await controller.connector.shutdown();
		rmSync(dir, { recursive: true, force: true });
	}
});
