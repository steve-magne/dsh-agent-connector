/**
 * Harness adapter registry, discovery cache, and priority-based selection.
 */

import { ConnectorError, limitDiagnostic } from "./errors.js";

export class HarnessRegistry {
	/**
	 * @param {object} options
	 * @param {object} options.config
	 * @param {(id: string) => object} options.buildRuntime
	 */
	constructor({ config, buildRuntime }) {
		this.config = config;
		this.buildRuntime = buildRuntime;
		/** @type {Map<string, object>} */
		this.adapters = new Map();
		/** @type {Map<string, object>} */
		this.statusCache = new Map();
	}

	register(adapter) {
		const id = adapter?.meta?.id;
		if (typeof id !== "string" || !id.trim()) {
			throw new ConnectorError(
				"INVALID_ARGUMENT",
				"adapter.meta.id must be a non-empty string",
			);
		}
		if (this.adapters.has(id)) {
			throw new ConnectorError(
				"DUPLICATE_ADAPTER",
				`adapter "${id}" is already registered`,
			);
		}
		this.adapters.set(id, adapter);
	}

	isEnabled(id) {
		if (!this.config.enabledHarnesses) return this.adapters.has(id);
		return this.adapters.has(id) && this.config.enabledHarnesses.includes(id);
	}

	/** Ordered list of enabled adapter IDs according to `config.priority`. */
	orderedIds() {
		const enabled = [...this.adapters.keys()].filter((id) =>
			this.isEnabled(id),
		);
		const priorityIndex = new Map(
			this.config.priority.map((id, idx) => [id, idx]),
		);
		return enabled.sort((a, b) => {
			const ia = priorityIndex.has(a) ? priorityIndex.get(a) : 9999;
			const ib = priorityIndex.has(b) ? priorityIndex.get(b) : 9999;
			if (ia !== ib) return ia - ib;
			return a.localeCompare(b);
		});
	}

	get(id) {
		return this.adapters.get(id);
	}

	listAdapters() {
		return this.orderedIds().map((id) => this.adapters.get(id));
	}

	/** Detect status and authentication state for a single adapter. */
	async detectOne(id, { refresh = false, signal } = {}) {
		const adapter = this.adapters.get(id);
		if (!adapter || !this.isEnabled(id)) {
			throw new ConnectorError(
				"HARNESS_NOT_FOUND",
				`harness "${id}" is not registered or not enabled`,
				{ status: 404, harnessId: id },
			);
		}
		if (!refresh && this.statusCache.has(id)) {
			return this.statusCache.get(id);
		}
		const runtime = this.buildRuntime(id);
		let status;
		try {
			status = await adapter.detect(runtime, { signal });
		} catch (error) {
			status = {
				id,
				displayName: adapter.meta.displayName,
				installed: false,
				authStatus: "error",
				diagnostic: limitDiagnostic(error?.message ?? String(error)),
			};
		}
		const normalized = {
			id,
			displayName: adapter.meta.displayName,
			transport: adapter.meta.transport,
			capabilities: [...adapter.meta.capabilities],
			knownModels: [...(adapter.meta.knownModels ?? [])],
			...status,
			diagnostic: status.diagnostic
				? limitDiagnostic(status.diagnostic)
				: undefined,
		};
		this.statusCache.set(id, normalized);
		return normalized;
	}

	/** Detect all enabled adapters in priority order. */
	async detectAll({ refresh = false, signal } = {}) {
		const ids = this.orderedIds();
		return Promise.all(
			ids.map((id) => this.detectOne(id, { refresh, signal })),
		);
	}

	/**
	 * Resolve which adapter to run for a request.
	 * Explicit `harnessId` must exist and be enabled; otherwise picks the first
	 * installed, non-unauthenticated adapter in `defaultHarness` + priority order.
	 */
	async selectAdapter(harnessId, { signal } = {}) {
		if (harnessId) {
			const adapter = this.adapters.get(harnessId);
			if (!adapter || !this.isEnabled(harnessId)) {
				throw new ConnectorError(
					"HARNESS_NOT_FOUND",
					`harness "${harnessId}" is not available`,
					{ status: 404, harnessId },
				);
			}
			const status = await this.detectOne(harnessId, { signal });
			if (!status.installed) {
				throw new ConnectorError(
					"HARNESS_UNAVAILABLE",
					status.authHint ||
						`harness "${harnessId}" executable "${adapter.meta.executable}" was not found on PATH`,
					{ status: 503, harnessId },
				);
			}
			return { adapter, status };
		}

		const candidateIds = this.orderedIds();
		if (
			this.config.defaultHarness &&
			candidateIds.includes(this.config.defaultHarness)
		) {
			const rest = candidateIds.filter((id) => id !== this.config.defaultHarness);
			candidateIds.splice(0, candidateIds.length, this.config.defaultHarness, ...rest);
		}

		const statuses = [];
		for (const id of candidateIds) {
			const status = await this.detectOne(id, { signal });
			statuses.push(status);
			if (status.installed && status.authStatus !== "unauthenticated") {
				return { adapter: this.adapters.get(id), status };
			}
		}

		const installed = statuses.find((s) => s.installed);
		if (installed) {
			throw new ConnectorError(
				"AUTH_REQUIRED",
				installed.authHint ||
					`harness "${installed.id}" is installed but not authenticated`,
				{ status: 401, harnessId: installed.id },
			);
		}

		throw new ConnectorError(
			"HARNESS_UNAVAILABLE",
			`no enabled coding agent CLI is installed (checked: ${candidateIds.join(", ") || "none"})`,
			{ status: 503 },
		);
	}
}
