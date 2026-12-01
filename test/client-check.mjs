/**
 * Client-bundle contract check: executes lib/client.js in a stubbed browser
 * surface and verifies three-way registration ID, React externals, CSS
 * injection, and the `settings.section` contribution.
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
	return {
		useState(initial) {
			return [typeof initial === "function" ? initial() : initial, () => {}];
		},
		useEffect() {},
		useRef(initial) {
			return { current: initial };
		},
		useCallback(fn) {
			return fn;
		},
		useMemo(fn) {
			return fn();
		},
	};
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

assert.deepEqual(injectedSlots, ["settings.section"]);
assert.equal(registeredEntries.length, 1);
assert.equal(registeredEntries[0].options.name, "settings.section");
assert.equal(registeredEntries[0].options.id, "google-antigravity");
assert.equal(registeredEntries[0].options.label, "Google");
assert.equal(registeredEntries[0].options.order, 12);
assert.equal(typeof registeredEntries[0].component, "function");
assert.ok(sandbox.appendedStyle);
assert.match(sandbox.appendedStyle.textContent, /\.ac-settings\{/);
assert.match(sandbox.appendedStyle.textContent, /\.ac-card\{/);
assert.match(sandbox.appendedStyle.textContent, /\.ac-input\{/);
assert.match(sandbox.appendedStyle.textContent, /--dsw-alias-settings-card-fill/);
assert.match(sandbox.appendedStyle.textContent, /--dsw-alias-settings-card-stroke/);
assert.match(sandbox.appendedStyle.textContent, /--dsw-alias-button-floating-fill/);
assert.match(sandbox.appendedStyle.textContent, /--dsw-specific-input-major/);
assert.doesNotMatch(
	sandbox.appendedStyle.textContent,
	/--dsw-alias-fill-l[01]/,
	"non-existent --dsw-alias-fill-l0/l1 tokens cause dark-on-light contrast bugs",
);
assert.doesNotMatch(
	sandbox.appendedStyle.textContent,
	/\.ac-panel|\.ac-toggle/,
	"the floating External Agents drawer must be gone",
);

function collectText(node) {
	if (node === null || node === undefined || node === false) return [];
	if (typeof node === "string" || typeof node === "number") return [String(node)];
	if (Array.isArray(node)) return node.flatMap(collectText);
	if (typeof node === "object" && node.props) {
		return collectText(node.props.children);
	}
	return [];
}
const tree = registeredEntries[0].component({});
const renderedText = collectText(tree).join(" ");
assert.match(renderedText, /Google/, "the Settings page renders its Google heading");
assert.match(renderedText, /Connect your Google account/);
assert.doesNotMatch(renderedText, /External Agents/);

console.log("client-bundle contract OK:");
console.log("  - registers under id @dsh-plugins/agent-connector");
console.log("  - injects into slot 'settings.section' as entry 'google-antigravity'");
console.log("  - stylesheet injected at materialization");
