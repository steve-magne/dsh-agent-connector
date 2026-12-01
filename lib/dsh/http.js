/**
 * Loopback-only HTTP API surface mounted on DSH's `ctx.webServer` under
 * `/agent-connector/api`.
 *
 * Security posture mirrors sibling DSH web plugins:
 * - Host allowlist (`localhost` / `127.0.0.1` / `::1`) against DNS rebinding
 * - 64 KiB request-body cap
 * - Explicit `application/json` Content-Type requirement on mutating JSON POSTs
 */

import { ConnectorError, limitDiagnostic } from "../core/errors.js";

export const API_PREFIX = "/agent-connector/api";
const MAX_BODY_BYTES = 64 * 1024;

function isLocalHost(req) {
	const raw = req.headers?.host ?? "";
	let hostname = "";
	try {
		hostname = new URL(`http://${raw}`).hostname;
	} catch {
		return false;
	}
	return (
		hostname === "localhost" ||
		hostname === "127.0.0.1" ||
		hostname === "[::1]" ||
		hostname === "::1"
	);
}

function sendJson(res, statusCode, payload) {
	res.writeHead(statusCode, {
		"content-type": "application/json; charset=utf-8",
		"cache-control": "no-store",
	});
	res.end(JSON.stringify(payload));
}

async function readJsonBody(req) {
	const contentType = String(req.headers?.["content-type"] ?? "").toLowerCase();
	if (!contentType.includes("application/json")) {
		throw new ConnectorError(
			"UNSUPPORTED_MEDIA_TYPE",
			"content-type must be application/json",
			{ status: 415 },
		);
	}
	let size = 0;
	const chunks = [];
	for await (const chunk of req) {
		size += chunk.length;
		if (size > MAX_BODY_BYTES) {
			throw new ConnectorError(
				"PAYLOAD_TOO_LARGE",
				"request body exceeds 64 KiB limit",
				{ status: 413 },
			);
		}
		chunks.push(chunk);
	}
	if (chunks.length === 0) return {};
	try {
		return JSON.parse(Buffer.concat(chunks).toString("utf8"));
	} catch {
		throw new ConnectorError("INVALID_ARGUMENT", "request body is not valid JSON", {
			status: 400,
		});
	}
}

/**
 * Create the HTTP request handler for `/agent-connector/api/*`.
 * @param {import("../core/connector.js").AgentConnector} connector
 * @param {{
 *   listWorkspaces?: () => Array<object>,
 *   connection?: import("../core/connection.js").AntigravityConnection,
 *   login?: import("../auth/login.js").AntigravityLoginManager,
 * }} [extras]
 */
