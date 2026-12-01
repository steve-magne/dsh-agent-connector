/**
 * Durable connector session registry.
 * Stores non-secret session mappings (connector id <-> harness + native session id)
 * in a single atomic-write JSON file under `$DSH_HOME/agent-connector.json`.
 */

import { randomUUID } from "node:crypto";
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { dirname } from "node:path";
import { ConnectorError } from "./errors.js";

const STORE_VERSION = 1;

export class SessionStore {
	/**
	 * @param {object} options
	 * @param {string} options.filePath
	 * @param {number} [options.maxSessions]
	 * @param {() => number} [options.now]
	 */
	constructor({ filePath, maxSessions = 100, now = Date.now }) {
		this.filePath = filePath;
		this.maxSessions = maxSessions;
		this.now = now;
		/** @type {Map<string, object>} */
		this.sessions = new Map();
		/** @type {Set<string>} */
		this.busyIds = new Set();
		this.loaded = false;
		this.writeChain = Promise.resolve();
	}

	async load() {
		if (this.loaded) return;
		this.loaded = true;
		try {
			const raw = await readFile(this.filePath, "utf8");
			const parsed = JSON.parse(raw);
			const list = Array.isArray(parsed?.sessions) ? parsed.sessions : [];
			for (const entry of list) {
				if (
					entry &&
					typeof entry.id === "string" &&
					typeof entry.harnessId === "string" &&
					typeof entry.cwd === "string"
				) {
					// Recover from previous unclean host exit: any "running" status becomes "idle" or "error"
					const recoveredStatus =
						entry.status === "running" ? "aborted" : entry.status ?? "idle";
					this.sessions.set(entry.id, {
						...entry,
						status: recoveredStatus,
					});
				}
			}
		} catch (error) {
			if (error?.code !== "ENOENT") {
				// Corrupted or unreadable store degrades to empty rather than crashing boot
				this.sessions.clear();
			}
		}
	}

	async save() {
		const snapshot = {
			version: STORE_VERSION,
			sessions: this.list(),
		};
		const doWrite = async () => {
			await mkdir(dirname(this.filePath), { recursive: true, mode: 0o700 });
			const tmpPath = `${this.filePath}.${process.pid}.${Date.now()}.tmp`;
			await writeFile(tmpPath, `${JSON.stringify(snapshot, null, 2)}\n`, {
				encoding: "utf8",
				mode: 0o600,
			});
			await rename(tmpPath, this.filePath);
		};
		this.writeChain = this.writeChain.then(doWrite, doWrite);
		return this.writeChain;
	}

	list() {
		return [...this.sessions.values()].sort(
			(a, b) => (b.updatedAt ?? 0) - (a.updatedAt ?? 0),
		);
	}

	get(id) {
		return this.sessions.get(id);
	}

	create(fields) {
		const timestamp = this.now();
		const session = {
			id: fields.id ?? randomUUID(),
			harnessId: fields.harnessId,
			nativeSessionId: fields.nativeSessionId ?? null,
			cwd: fields.cwd,
			model: fields.model ?? null,
			permissionPolicy: fields.permissionPolicy ?? "workspace-write",
			status: fields.status ?? "idle",
			turnCount: fields.turnCount ?? 0,
			lastErrorCode: null,
			createdAt: timestamp,
			updatedAt: timestamp,
		};
		this.sessions.set(session.id, session);
		this.#prune();
		return session;
	}

	update(id, patch) {
		const existing = this.sessions.get(id);
		if (!existing) return undefined;
		const updated = {
			...existing,
			...patch,
			id: existing.id,
			updatedAt: this.now(),
		};
		this.sessions.set(id, updated);
		return updated;
	}

	delete(id) {
		if (this.busyIds.has(id)) {
			throw new ConnectorError(
				"SESSION_BUSY",
				`cannot delete session "${id}" while a turn is running`,
				{ status: 409 },
			);
		}
		return this.sessions.delete(id);
	}

	acquireLock(id) {
		if (this.busyIds.has(id)) {
			throw new ConnectorError(
				"SESSION_BUSY",
				`session "${id}" already has an active turn in progress`,
				{ status: 409 },
			);
		}
		this.busyIds.add(id);
	}

	releaseLock(id) {
		this.busyIds.delete(id);
	}

	#prune() {
		if (this.sessions.size <= this.maxSessions) return;
		const ordered = this.list();
		for (let i = ordered.length - 1; i >= 0 && this.sessions.size > this.maxSessions; i -= 1) {
			const candidate = ordered[i];
			if (!this.busyIds.has(candidate.id) && candidate.status !== "running") {
				this.sessions.delete(candidate.id);
			}
		}
	}
}
