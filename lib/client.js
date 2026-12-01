/**
 * `@dsh-plugins/agent-connector` — browser half.
 *
 * One additive `settings.section` page: "Google". It manages ONLY the local
 * Antigravity CLI installation and the Google account sign-in. Once signed in,
 * the `google-antigravity` LLM provider registered by the host half puts the
 * account's models in the composer model picker; this bundle never renders a
 * chat surface or a floating button.
 */

window.__ModuleLoader__.load({
	id: "@dsh-plugins/agent-connector",
	factory: (require) => {
		var module = { exports: {} };
		var exports = module.exports;
		Object.defineProperty(exports, Symbol.toStringTag, { value: "Module" });
		const react = require("react");
		const jsx = require("react/jsx-runtime");

		//#region styles
		const css =
			".ac-settings{color-scheme:light;display:flex;flex-direction:column;gap:16px;font-size:13px;" +
			"line-height:18px;color:var(--dsw-alias-label-primary,#0f1115);height:100%;min-height:0;overflow:auto;padding-right:4px}" +
			"body[data-ds-dark-theme] .ac-settings{color-scheme:dark}" +
			".ac-settings *{box-sizing:border-box}" +
			".ac-head{display:flex;flex-direction:column;gap:4px}" +
			".ac-title{font-size:15px;font-weight:600;margin:0;color:var(--dsw-alias-label-primary,#0f1115)}" +
			".ac-sub{font-size:12px;color:var(--dsw-alias-label-tertiary,#81858c);line-height:1.55;margin:0}" +
			".ac-card{border:1px solid var(--dsw-alias-settings-card-stroke,var(--dsw-alias-border-l2,rgba(0,0,0,.1)));" +
			"border-radius:var(--dsw-radius-xl,12px);padding:16px;" +
			"background:var(--dsw-alias-settings-card-fill,var(--dsw-alias-bg-layer-2,#fff));" +
			"display:flex;flex-direction:column;gap:12px}" +
			".ac-status{display:flex;align-items:center;gap:10px;flex-wrap:wrap}" +
			".ac-dot{width:9px;height:9px;border-radius:50%;background:var(--dsw-alias-border-l3,rgba(0,0,0,.16));flex:none}" +
			".ac-dot.ok{background:var(--dsw-alias-state-success-primary,#3fb950)}" +
			".ac-dot.warn{background:var(--dsw-alias-state-warn-primary,#d29922)}" +
			".ac-dot.err{background:var(--dsw-alias-state-error-primary,#f85149)}" +
			".ac-name{font-weight:600;font-size:13px;color:var(--dsw-alias-label-primary,#0f1115)}" +
			".ac-meta{font-size:11.5px;color:var(--dsw-alias-label-tertiary,#81858c)}" +
			".ac-badge{font-size:10.5px;padding:1px 7px;border-radius:999px;" +
			"border:1px solid var(--dsw-alias-border-l2,rgba(0,0,0,.1));" +
			"color:var(--dsw-alias-label-secondary,#61666b);" +
			"background:var(--dsw-alias-interactive-bg-hover,rgba(38,49,72,.06));white-space:nowrap}" +
			".ac-btn{border-radius:8px;border:1px solid var(--dsw-alias-border-l2,rgba(0,0,0,.1));" +
			"background:var(--dsw-alias-button-floating-fill,var(--dsw-alias-bg-layer-1,#fff));" +
			"color:var(--dsw-alias-label-primary,#0f1115);" +
			"padding:6px 12px;font-size:12px;cursor:pointer;font-family:inherit;transition:background .15s,border-color .15s}" +
			".ac-btn:hover{background:var(--dsw-alias-button-floating-hover,var(--dsw-alias-interactive-bg-hover,#f1f3f5));" +
			"border-color:var(--dsw-alias-border-l3,rgba(0,0,0,.16))}" +
			".ac-btn.primary{background:var(--dsw-alias-state-business-primary,#2f6feb);" +
			"border-color:var(--dsw-alias-state-business-primary,#2f6feb);color:var(--dsw-alias-label-on-color,#fff)}" +
			".ac-btn.primary:hover{background:var(--dsw-alias-state-business-primary,#2f6feb);" +
			"border-color:var(--dsw-alias-state-business-primary,#2f6feb);filter:brightness(.94)}" +
			".ac-btn.danger:hover{border-color:var(--dsw-alias-state-error-primary,#e5534b);" +
			"color:var(--dsw-alias-state-error-primary,#e5534b)}" +
			".ac-btn[disabled]{opacity:.45;cursor:not-allowed}" +
			".ac-btn:focus-visible,.ac-input:focus-visible,.ac-link:focus-visible{outline:2px solid " +
			"var(--dsw-alias-state-business-primary,#2f6feb);outline-offset:1px}" +
			".ac-row{display:flex;align-items:center;gap:8px;flex-wrap:wrap}" +
			".ac-field{display:flex;flex-direction:column;gap:6px;min-width:0}" +
			".ac-label{font-size:11px;color:var(--dsw-alias-label-secondary,#61666b)}" +
			".ac-input{width:100%;background:var(--dsw-specific-input-major,var(--dsw-alias-bg-base,#fff));" +
			"color:var(--dsw-alias-label-primary,#0f1115);border:1px solid var(--dsw-alias-border-l2,rgba(0,0,0,.12));" +
			"border-radius:8px;padding:7px 9px;font-size:12px;font-family:inherit}" +
			".ac-input::placeholder{color:var(--dsw-alias-label-tertiary,#81858c)}" +
			".ac-link{color:var(--dsw-alias-link,var(--dsw-alias-state-business-primary,#2f6feb));" +
			"text-decoration:none;font-weight:600;word-break:break-all}" +
			".ac-link:hover{text-decoration:underline}" +
			".ac-error{border:1px solid var(--dsw-alias-state-error-primary,#e5534b);border-radius:8px;padding:8px 10px;" +
			"color:var(--dsw-alias-state-error-primary,#e5534b);" +
			"background:color-mix(in srgb,var(--dsw-alias-state-error-primary,#e5534b) 8%,transparent);" +
			"font-size:12px;line-height:1.45;white-space:pre-wrap}" +
			".ac-ok{border:1px solid var(--dsw-alias-state-success-primary,#3fb950);border-radius:8px;padding:8px 10px;" +
			"color:var(--dsw-alias-state-success-primary,#3fb950);" +
			"background:color-mix(in srgb,var(--dsw-alias-state-success-primary,#3fb950) 8%,transparent);" +
			"font-size:12px;line-height:1.45;white-space:pre-wrap}" +
			".ac-note{font-size:11px;color:var(--dsw-alias-label-tertiary,#81858c);line-height:1.55;margin:0}" +
			".ac-models{display:flex;flex-wrap:wrap;gap:6px}" +
			".ac-model{font-size:11px;border:1px solid var(--dsw-alias-border-l2,rgba(0,0,0,.1));border-radius:999px;" +
			"padding:2px 8px;color:var(--dsw-alias-label-secondary,#61666b);" +
			"background:var(--dsw-alias-interactive-bg-hover,rgba(38,49,72,.06))}" +
			".ac-spinner{width:12px;height:12px;border-radius:50%;border:2px solid var(--dsw-alias-border-l2,rgba(0,0,0,.12));" +
			"border-top-color:var(--dsw-alias-state-business-primary,#2f6feb);display:inline-block;" +
			"animation:ac-spin .8s linear infinite;vertical-align:-2px;margin-right:6px}" +
			"@keyframes ac-spin{to{transform:rotate(360deg)}}";
		const tagId = "@dsh-plugins/agent-connector/settings.css";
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
		//#endregion

		const API = "/agent-connector/api";
		const PENDING = new Set(["starting", "waiting", "submitted"]);
		const SETTLED = new Set(["success", "error", "cancelled", "expired"]);

		async function apiFetch(path, options) {
			let response;
			try {
				response = await fetch(API + path, options);
			} catch (error) {
				throw new Error(`agent-connector: ${String(error?.message ?? error)}`);
			}
			let payload = null;
			try {
				payload = await response.json();
			} catch {
				payload = null;
			}
			if (!response.ok) {
				throw new Error(
					payload?.error || `agent-connector: HTTP ${response.status}`,
				);
			}
			return payload ?? {};
		}

		function postJson(path, body) {
			return apiFetch(path, {
				method: "POST",
				headers: { "content-type": "application/json" },
				body: JSON.stringify(body ?? {}),
			});
		}

		function statusDot(status) {
			if (!status) return "ac-dot";
			if (status.authStatus === "connected") return "ac-dot ok";
			if (status.authStatus === "not-installed") return "ac-dot err";
			return "ac-dot warn";
		}

		function statusTitle(status) {
			if (!status) return "Checking the Antigravity CLI…";
			if (status.authStatus === "error") return "Connection check failed";
			if (status.authStatus === "not-installed" || !status.installed) {
				return "Antigravity CLI not found";
			}
			if (status.authStatus === "connected") return "Google account connected";
			if (status.authStatus === "unauthenticated") return "Not connected";
			return "Unknown connection state";
		}

		function GoogleSettingsSection() {
			const [status, setStatus] = react.useState(null);
			const [loading, setLoading] = react.useState(true);
			const [error, setError] = react.useState("");
			const [notice, setNotice] = react.useState("");
			const [login, setLogin] = react.useState(null);
			const [code, setCode] = react.useState("");
			const [busy, setBusy] = react.useState("");

			const load = react.useCallback(async (refresh) => {
				setLoading(true);
				try {
					const payload = await apiFetch(
						`/connection${refresh ? "?refresh=1" : ""}`,
					);
					setStatus(payload);
					setLogin(payload.login ?? null);
				} catch (err) {
					setError(String(err?.message || err));
				} finally {
					setLoading(false);
				}
			}, []);

			react.useEffect(() => {
				void load(true);
			}, [load]);

			const loginId = login?.id;
			const loginStatus = login?.status;
			react.useEffect(() => {
				if (!loginId || !PENDING.has(loginStatus)) return undefined;
				let cancelled = false;
				const timer = setInterval(async () => {
					try {
						const payload = await apiFetch(`/login/${loginId}`);
						if (cancelled) return;
						const next = payload.login;
						setLogin(next);
						if (next.status === "success") {
							setNotice(next.message || "Google account connected.");
							setCode("");
							await load(true);
						} else if (SETTLED.has(next.status)) {
							setError(next.message || "Google sign-in did not complete.");
							await load(true);
						}
					} catch (err) {
						if (!cancelled) setError(String(err?.message || err));
					}
				}, 1000);
				return () => {
					cancelled = true;
					clearInterval(timer);
				};
			}, [loginId, loginStatus, load]);

			const startLogin = async () => {
				setBusy("start");
				setError("");
				setNotice("");
				try {
					const payload = await postJson("/login/start");
					setLogin(payload.login);
				} catch (err) {
					setError(String(err?.message || err));
				} finally {
					setBusy("");
				}
			};

			const submitCode = async () => {
				if (!login || !code.trim()) return;
				setBusy("code");
				setError("");
				try {
					const payload = await postJson(`/login/${login.id}/code`, {
						code: code.trim(),
					});
					setLogin(payload.login);
					setCode("");
				} catch (err) {
					setError(String(err?.message || err));
				} finally {
					setBusy("");
				}
			};

			const cancelLogin = async () => {
				if (!login) return;
				setBusy("cancel");
				try {
					await postJson(`/login/${login.id}/cancel`);
				} catch {
					// The flow is abandoned either way.
				}
				setLogin(null);
				setCode("");
				setError("");
				setBusy("");
				void load(false);
			};

			const connected = status?.authStatus === "connected";
			const pending = login && PENDING.has(login.status);
			const models = Array.isArray(status?.models) ? status.models : [];
			const shownModels = models.slice(0, 8);

			return jsx.jsxs("div", {
				className: "ac-settings",
				children: [
					jsx.jsxs("div", {
						className: "ac-head",
						children: [
							jsx.jsx("h2", { className: "ac-title", children: "Google" }),
							jsx.jsx("p", {
								className: "ac-sub",
								children:
									"Connect your Google account to use the models it serves directly in the chat model picker. Sign-in stays owned by the local Antigravity CLI.",
							}),
						],
					}),
					error
						? jsx.jsx("div", { className: "ac-error", children: error })
						: null,
					notice
						? jsx.jsx("div", { className: "ac-ok", children: notice })
						: null,
					jsx.jsxs("div", {
						className: "ac-card",
						children: [
							jsx.jsxs("div", {
								className: "ac-status",
								children: [
									jsx.jsx("span", { className: statusDot(status) }),
									jsx.jsx("span", {
										className: "ac-name",
										children: statusTitle(status),
									}),
									status?.version
										? jsx.jsx("span", {
												className: "ac-badge",
												children: `agy ${status.version}`,
											})
										: null,
									connected
										? jsx.jsx("span", {
												className: "ac-badge",
												children: `${models.length} model${models.length === 1 ? "" : "s"}`,
											})
										: null,
								],
							}),
							status?.authHint
								? jsx.jsx("div", {
										className: "ac-meta",
										children: status.authHint,
									})
								: null,
							status?.executablePath
								? jsx.jsx("div", {
										className: "ac-meta",
										children: status.executablePath,
									})
								: null,
							connected && shownModels.length > 0
								? jsx.jsxs("div", {
										className: "ac-models",
										children: [
											...shownModels.map((model) =>
												jsx.jsx(
													"span",
													{ className: "ac-model", title: model.id, children: model.name },
													model.id,
												),
											),
											models.length > shownModels.length
												? jsx.jsx("span", {
														className: "ac-model",
														children: `+${models.length - shownModels.length} more`,
													})
												: null,
										],
									})
								: null,
							jsx.jsxs("div", {
								className: "ac-row",
								children: [
									status?.installed && !connected && !pending
										? jsx.jsx("button", {
												type: "button",
												className: "ac-btn primary",
												onClick: () => void startLogin(),
												disabled: busy !== "" || loading,
												children:
													busy === "start" ? "Starting…" : "Connect Google account",
											})
										: null,
									connected && !pending
										? jsx.jsx("button", {
												type: "button",
												className: "ac-btn",
												onClick: () => void startLogin(),
												disabled: busy !== "" || loading,
												children: busy === "start" ? "Starting…" : "Reconnect",
											})
										: null,
									jsx.jsx("button", {
										type: "button",
										className: "ac-btn",
										onClick: () => {
											setError("");
											void load(true);
										},
										disabled: loading || pending,
										children: loading ? "Refreshing…" : "Refresh",
									}),
								],
							}),
						],
					}),
					pending
						? jsx.jsxs("div", {
								className: "ac-card",
								children: [
									jsx.jsx("div", {
										className: "ac-name",
										children: "Finish connecting your Google account",
									}),
									login.status === "submitted"
										? jsx.jsx("div", {
												className: "ac-meta",
												children:
													"Waiting for Google to confirm the authorization…",
											})
										: login.url
											? jsx.jsxs("div", {
													className: "ac-field",
													children: [
														jsx.jsx("span", {
															className: "ac-label",
															children: "1. Open the Google sign-in page",
														}),
														jsx.jsx("a", {
															className: "ac-link",
															href: login.url,
															target: "_blank",
															rel: "noreferrer noopener",
															children: "Authorize with Google",
														}),
													],
												})
											: jsx.jsx("div", {
													className: "ac-meta",
													children: jsx.jsxs("span", {
														children: [
															jsx.jsx("span", { className: "ac-spinner" }),
															"Starting the Antigravity sign-in…",
														],
													}),
												}),
									login.status !== "submitted"
										? jsx.jsxs("div", {
												className: "ac-field",
												children: [
													jsx.jsx("span", {
														className: "ac-label",
														children:
															"2. Paste the authorization code or the final callback URL",
													}),
													jsx.jsx("input", {
														className: "ac-input",
														type: "text",
														autoComplete: "off",
														spellCheck: false,
														placeholder: "4/0A… or https://antigravity.google/oauth-callback?…",
														value: code,
														onChange: (event) => setCode(event.target.value),
														onKeyDown: (event) => {
															if (event.key === "Enter") void submitCode();
														},
													}),
												],
											})
										: null,
									jsx.jsxs("div", {
										className: "ac-row",
										children: [
											login.status !== "submitted"
												? jsx.jsx("button", {
														type: "button",
														className: "ac-btn primary",
														onClick: () => void submitCode(),
														disabled: busy !== "" || !code.trim(),
														children:
															busy === "code" ? "Submitting…" : "Finish connection",
													})
												: null,
											jsx.jsx("button", {
												type: "button",
												className: "ac-btn danger",
												onClick: () => void cancelLogin(),
												disabled: busy === "cancel",
												children: "Cancel",
											}),
										],
									}),
								],
							})
						: null,
					jsx.jsx("p", {
						className: "ac-note",
						children:
							"Google models run through the Antigravity CLI in the session workspace. That CLI keeps its own tools and permissions; DeepSeek Harness tools are not forwarded to it. The connector_* tools remain available for explicit delegation.",
					}),
				],
			});
		}
		//#endregion

		//#region plugin body
		const inject = ["slots"];
		function apply(ctx) {
			ctx.slots.inject("settings.section", () =>
				ctx.slots.register(
					{
						name: "settings.section",
						id: "google-antigravity",
						order: 12,
						label: "Google",
					},
					GoogleSettingsSection,
				),
			);
		}
		//#endregion

		exports.apply = apply;
		exports.inject = inject;
		return module.exports;
	},
});
