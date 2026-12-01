/**
 * DSH bridge integration tests:
 * - Mock `ctx.tools` schema & execution validation
 * - Mock `ctx.subagents` out-of-process SubagentProvider contract
 * - Loopback HTTP `/agent-connector/api/*` route handler with Host/body guards
 */

import assert from "node:assert/strict";
import { chmodSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Readable } from "node:stream";
import { fileURLToPath } from "node:url";
import test from "node:test";
import { createDefaultAdapters } from "../lib/adapters/index.js";
import { AgentConnector } from "../lib/core/connector.js";
import { registerSubagentProviders } from "../lib/dsh/subagent-provider.js";
import { registerConnectorTools } from "../lib/dsh/tools.js";
import { createAgentConnectorController } from "../lib/index.js";
import { makeStubSubprocess } from "./helpers/stub-subprocess.mjs";

const FAKE_AGY = fileURLToPath(
	new URL("./fixtures/fake-agy.mjs", import.meta.url),
);
chmodSync(FAKE_AGY, 0o755);

const SUPPORTED_JSON_SCHEMA_KEYS = new Set([
	"type",
	"oneOf",
	"properties",
	"required",
	"additionalProperties",
	"items",
	"enum",
	"const",
	"description",
	"title",
	"default",
	"examples",
]);

function assertDshSchemaSubset(node, path = "$") {
	assert.equal(typeof node, "object", `${path} must be object`);
	for (const key of Object.keys(node)) {
		assert.ok(
			SUPPORTED_JSON_SCHEMA_KEYS.has(key),
			`unsupported DSH schema keyword "${key}" at ${path}`,
		);
	}
	if (node.properties) {
		for (const [k, v] of Object.entries(node.properties)) {
			assertDshSchemaSubset(v, `${path}.properties.${k}`);
		}
	}
	if (node.items) assertDshSchemaSubset(node.items, `${path}.items`);
	if (Array.isArray(node.oneOf)) {
		node.oneOf.forEach((v, i) => assertDshSchemaSubset(v, `${path}.oneOf[${i}]`));
	}
}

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

function makeMockReq({ method = "GET", url = "/", host = "127.0.0.1:3080", body, contentType }) {
	const raw = body !== undefined ? (typeof body === "string" ? body : JSON.stringify(body)) : "";
	const stream = Readable.from(raw ? [Buffer.from(raw, "utf8")] : []);
	stream.method = method;
	stream.url = url;
	stream.headers = {
		host,
		...(contentType ? { "content-type": contentType } : {}),
	};
	return stream;
}

test("registerConnectorTools registers DSH-compliant schemas and executes lifecycle", async () => {
	const dir = mkdtempSync(join(tmpdir(), "ac-tools-"));
	const subprocess = makeStubSubprocess({ agy: FAKE_AGY });
	const connector = new AgentConnector({
		spawn: (spec) => subprocess.spawn(spec),
		resolveExecutable: (cmd) => subprocess.resolveExecutable(cmd),
		adapters: createDefaultAdapters(),
		config: { storePath: join(dir, "sessions.json"), defaultCwd: dir },
	});

	const tools = new Map();
	const fakeToolsService = {
		register(def) {
			assert.ok(def.name && def.output && typeof def.output.render === "function");
			assertDshSchemaSubset(def.output.schema, `${def.name}.output`);
			assertDshSchemaSubset(def.parameters, `${def.name}.parameters`);
			tools.set(def.name, def);
			return () => tools.delete(def.name);
		},
	};

	const dispose = registerConnectorTools(fakeToolsService, connector);
	try {
		assert.deepEqual(
			[...tools.keys()].sort(),
			[
				"connector_discover",
				"connector_run",
				"connector_session_send",
				"connector_session_stop",
				"connector_sessions",
			],
		);

		const disc = await tools.get("connector_discover").execute(
			{ refresh: true, include_models: true },
			{ signal: AbortSignal.timeout(5000) },
		);
		assert.equal(disc.harnesses.length, 1);
		assert.equal(disc.harnesses[0].models.length, 3);

		const run = await tools.get("connector_run").execute(
			{ harness: "antigravity", prompt: "hello from tool", cwd: dir },
			{ signal: AbortSignal.timeout(5000) },
		);
		assert.equal(run.status, "completed");
		assert.match(run.finalText, /hello from tool/);

		const resumed = await tools.get("connector_session_send").execute(
			{ session_id: run.sessionId, prompt: "follow up" },
			{ signal: AbortSignal.timeout(5000) },
		);
		assert.match(resumed.finalText, /follow up/);

		const list = await tools.get("connector_sessions").execute({});
		assert.equal(list.sessions.length, 1);
	} finally {
		dispose();
		assert.equal(tools.size, 0);
		await connector.shutdown();
		rmSync(dir, { recursive: true, force: true });
	}
});

