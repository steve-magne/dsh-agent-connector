/**
 * Test-only DSH `ctx.subprocess` stub backed by `node:child_process`.
 * Mirrors DSH's env scrubbing (`KEY|PASSWORD|SECRET|TOKEN`, `DSH_*`),
 * explicit stdio dispositions, offset-based collected readers, and tree-scoped
 * SIGTERM -> SIGKILL termination.
 */

import { spawn } from "node:child_process";
import { accessSync, constants } from "node:fs";

const SENSITIVE_ENV_PATTERN = /KEY|PASSWORD|SECRET|TOKEN/i;

function scrubbedEnv(extraEnv) {
	const env = {};
	for (const [k, v] of Object.entries(process.env)) {
		if (
			v !== undefined &&
			!SENSITIVE_ENV_PATTERN.test(k) &&
			!k.toUpperCase().startsWith("DSH_")
		) {
			env[k] = v;
		}
	}
	if (extraEnv) {
		for (const [k, v] of Object.entries(extraEnv)) {
			if (v === undefined) delete env[k];
			else env[k] = v;
		}
	}
	return env;
}

export function makeStubSubprocess(executableMap = {}) {
	return {
		async resolveExecutable(command) {
			if (Object.hasOwn(executableMap, command)) {
				const mapped = executableMap[command];
				if (!mapped) throw new Error(`missing ${command}`);
				return mapped;
			}
			if (command.includes("/")) {
				accessSync(command, constants.X_OK);
				return command;
			}
			throw new Error(`executable not found: ${command}`);
		},

		spawn(spec) {
			const stdinMode = spec.stdio?.stdin ?? "ignore";
			const stdoutMode = spec.stdio?.stdout ?? "pipe";
			const stderrMode = spec.stdio?.stderr ?? "pipe";

			const child = spawn(spec.argv[0], spec.argv.slice(1), {
				cwd: spec.cwd,
				env: scrubbedEnv(spec.env),
				stdio: [
					stdinMode === "ignore" ? "ignore" : "pipe",
					stdoutMode === "inherit" ? "inherit" : "pipe",
					stderrMode === "inherit" ? "inherit" : "pipe",
				],
				detached: process.platform !== "win32",
			});

			if (stdinMode && typeof stdinMode === "object" && "data" in stdinMode) {
				child.stdin.end(stdinMode.data);
			}

			let stdoutCollect = "";
			let stderrCollect = "";
			if (typeof stdoutMode === "object" && child.stdout) {
				child.stdout.setEncoding("utf8");
				child.stdout.on("data", (chunk) => {
					stdoutCollect += chunk;
				});
			}
			if (typeof stderrMode === "object" && child.stderr) {
				child.stderr.setEncoding("utf8");
				child.stderr.on("data", (chunk) => {
					stderrCollect += chunk;
				});
			}

			let settled = false;
			let resolveDone;
			let rejectDone;
			const done = new Promise((res, rej) => {
				resolveDone = res;
				rejectDone = rej;
			});

			child.on("error", (err) => {
				if (!settled) {
					settled = true;
					rejectDone(err);
				}
			});
			child.on("close", (code, signal) => {
				if (!settled) {
					settled = true;
					resolveDone({ exitCode: code, signal });
				}
			});

			let terminated = false;
			const terminate = () => {
				if (terminated || settled) return;
				terminated = true;
				try {
					if (process.platform !== "win32" && child.pid) {
						process.kill(-child.pid, "SIGTERM");
					} else {
						child.kill("SIGTERM");
					}
				} catch {
					try {
						child.kill("SIGTERM");
					} catch {
						// Ignore
					}
				}
				const grace = Number.isFinite(spec.graceMs) ? spec.graceMs : 1500;
				setTimeout(() => {
					if (settled) return;
					try {
						if (process.platform !== "win32" && child.pid) {
							process.kill(-child.pid, "SIGKILL");
						} else {
							child.kill("SIGKILL");
						}
					} catch {
						try {
							child.kill("SIGKILL");
						} catch {
							// Ignore
						}
					}
				}, grace).unref();
			};

			if (spec.signal) {
				if (spec.signal.aborted) terminate();
				else spec.signal.addEventListener("abort", terminate, { once: true });
			}

			return {
				pid: child.pid ?? -1,
				stdin: stdinMode === "pipe" ? child.stdin : undefined,
				stdout: stdoutMode === "pipe" ? child.stdout : undefined,
				stderr: stderrMode === "pipe" ? child.stderr : undefined,
				collected: {
					stdout: {
						readFrom(offset = 0) {
							const text = stdoutCollect.slice(offset);
							return { text, nextOffset: offset + text.length, lossy: false };
						},
					},
					stderr: {
						readFrom(offset = 0) {
							const text = stderrCollect.slice(offset);
							return { text, nextOffset: offset + text.length, lossy: false };
						},
					},
				},
				done,
				terminate,
				async waitForExit(signal) {
					await Promise.race([
						done.catch(() => {}),
						new Promise((resolve) => {
							if (!signal) return;
							if (signal.aborted) resolve();
							else signal.addEventListener("abort", resolve, { once: true });
						}),
					]);
					return settled;
				},
			};
		},
	};
}
