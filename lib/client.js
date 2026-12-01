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
			".ac-root{" +
			"--ac-bg-panel:#f8f9fa;--ac-bg-card:#f1f3f5;--ac-bg-input:#ffffff;--ac-bg-btn:#ffffff;--ac-bg-btn-hover:#ebedf0;" +
			"--ac-fg-primary:#0f1115;--ac-fg-secondary:#4b5563;--ac-fg-muted:#6b7280;" +
			"--ac-border:rgba(0,0,0,.12);--ac-border-strong:rgba(0,0,0,.22);--ac-err:#b91c1c;" +
			"font-size:13px;line-height:18px;color:var(--dsw-alias-label-primary,var(--ac-fg-primary))}" +
			"@media (prefers-color-scheme:dark){.ac-root{" +
			"--ac-bg-panel:#141417;--ac-bg-card:#1c1c22;--ac-bg-input:#111115;--ac-bg-btn:#24242b;--ac-bg-btn-hover:#2e2e36;" +
			"--ac-fg-primary:#f3f4f6;--ac-fg-secondary:#cbd5e1;--ac-fg-muted:#9ca3af;" +
			"--ac-border:rgba(255,255,255,.12);--ac-border-strong:rgba(255,255,255,.22);--ac-err:#f87171}}" +
			"@supports (color:light-dark(white,black)){.ac-root{" +
			"--ac-bg-panel:light-dark(#f8f9fa,#141417);--ac-bg-card:light-dark(#f1f3f5,#1c1c22);" +
			"--ac-bg-input:light-dark(#ffffff,#111115);--ac-bg-btn:light-dark(#ffffff,#24242b);--ac-bg-btn-hover:light-dark(#ebedf0,#2e2e36);" +
			"--ac-fg-primary:light-dark(#0f1115,#f3f4f6);--ac-fg-secondary:light-dark(#4b5563,#cbd5e1);--ac-fg-muted:light-dark(#6b7280,#9ca3af);" +
			"--ac-border:light-dark(rgba(0,0,0,.12),rgba(255,255,255,.12));--ac-border-strong:light-dark(rgba(0,0,0,.22),rgba(255,255,255,.22));" +
			"--ac-err:light-dark(#b91c1c,#f87171)}}" +
			".ac-toggle{position:absolute;right:16px;bottom:56px;z-index:30;display:inline-flex;align-items:center;gap:6px;" +
			"padding:8px 14px;border-radius:999px;border:1px solid var(--dsw-alias-border-l2,var(--ac-border));" +
			"background:var(--dsw-alias-button-elevated-fill,var(--dsw-specific-menu,var(--ac-bg-btn)));" +
			"color:var(--dsw-alias-label-primary,var(--ac-fg-primary));" +
			"box-shadow:var(--dsw-shadow-lv3,0 8px 24px rgba(0,0,0,.2));cursor:pointer;font-size:12px}" +
			".ac-toggle:hover{background:var(--dsw-alias-interactive-bg-hover,var(--ac-bg-btn-hover));border-color:var(--dsw-alias-border-l3,var(--ac-border-strong))}" +
			".ac-panel{position:absolute;top:0;right:0;bottom:0;width:min(440px,92vw);z-index:29;display:flex;flex-direction:column;" +
			"border-left:1px solid var(--dsw-alias-border-l2,var(--ac-border));" +
			"background:var(--dsw-specific-menu,var(--dsw-alias-bg-base,var(--ac-bg-panel)));" +
			"color:var(--dsw-alias-label-primary,var(--ac-fg-primary));backdrop-filter:blur(12px);" +
			"box-shadow:-12px 0 32px rgba(0,0,0,.2);font-family:var(--dsw-font-sans,system-ui,sans-serif)}" +
			".ac-header{display:flex;align-items:center;gap:8px;padding:10px 14px;border-bottom:1px solid var(--dsw-alias-border-l2,var(--ac-border));flex:none}" +
			".ac-title{flex:1;font-weight:600;font-size:13px;color:var(--dsw-alias-label-primary,var(--ac-fg-primary))}" +
			".ac-btn{background:var(--dsw-alias-button-elevated-fill,var(--dsw-alias-bg-layer-2,var(--ac-bg-btn)));" +
			"color:var(--dsw-alias-label-primary,var(--ac-fg-primary));" +
			"border:1px solid var(--dsw-alias-border-l2,var(--ac-border));border-radius:7px;padding:5px 10px;font-size:12px;cursor:pointer}" +
			".ac-btn:hover{background:var(--dsw-alias-interactive-bg-hover,var(--ac-bg-btn-hover));border-color:var(--dsw-alias-border-l3,var(--ac-border-strong))}" +
			".ac-btn-primary{background:var(--dsw-alias-state-business-primary,#2563eb);border-color:var(--dsw-alias-state-business-primary,#2563eb);color:#fff}" +
			".ac-btn-primary:hover{background:var(--dsw-alias-state-business-primary,#1d4ed8);border-color:var(--dsw-alias-state-business-primary,#1d4ed8);filter:brightness(.94)}" +
			".ac-btn-danger{background:var(--dsw-alias-state-error-primary,#dc2626);border-color:var(--dsw-alias-state-error-primary,#dc2626);color:#fff}" +
			".ac-btn-danger:hover{background:var(--dsw-alias-state-error-primary,#b91c1c);border-color:var(--dsw-alias-state-error-primary,#b91c1c);filter:brightness(.94)}" +
			".ac-btn:focus-visible,.ac-toggle:focus-visible,.ac-input:focus-visible,.ac-select:focus-visible,.ac-textarea:focus-visible{" +
			"outline:2px solid var(--dsw-alias-state-business-primary,#2563eb);outline-offset:1px}" +
			".ac-body{display:flex;flex-direction:column;gap:10px;padding:12px;overflow-y:auto;flex:1;min-height:0}" +
			".ac-card{border:1px solid var(--dsw-alias-border-l2,var(--ac-border));border-radius:10px;" +
			"background:var(--dsw-alias-card-fill,var(--dsw-alias-bg-layer-1,var(--ac-bg-card)));" +
			"color:var(--dsw-alias-label-primary,var(--ac-fg-primary));padding:9px 10px;display:flex;flex-direction:column;gap:6px}" +
			".ac-card-error{color:var(--dsw-alias-state-error-primary,var(--ac-err));border-color:var(--dsw-alias-state-error-primary,var(--ac-err))}" +
			".ac-row{display:flex;align-items:center;gap:6px;flex-wrap:wrap}" +
			".ac-badge{font-size:10px;padding:2px 6px;border-radius:999px;background:var(--dsw-alias-bg-layer-2,var(--ac-bg-btn));" +
			"color:var(--dsw-alias-label-secondary,var(--ac-fg-secondary));border:1px solid var(--dsw-alias-border-l2,var(--ac-border))}" +
			".ac-badge-ok{background:#0d4429;color:#7ee787;border-color:transparent}" +
			".ac-badge-warn{background:#4d3800;color:#f2cc60;border-color:transparent}" +
			".ac-badge-err{background:#52181f;color:#ff949e;border-color:transparent}" +
			".ac-input,.ac-select,.ac-textarea{width:100%;box-sizing:border-box;" +
			"background:var(--dsw-alias-bg-base,var(--dsw-alias-bg-layer-2,var(--ac-bg-input)));" +
			"color:var(--dsw-alias-label-primary,var(--ac-fg-primary));" +
			"border:1px solid var(--dsw-alias-border-l2,var(--ac-border));border-radius:8px;padding:6px 8px;font-size:12px}" +
			".ac-input::placeholder,.ac-textarea::placeholder{color:var(--dsw-alias-label-tertiary,var(--ac-fg-muted))}" +
			".ac-textarea{min-height:64px;resize:vertical;font-family:var(--dsw-font-sans,system-ui,sans-serif)}" +
			".ac-out{color-scheme:dark;margin:0;padding:8px;background:#111318;border:1px solid var(--dsw-alias-border-l2,#2a2d35);border-radius:8px;max-height:220px;overflow:auto;" +
			"font-family:var(--dsw-font-mono,ui-monospace,monospace);font-size:11px;line-height:16px;white-space:pre-wrap;word-break:break-word;color:#e2e8f0}" +
			".ac-muted{font-size:11px;color:var(--dsw-alias-label-tertiary,var(--ac-fg-muted))}";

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
														className: "ac-card ac-card-error",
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
