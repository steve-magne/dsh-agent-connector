/**
 * Client-bundle contract check: executes lib/client.js in a stubbed browser
 * surface and verifies three-way registration ID, React externals, CSS injection,
 * and `shell.overlay` slot registration.
 *
 *   node test/client-check.mjs
 */

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import vm from "node:vm";

const bundlePath = fileURLToPath(new URL("../lib/client.js", import.meta.url));
const source = readFileSync(bundlePath, "utf8");

const registrations = [];
const sandbox = {
	window: {},
	document: {
		querySelector: () => null,
		createElement: () => ({
			dataset: {},
			set textContent(value) {
				this._css = value;
			},
			get textContent() {
				return this._css;
			},
		}),
		head: {
			appendChild(node) {
				sandbox.appendedStyle = node;
			},
		},
	},
};
sandbox.window = sandbox;
sandbox.window.__ModuleLoader__ = {
	load(registration) {
		registrations.push(registration);
	},
};

vm.createContext(sandbox);
new vm.Script(source, { filename: "lib/client.js" }).runInContext(sandbox);

assert.equal(registrations.length, 1, "script must register exactly one factory");
const registration = registrations[0];
assert.equal(
	registration.id,
	"@dsh-plugins/agent-connector",
	"registration id must equal package name",
);
assert.equal(typeof registration.factory, "function");

function makeStubReact() {
	const hooks = {};
	for (const name of ["useState", "useEffect", "useRef", "useCallback", "useMemo"]) {
		hooks[name] = (...args) => ({ hook: name, args });
	}
	return hooks;
}
const jsxStub = (type, props) => ({ type, props });
const requireStub = (specifier) => {
	if (specifier === "react") return makeStubReact();
	if (specifier === "react/jsx-runtime") return { jsx: jsxStub, jsxs: jsxStub };
	throw new Error(`unexpected external request: ${specifier}`);
};

const exportsFace = registration.factory(requireStub);
assert.equal(typeof exportsFace.apply, "function");
assert.deepEqual([...exportsFace.inject], ["slots"]);

const injectedSlots = [];
const registeredEntries = [];
const fakeCtx = {
	slots: {
		inject(slotName, factory) {
			injectedSlots.push(slotName);
			const disposer = factory();
			assert.equal(typeof disposer, "function");
		},
		register(options, component) {
			registeredEntries.push({ options, component });
			return () => {};
		},
	},
};
exportsFace.apply(fakeCtx);

assert.deepEqual(injectedSlots, ["shell.overlay"]);
assert.equal(registeredEntries.length, 1);
assert.equal(registeredEntries[0].options.name, "shell.overlay");
assert.equal(registeredEntries[0].options.id, "agent-connector");
assert.equal(typeof registeredEntries[0].component, "function");
assert.ok(sandbox.appendedStyle);
assert.match(sandbox.appendedStyle.textContent, /\.ac-panel\{/);
assert.doesNotMatch(
	sandbox.appendedStyle.textContent,
	/--dsw-alias-fill-l[12]/,
	"must not rely on undefined --dsw-alias-fill-l1/l2 tokens that fall back to dark colors in light mode",
);
assert.match(sandbox.appendedStyle.textContent, /--dsw-alias-card-fill/);
assert.match(sandbox.appendedStyle.textContent, /--dsw-alias-button-elevated-fill/);
assert.match(sandbox.appendedStyle.textContent, /--dsw-alias-bg-base/);

console.log("client-bundle contract OK:");
console.log("  - registers under id @dsh-plugins/agent-connector");
console.log("  - injects into slot 'shell.overlay' as entry 'agent-connector'");
console.log("  - stylesheet injected at materialization");
