/**
 * `@dsh-plugins/agent-connector` — browser half.
 *
 * Lazy-CJS client bundle in DSH's `window.__ModuleLoader__.load` format.
 * Externals are restricted to shell-seeded `react` and `react/jsx-runtime`.
 * Contributes a toggle chip + right-docked drawer into `shell.overlay` to
 * inspect connected external coding agents (Google Antigravity `agy`),
 * launch or resume sessions, and watch live streamed events.
 */
window.__ModuleLoader__.load({
	id: "@dsh-plugins/agent-connector",
	factory: (require) => {
		var module = { exports: {} };
		var exports = module.exports;
		Object.defineProperty(exports, Symbol.toStringTag, { value: "Module" });
		const react = require("react");
		const jsxRuntime = require("react/jsx-runtime");

		const css =
			".ac-root{font-size:13px;line-height:18px;color:var(--dsw-alias-label-primary,#e6e6e6)}" +
			".ac-toggle{position:absolute;right:16px;bottom:56px;z-index:30;display:inline-flex;align-items:center;gap:6px;" +
			"padding:8px 14px;border-radius:999px;border:1px solid var(--dsw-alias-border-l2,#333);" +
			"background:var(--dsw-specific-menu,#16161a);color:var(--dsw-alias-label-secondary,#bbb);" +
			"box-shadow:var(--dsw-shadow-lv3,0 8px 24px rgba(0,0,0,.4));cursor:pointer;font-size:12px}" +
			".ac-toggle:hover{color:var(--dsw-alias-label-primary,#fff);border-color:var(--dsw-alias-border-l3,#555)}" +
			".ac-panel{position:absolute;top:0;right:0;bottom:0;width:min(440px,92vw);z-index:29;display:flex;flex-direction:column;" +
			"border-left:1px solid var(--dsw-alias-border-l2,#333);background:var(--dsw-specific-menu,#141417);" +
			"box-shadow:-12px 0 32px rgba(0,0,0,.35);font-family:var(--dsw-font-sans,system-ui,sans-serif)}" +
			".ac-header{display:flex;align-items:center;gap:8px;padding:10px 14px;border-bottom:1px solid var(--dsw-alias-border-l2,#333);flex:none}" +
			".ac-title{flex:1;font-weight:600;font-size:13px}" +
			".ac-btn{background:var(--dsw-alias-fill-l2,#242428);color:var(--dsw-alias-label-primary,#eee);" +
			"border:1px solid var(--dsw-alias-border-l1,#333);border-radius:7px;padding:5px 10px;font-size:12px;cursor:pointer}" +
			".ac-btn:hover{border-color:var(--dsw-alias-border-l3,#555)}" +
			".ac-btn-primary{background:#2563eb;border-color:#2563eb;color:#fff}" +
			".ac-btn-danger{background:#8a2230;border-color:#8a2230;color:#ffd9de}" +
			".ac-body{display:flex;flex-direction:column;gap:10px;padding:12px;overflow-y:auto;flex:1;min-height:0}" +
			".ac-card{border:1px solid var(--dsw-alias-border-l1,#2c2c31);border-radius:10px;background:var(--dsw-alias-fill-l1,#191920);padding:9px 10px;display:flex;flex-direction:column;gap:6px}" +
			".ac-row{display:flex;align-items:center;gap:6px;flex-wrap:wrap}" +
			".ac-badge{font-size:10px;padding:2px 6px;border-radius:999px;background:#262630;color:#bbb}" +
			".ac-badge-ok{background:#0d4429;color:#7ee787}" +
			".ac-badge-warn{background:#4d3800;color:#f2cc60}" +
			".ac-badge-err{background:#52181f;color:#ff949e}" +
			".ac-input,.ac-select,.ac-textarea{width:100%;box-sizing:border-box;background:var(--dsw-alias-fill-l1,#1b1b20);" +
			"color:var(--dsw-alias-label-primary,#eee);border:1px solid var(--dsw-alias-border-l1,#2c2c31);border-radius:8px;padding:6px 8px;font-size:12px}" +
			".ac-textarea{min-height:64px;resize:vertical;font-family:var(--dsw-font-sans,system-ui,sans-serif)}" +
			".ac-out{margin:0;padding:8px;background:#0d0d10;border:1px solid #232329;border-radius:8px;max-height:220px;overflow:auto;" +
			"font-family:var(--dsw-font-mono,ui-monospace,monospace);font-size:11px;line-height:16px;white-space:pre-wrap;word-break:break-word;color:#cdd6e0}" +
			".ac-muted{font-size:11px;color:var(--dsw-alias-label-tertiary,#8b8b93)}";

		const tagId = "@dsh-plugins/agent-connector/panel.css";
		if (
			typeof document !== "undefined" &&
			document.querySelector(`style[data-plugin-css="${tagId}"]`) === null
		) {
			const tag = document.createElement("style");
			tag.dataset.plugin = "@dsh-plugins/agent-connector";
			tag.dataset.pluginCss = tagId;
			tag.textContent = css;
			document.head.appendChild(tag);
		}

		const API = "/agent-connector/api";

		async function apiFetch(path, options) {
			const res = await fetch(API + path, options);
			let data = null;
			try {
				data = await res.json();
			} catch {
				data = null;
			}
			if (!res.ok) {
				throw new Error(data?.error || `HTTP ${res.status}`);
			}
			return data;
		}

		function badgeClass(harness) {
			if (!harness.installed) return "ac-badge ac-badge-err";
			if (harness.authStatus === "authenticated") return "ac-badge ac-badge-ok";
			return "ac-badge ac-badge-warn";
		}

		function AgentConnectorOverlay() {
			const [open, setOpen] = react.useState(false);
			const [harnesses, setHarnesses] = react.useState([]);
			const [sessions, setSessions] = react.useState([]);
			const [selectedHarness, setSelectedHarness] = react.useState("");
			const [cwd, setCwd] = react.useState("");
			const [model, setModel] = react.useState("");
			const [policy, setPolicy] = react.useState("workspace-write");
			const [prompt, setPrompt] = react.useState("");
			const [resumeSessionId, setResumeSessionId] = react.useState("");
			const [activeRun, setActiveRun] = react.useState(null);
			const [outputText, setOutputText] = react.useState("");
			const [errorMsg, setErrorMsg] = react.useState("");
			const offsetRef = react.useRef(0);

			const refreshAll = react.useCallback(async (forceRefresh = false) => {
				try {
					const [metaRes, harnessRes, sessRes] = await Promise.all([
						apiFetch("/meta"),
						apiFetch(forceRefresh ? "/harnesses?refresh=1" : "/harnesses"),
						apiFetch("/sessions"),
					]);
					setHarnesses(harnessRes.harnesses || []);
					setSessions(sessRes.sessions || []);
					setCwd((prev) => {
						if (prev) return prev;
						if (metaRes.defaultCwd) return metaRes.defaultCwd;
						if (metaRes.workspaces?.[0]?.path) return metaRes.workspaces[0].path;
						return "";
					});
					setErrorMsg("");
				} catch (err) {
					setErrorMsg(String(err?.message || err));
				}
			}, []);

			react.useEffect(() => {
				if (open) void refreshAll(false);
			}, [open, refreshAll]);

			react.useEffect(() => {
				if (!activeRun || activeRun.status !== "running") return undefined;
				let cancelled = false;
				const poll = async () => {
					try {
						const res = await apiFetch(
							`/runs/${activeRun.runId}/events?offset=${offsetRef.current}`,
						);
						if (cancelled) return;
						offsetRef.current = res.nextOffset ?? offsetRef.current;
						if (Array.isArray(res.items) && res.items.length > 0) {
							let added = "";
							for (const ev of res.items) {
								if (ev.type === "text.delta") added += ev.text;
								else if (ev.type === "tool.start") added += `\n[tool: ${ev.name}]\n`;
								else if (ev.type === "diagnostic") added += `\n[diag] ${ev.text}\n`;
								else if (ev.type === "turn.end" && ev.diagnostic) {
									added += `\n[${ev.stopReason}] ${ev.diagnostic}\n`;
								}
							}
							if (added) setOutputText((prev) => prev + added);
						}
						if (res.run) {
							setActiveRun(res.run);
							if (res.run.status !== "running") {
								void refreshAll(false);
							}
						}
					} catch {
						// Retry on next tick
					}
				};
				const id = setInterval(poll, 350);
				return () => {
					cancelled = true;
					clearInterval(id);
				};
			}, [activeRun, refreshAll]);

			const handleRun = async () => {
				if (!prompt.trim()) return;
				setErrorMsg("");
				setOutputText("");
				offsetRef.current = 0;
				try {
					const payload = {
						prompt: prompt.trim(),
						cwd: cwd.trim() || undefined,
						harness: selectedHarness || undefined,
						model: model.trim() || undefined,
						permissionPolicy: policy,
						sessionId: resumeSessionId || undefined,
					};
					const res = await apiFetch("/runs", {
						method: "POST",
						headers: { "content-type": "application/json" },
						body: JSON.stringify(payload),
					});
					setActiveRun(res.run);
					setPrompt("");
				} catch (err) {
					setErrorMsg(String(err?.message || err));
				}
			};

			const handleStop = async () => {
				if (!activeRun) return;
				try {
					await apiFetch(`/runs/${activeRun.runId}/stop`, {
						method: "POST",
						headers: { "content-type": "application/json" },
						body: "{}",
					});
				} catch (err) {
					setErrorMsg(String(err?.message || err));
				}
			};

			const handleDeleteSession = async (id) => {
				try {
					await apiFetch(`/sessions/${id}`, { method: "DELETE" });
					if (resumeSessionId === id) setResumeSessionId("");
					void refreshAll(false);
				} catch (err) {
					setErrorMsg(String(err?.message || err));
				}
			};

			return jsxRuntime.jsxs("div", {
				className: "ac-root",
				style: { pointerEvents: "auto" },
				children: [
					!open
						? jsxRuntime.jsx("button", {
								type: "button",
								className: "ac-toggle",
								onClick: () => setOpen(true),
								children: "External Agents",
							})
						: null,
					open
						? jsxRuntime.jsxs("aside", {
								className: "ac-panel",
								children: [
									jsxRuntime.jsxs("div", {
										className: "ac-header",
										children: [
											jsxRuntime.jsx("span", {
												className: "ac-title",
												children: "Agent Connector",
											}),
											jsxRuntime.jsx("button", {
												type: "button",
												className: "ac-btn",
												onClick: () => void refreshAll(true),
												children: "Refresh",
											}),
											jsxRuntime.jsx("button", {
												type: "button",
												className: "ac-btn",
												onClick: () => setOpen(false),
												children: "Close",
											}),
										],
									}),
									jsxRuntime.jsxs("div", {
										className: "ac-body",
										children: [
											errorMsg
												? jsxRuntime.jsx("div", {
														className: "ac-card",
														style: { color: "#ff949e" },
														children: errorMsg,
													})
												: null,
											jsxRuntime.jsxs("div", {
												className: "ac-card",
												children: [
													jsxRuntime.jsx("strong", { children: "Harnesses" }),
													harnesses.map((h) =>
														jsxRuntime.jsxs(
															"div",
															{
																className: "ac-row",
																children: [
																	jsxRuntime.jsx("span", { children: h.displayName }),
																	jsxRuntime.jsx("span", {
																		className: badgeClass(h),
																		children: h.installed
																			? `${h.version || "installed"} · ${h.authStatus}`
																			: "not installed",
																	}),
																	h.authHint
																		? jsxRuntime.jsx("div", {
																				className: "ac-muted",
																				children: h.authHint,
																			})
																		: null,
																],
															},
															h.id,
														),
													),
												],
											}),
											jsxRuntime.jsxs("div", {
												className: "ac-card",
												children: [
													jsxRuntime.jsx("strong", {
														children: resumeSessionId
															? `Continue Session ${resumeSessionId.slice(0, 8)}`
															: "Run External Agent",
													}),
													jsxRuntime.jsxs("select", {
														className: "ac-select",
														value: selectedHarness,
														onChange: (e) => setSelectedHarness(e.target.value),
														children: [
															jsxRuntime.jsx("option", {
																value: "",
																children: "Auto-select (Antigravity)",
															}),
															harnesses.map((h) =>
																jsxRuntime.jsx(
																	"option",
																	{ value: h.id, children: h.displayName },
																	h.id,
																),
															),
														],
													}),
													jsxRuntime.jsx("input", {
														className: "ac-input",
														placeholder: "Working directory (absolute path)",
														value: cwd,
														onChange: (e) => setCwd(e.target.value),
													}),
													jsxRuntime.jsxs("div", {
														className: "ac-row",
														children: [
															jsxRuntime.jsx("input", {
																className: "ac-input",
																style: { flex: 1 },
																placeholder: "Model (optional)",
																value: model,
																onChange: (e) => setModel(e.target.value),
															}),
															jsxRuntime.jsxs("select", {
																className: "ac-select",
																style: { width: "140px" },
																value: policy,
																onChange: (e) => setPolicy(e.target.value),
																children: [
																	jsxRuntime.jsx("option", {
																		value: "read-only",
																		children: "read-only",
																	}),
																	jsxRuntime.jsx("option", {
																		value: "workspace-write",
																		children: "workspace-write",
																	}),
																	jsxRuntime.jsx("option", {
																		value: "prompt",
																		children: "prompt",
																	}),
																],
															}),
														],
													}),
													jsxRuntime.jsx("textarea", {
														className: "ac-textarea",
														placeholder: "Task prompt...",
														value: prompt,
														onChange: (e) => setPrompt(e.target.value),
													}),
													jsxRuntime.jsxs("div", {
														className: "ac-row",
														children: [
															jsxRuntime.jsx("button", {
																type: "button",
																className: "ac-btn ac-btn-primary",
																onClick: () => void handleRun(),
																children: "Run",
															}),
															activeRun?.status === "running"
																? jsxRuntime.jsx("button", {
																		type: "button",
																		className: "ac-btn ac-btn-danger",
																		onClick: () => void handleStop(),
																		children: "Stop",
																	})
																: null,
															resumeSessionId
																? jsxRuntime.jsx("button", {
																		type: "button",
																		className: "ac-btn",
																		onClick: () => setResumeSessionId(""),
																		children: "Clear Session",
																	})
																: null,
														],
													}),
												],
											}),
											activeRun
												? jsxRuntime.jsxs("div", {
														className: "ac-card",
														children: [
															jsxRuntime.jsx("strong", {
																children: `Output (${activeRun.harnessId} · ${activeRun.status})`,
															}),
															jsxRuntime.jsx("pre", {
																className: "ac-out",
																children: outputText || activeRun.finalText || "(waiting...)",
															}),
														],
													})
												: null,
											jsxRuntime.jsxs("div", {
												className: "ac-card",
												children: [
													jsxRuntime.jsx("strong", { children: "Sessions" }),
													sessions.length === 0
														? jsxRuntime.jsx("span", {
																className: "ac-muted",
																children: "No external sessions yet",
															})
														: sessions.map((s) =>
																jsxRuntime.jsxs(
																	"div",
																	{
																		className: "ac-row",
																		children: [
																			jsxRuntime.jsx("span", {
																				className: "ac-muted",
																				style: { flex: 1 },
																				children: `${s.harnessId} · ${s.id.slice(0, 8)} (${s.status})`,
																			}),
																			jsxRuntime.jsx("button", {
																				type: "button",
																				className: "ac-btn",
																				onClick: () => {
																					setResumeSessionId(s.id);
																					setSelectedHarness(s.harnessId);
																					setCwd(s.cwd);
																				},
																				children: "Resume",
																			}),
																			jsxRuntime.jsx("button", {
																				type: "button",
																				className: "ac-btn",
																				onClick: () => void handleDeleteSession(s.id),
																				children: "Delete",
																			}),
																		],
																	},
																	s.id,
																),
															),
												],
											}),
										],
									}),
								],
							})
						: null,
				],
			});
		}

		const inject = ["slots"];
		function apply(ctx) {
			ctx.slots.inject("shell.overlay", () =>
				ctx.slots.register(
					{ name: "shell.overlay", id: "agent-connector", order: 25 },
					AgentConnectorOverlay,
				),
			);
		}

		exports.inject = inject;
		exports.apply = apply;
		return module.exports;
	},
});