export function createHttpHandler(connector, extras = {}) {
	const listWorkspaces =
		typeof extras.listWorkspaces === "function"
			? extras.listWorkspaces
			: () => [];
	const connection = extras.connection;
	const login = extras.login;

	return async function handle(req, res) {
		if (!isLocalHost(req)) {
			sendJson(res, 403, { error: "agent-connector: local connections only" });
			return;
		}

		let url;
		try {
			url = new URL(req.url ?? "/", "http://invalid.local");
		} catch {
			sendJson(res, 400, { error: "malformed request URL" });
			return;
		}

		const pathname = url.pathname.replace(/\/+$/, "") || "/";
		const method = (req.method ?? "GET").toUpperCase();

		try {
			if (method === "GET" && pathname === `${API_PREFIX}/meta`) {
				let workspaces = [];
				try {
					workspaces = listWorkspaces()
						.filter((w) => typeof w?.path === "string" && w.path)
						.map((w) => ({
							id: typeof w.id === "string" ? w.id : w.path,
							path: w.path,
							title: typeof w.title === "string" ? w.title : "",
						}));
				} catch {
					workspaces = [];
				}
				sendJson(res, 200, {
					defaultCwd: connector.config.defaultCwd ?? null,
					defaultPermissionPolicy: connector.config.defaultPermissionPolicy,
					allowBypassPolicy: connector.config.allowBypassPolicy,
					workspaces,
				});
				return;
			}

			// ── Google account connection (Settings section) ─────────────────
			if (method === "GET" && pathname === `${API_PREFIX}/connection`) {
				if (!connection) {
					sendJson(res, 503, { error: "connection service is unavailable" });
					return;
				}
				const force = url.searchParams.get("refresh") === "1";
				const status = await connection.probe({ force });
				sendJson(res, 200, {
					...status,
					login: login?.current() ?? null,
				});
				return;
			}

			if (method === "POST" && pathname === `${API_PREFIX}/login/start`) {
				if (!login) {
					sendJson(res, 503, { error: "login service is unavailable" });
					return;
				}
				const state = await login.start();
				sendJson(res, 202, { login: state });
				return;
			}

			const loginMatch = pathname.match(
				new RegExp(`^${API_PREFIX}/login/([\\w-]+)$`),
			);
			if (loginMatch && method === "GET") {
				if (!login) {
					sendJson(res, 503, { error: "login service is unavailable" });
					return;
				}
				const state = login.get(loginMatch[1]);
				if (!state) {
					sendJson(res, 404, { error: "unknown login flow" });
					return;
				}
				sendJson(res, 200, { login: state });
				return;
			}

			const loginCodeMatch = pathname.match(
				new RegExp(`^${API_PREFIX}/login/([\\w-]+)/code$`),
			);
			if (loginCodeMatch && method === "POST") {
				if (!login) {
					sendJson(res, 503, { error: "login service is unavailable" });
					return;
				}
				const body = await readJsonBody(req);
				const state = await login.submit(loginCodeMatch[1], body?.code);
				sendJson(res, 200, { login: state });
				return;
			}

			const loginCancelMatch = pathname.match(
				new RegExp(`^${API_PREFIX}/login/([\\w-]+)/cancel$`),
			);
			if (loginCancelMatch && method === "POST") {
				if (!login) {
					sendJson(res, 503, { error: "login service is unavailable" });
					return;
				}
				const state = await login.cancel(loginCancelMatch[1]);
				sendJson(res, 200, { login: state });
				return;
			}

			if (method === "GET" && pathname === `${API_PREFIX}/harnesses`) {
				const refresh = url.searchParams.get("refresh") === "1";
				const harnesses = await connector.discover({ refresh });
				sendJson(res, 200, { harnesses });
				return;
			}

			if (method === "POST" && pathname === `${API_PREFIX}/harnesses/refresh`) {
				const harnesses = await connector.discover({ refresh: true });
				sendJson(res, 200, { harnesses });
				return;
			}

			const modelsMatch = pathname.match(
				new RegExp(`^${API_PREFIX}/harnesses/([\\w-]+)/models$`),
			);
			if (modelsMatch && method === "GET") {
				const models = await connector.listModels(modelsMatch[1]);
				sendJson(res, 200, { harnessId: modelsMatch[1], models });
				return;
			}

			if (method === "GET" && pathname === `${API_PREFIX}/sessions`) {
				const sessions = await connector.listSessions();
				sendJson(res, 200, { sessions });
				return;
			}

			const sessionMatch = pathname.match(
				new RegExp(`^${API_PREFIX}/sessions/([\\w-]+)$`),
			);
			if (sessionMatch && method === "DELETE") {
				const result = await connector.deleteSession(sessionMatch[1]);
				sendJson(res, 200, result);
				return;
			}

			if (method === "GET" && pathname === `${API_PREFIX}/runs`) {
				sendJson(res, 200, { runs: connector.listRuns() });
				return;
			}

			if (method === "POST" && pathname === `${API_PREFIX}/runs`) {
				const body = await readJsonBody(req);
				const { run } = await connector.startRun({
					harness: body?.harness,
					sessionId: body?.sessionId,
					prompt: body?.prompt,
					cwd: body?.cwd,
					model: body?.model,
					effort: body?.effort,
					permissionPolicy: body?.permissionPolicy,
					createSession: body?.createSession,
					timeoutMs: body?.timeoutMs,
				});
				sendJson(res, 201, { run });
				return;
			}

			const runEventsMatch = pathname.match(
				new RegExp(`^${API_PREFIX}/runs/([\\w-]+)/events$`),
			);
			if (runEventsMatch && method === "GET") {
				const offsetRaw = url.searchParams.get("offset") ?? "0";
				const offset = Number.parseInt(offsetRaw, 10);
				const data = connector.readRunEvents(
					runEventsMatch[1],
					Number.isFinite(offset) && offset >= 0 ? offset : 0,
				);
				sendJson(res, 200, data);
				return;
			}

			const runStopMatch = pathname.match(
				new RegExp(`^${API_PREFIX}/runs/([\\w-]+)/stop$`),
			);
			if (runStopMatch && method === "POST") {
				const result = connector.stopRun(runStopMatch[1]);
				sendJson(res, 200, result);
				return;
			}

			sendJson(res, 404, {
				error: `no such agent-connector endpoint: ${method} ${pathname}`,
			});
		} catch (error) {
			const status =
				typeof error?.status === "number" ? error.status : 500;
			const code = error instanceof ConnectorError ? error.code : "INTERNAL";
			const message =
				limitDiagnostic(error?.message ?? String(error)) ?? "internal error";
			sendJson(res, status, { error: message, code });
		}
	};
}
