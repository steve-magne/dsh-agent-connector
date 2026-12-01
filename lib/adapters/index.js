/**
 * Built-in MVP harness adapters for `@dsh-plugins/agent-connector`.
 */

import { antigravityAdapter } from "./antigravity.js";

export function createDefaultAdapters() {
	return [antigravityAdapter];
}

export { antigravityAdapter };