test("registerSubagentProviders registers out-of-process DSH provider for Antigravity", async () => {
	const dir = mkdtempSync(join(tmpdir(), "ac-subagent-"));
	const subprocess = makeStubSubprocess({ agy: FAKE_AGY });
	const connector = new AgentConnector({
		spawn: (spec) => subprocess.spawn(spec),
		resolveExecutable: (cmd) => subprocess.resolveExecutable(cmd),
		adapters: createDefaultAdapters(),
		config: { storePath: join(dir, "sessions.json"), defaultCwd: dir },
	});

	const providers = new Map();
	const fakeSubagents = {
		registerProvider(provider) {
			providers.set(provider.name, provider);
			return () => providers.delete(provider.name);
		},
	};

	const dispose = registerSubagentProviders(fakeSubagents, connector);
	try {
		assert.ok(providers.has("connector:antigravity"));
		const agy = providers.get("connector:antigravity");
		assert.equal(agy.inheritsParentContext, false);
		assert.deepEqual(agy.capabilities, {
			outputSchema: false,
			depthLimit: false,
			toolFilter: false,
			persona: false,
		});

		const runHandle = await agy.start({
			prompt: [{ type: "text", text: "via subagent" }],
			parent: { session: { cwd: dir } },
			signal: AbortSignal.timeout(5000),
		});
		assert.equal(runHandle.localAgent, undefined);
		const result = await runHandle.result;
		assert.equal(result.stopReason, "completed");
		assert.match(result.output[0].text, /via subagent/);
		await runHandle.dispose();
	} finally {
		dispose();
		await connector.shutdown();
		rmSync(dir, { recursive: true, force: true });
	}
});

test("HTTP handler enforces localhost Host allowlist, JSON content-type, models endpoint, and event streaming", async () => {
	const dir = mkdtempSync(join(tmpdir(), "ac-http-"));
	const subprocess = makeStubSubprocess({ agy: FAKE_AGY });
	const { connector, handleHttp } = createAgentConnectorController({
		spawn: (spec) => subprocess.spawn(spec),
		resolveExecutable: (cmd) => subprocess.resolveExecutable(cmd),
		config: { storePath: join(dir, "sessions.json"), defaultCwd: dir },
		listWorkspaces: () => [{ id: "w1", path: dir, title: "tmp" }],
	});

	try {
		// Reject DNS-rebinding Host
		const resForbidden = makeMockRes();
		await handleHttp(
			makeMockReq({ method: "GET", url: "/agent-connector/api/meta", host: "evil.example:3080" }),
			resForbidden,
		);
		assert.equal(resForbidden.snapshot().statusCode, 403);

		// Reject POST /runs without application/json
		const res415 = makeMockRes();
		await handleHttp(
			makeMockReq({
				method: "POST",
				url: "/agent-connector/api/runs",
				body: { prompt: "x" },
				contentType: "text/plain",
			}),
			res415,
		);
		assert.equal(res415.snapshot().statusCode, 415);

		// Models listing endpoint
		const resModels = makeMockRes();
		await handleHttp(
			makeMockReq({ method: "GET", url: "/agent-connector/api/harnesses/antigravity/models" }),
			resModels,
		);
		assert.equal(resModels.snapshot().statusCode, 200);
		assert.equal(resModels.snapshot().json.models.length, 3);

		// Start run over HTTP
		const resRun = makeMockRes();
		await handleHttp(
			makeMockReq({
				method: "POST",
				url: "/agent-connector/api/runs",
				contentType: "application/json",
				body: { harness: "antigravity", prompt: "http test", cwd: dir },
			}),
			resRun,
		);
		const created = resRun.snapshot();
		assert.equal(created.statusCode, 201);
		const runId = created.json.run.runId;

		let finalSnap;
		for (let i = 0; i < 30; i += 1) {
			const resEv = makeMockRes();
			await handleHttp(
				makeMockReq({ method: "GET", url: `/agent-connector/api/runs/${runId}/events?offset=0` }),
				resEv,
			);
			finalSnap = resEv.snapshot();
			if (finalSnap.json.run.status !== "running") break;
			await new Promise((r) => setTimeout(r, 25));
		}
		assert.equal(finalSnap.json.run.status, "completed");
		assert.match(finalSnap.json.run.finalText, /:http test$/);
		assert.ok(finalSnap.json.items.some((e) => e.type === "turn.end"));
	} finally {
		await connector.shutdown();
		rmSync(dir, { recursive: true, force: true });
	}
});
