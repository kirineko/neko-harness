import type { Watchable } from "@earendil-works/chord/watch";
import {
	CURSOR_MARKER,
	Input,
	matchesKey,
	renderFakeCursor,
	truncateToWidth,
	visibleWidth,
	wrapTextWithAnsi,
} from "@earendil-works/pi-tui";
import {
	NETWORK_PROXY_LIMITS,
	type NetworkProxyInputProblem,
	type NetworkProxyMode,
	type NetworkProxyPassword,
	type ProxyErrorCode,
	type ProxyUrlProblem,
	validateCustomInput,
} from "@neko-harness/core/network-proxy-mode";
import {
	type NekoNetworkProxyInput,
	type NekoNetworkProxyState,
	safeValue,
	subscribeState,
} from "@neko-harness/gateway";
import type { PickerDetail, PickerPanel } from "./components/picker.ts";
import { shortcutHints } from "./components/shortcut-hints.ts";
import { formatDateTime } from "./i18n/format.ts";
import { type PlainKey, t } from "./i18n/index.ts";
import { plainLine } from "./plain-text.ts";
import { theme } from "./theme/index.ts";

export type NetworkClient = {
	readonly networkProxy: {
		readonly snapshot: Watchable<NekoNetworkProxyState>;
		set(input: NekoNetworkProxyInput): Promise<unknown>;
		reset(input: Record<string, never>): Promise<unknown>;
		test(input: Record<string, never>): Promise<unknown>;
	};
};

export type NetworkNotify = (message: string, level?: "info" | "warning" | "error") => void;

const MODE_TEXT: Record<NetworkProxyMode, { label: PlainKey; description: PlainKey }> = {
	system: { label: "network.mode.system.label", description: "network.mode.system.description" },
	direct: { label: "network.mode.direct.label", description: "network.mode.direct.description" },
	custom: { label: "network.mode.custom.label", description: "network.mode.custom.description" },
};

const MODE_SOURCE: Record<NekoNetworkProxyState["modeSource"], PlainKey> = {
	default: "network.modeSource.default",
	saved: "network.modeSource.saved",
};

const PROXY_SOURCE: Record<NekoNetworkProxyState["effective"]["source"], PlainKey> = {
	environment: "network.source.environment",
	system: "network.source.system",
	saved: "network.source.saved",
	none: "network.source.none",
};

const ERROR_CODE: Record<ProxyErrorCode, PlainKey> = {
	"connection-refused": "network.errorCode.connection-refused",
	timeout: "network.errorCode.timeout",
	dns: "network.errorCode.dns",
	tls: "network.errorCode.tls",
	"proxy-auth": "network.errorCode.proxy-auth",
	"proxy-unreachable": "network.errorCode.proxy-unreachable",
	unknown: "network.errorCode.unknown",
};

const URL_PROBLEM: Record<ProxyUrlProblem, PlainKey> = {
	empty: "network.error.url.empty",
	invalid: "network.error.url.invalid",
	protocol: "network.error.url.protocol",
	credentials: "network.error.url.credentials",
	path: "network.error.url.path",
};

/** Bypass entries listed in the status block; the rest is only counted. */
const BYPASS_PREVIEW = 6;

type Field = "url" | "username" | "password" | "bypass";

const FIELDS: readonly Field[] = ["url", "username", "password", "bypass"];

const FIELD_LIMIT: Record<Field, number> = {
	url: NETWORK_PROXY_LIMITS.urlChars,
	username: NETWORK_PROXY_LIMITS.usernameChars,
	password: NETWORK_PROXY_LIMITS.passwordChars,
	bypass: NETWORK_PROXY_LIMITS.bypassEntries * (NETWORK_PROXY_LIMITS.bypassEntryChars + 1),
};

function fieldOf(problem: NetworkProxyInputProblem): Field {
	switch (problem.code) {
		case "url":
		case "custom-required":
			return "url";
		case "username":
			return "username";
		case "password":
			return "password";
		case "bypass":
		case "bypass-count":
			return "bypass";
	}
}

function problemText(problem: NetworkProxyInputProblem): string {
	switch (problem.code) {
		case "url":
			return t(URL_PROBLEM[problem.detail]);
		case "custom-required":
			return t(URL_PROBLEM.empty);
		case "username":
			return t("network.error.username");
		case "password":
			return t("network.error.password");
		case "bypass":
			return t("network.error.bypass", { entry: plainLine(problem.detail, 60) });
		case "bypass-count":
			return t("network.error.bypassCount", { max: NETWORK_PROXY_LIMITS.bypassEntries });
	}
}

/** The gateway's error codes are English prefixes; the panel shows its own wording. */
function failureText(error: unknown): string {
	const message = error instanceof Error ? error.message : "";
	if (message.includes("NETWORK_PROXY_STORAGE")) return t("network.storageFailed");
	if (message.includes("NETWORK_PROXY_INVALID")) return t("network.rejected");
	return t("network.saveFailed");
}

const pad = (text: string, width: number) => `${text}${" ".repeat(Math.max(0, width - visibleWidth(text)))}`;

/**
 * The custom proxy form. The saved password is never filled in: an empty password field keeps it, typing replaces it
 * and Ctrl+R clears it. Inputs stay as typed when validation or saving fails.
 */
class NetworkFormDetail implements PickerDetail {
	hideCount = true;
	readonly #inputs: Record<Field, Input>;
	readonly #panel: PickerPanel;
	readonly #client: NetworkClient;
	readonly #notify: NetworkNotify;
	#field: Field = "url";
	#clearPassword = false;
	#error: string | undefined;
	#busy = false;
	#closed = false;

	constructor(
		panel: PickerPanel,
		client: NetworkClient,
		notify: NetworkNotify,
		saved: NekoNetworkProxyState["custom"],
	) {
		this.#panel = panel;
		this.#client = client;
		this.#notify = notify;
		this.#inputs = {
			url: new Input({ prompt: "", placeholder: t("network.form.urlPlaceholder") }),
			username: new Input({ prompt: "" }),
			password: new Input({ prompt: "" }),
			bypass: new Input({ prompt: "", placeholder: t("network.form.bypassPlaceholder") }),
		};
		this.#inputs.url.setValue(saved?.url ?? "");
		this.#inputs.username.setValue(saved?.username ?? "");
		this.#inputs.bypass.setValue((saved?.bypass ?? []).join(", "));
	}

	get #hasSavedPassword(): boolean {
		return safeValue(this.#client.networkProxy.snapshot)?.custom?.hasPassword === true;
	}

	get help(): string {
		const hints: [string, string][] = [
			["Enter", t("action.save")],
			["Tab", t("network.action.nextField")],
		];
		if (this.#hasSavedPassword) hints.push(["Ctrl+R", t("network.action.clearPassword")]);
		hints.push(["Esc", t("action.back")]);
		return shortcutHints(...hints);
	}

	close(): void {
		this.#closed = true;
		this.#inputs.password.setValue("");
	}

	#move(delta: 1 | -1): void {
		const index = FIELDS.indexOf(this.#field);
		this.#field = FIELDS[(index + delta + FIELDS.length) % FIELDS.length] ?? "url";
	}

	handleKey(data: string): boolean {
		if (this.#busy) return true;
		if (matchesKey(data, "enter")) {
			void this.#save();
			return true;
		}
		if (matchesKey(data, "tab") || matchesKey(data, "down")) {
			this.#move(1);
			return true;
		}
		if (matchesKey(data, "shift+tab") || matchesKey(data, "up")) {
			this.#move(-1);
			return true;
		}
		if (matchesKey(data, "ctrl+r")) {
			if (this.#hasSavedPassword) {
				this.#clearPassword = !this.#clearPassword;
				if (this.#clearPassword) this.#inputs.password.setValue("");
			}
			return true;
		}
		const input = this.#inputs[this.#field];
		const before = input.getValue();
		input.handleInput(data);
		if (input.getValue().length > FIELD_LIMIT[this.#field])
			input.setValue(input.getValue().slice(0, FIELD_LIMIT[this.#field]));
		if (input.getValue() !== before) {
			this.#error = undefined;
			if (this.#field === "password" && input.getValue() !== "") this.#clearPassword = false;
		}
		return true;
	}

	async #save(): Promise<void> {
		const state = safeValue(this.#client.networkProxy.snapshot);
		if (!state) {
			this.#error = t("network.unavailable");
			return;
		}
		const typed = this.#inputs.password.getValue();
		const password: NetworkProxyPassword =
			typed !== ""
				? { kind: "set", value: typed }
				: this.#clearPassword && state.custom?.hasPassword
					? { kind: "clear" }
					: { kind: "keep" };
		const username = this.#inputs.username.getValue();
		const checked = validateCustomInput({
			url: this.#inputs.url.getValue(),
			...(username.trim() === "" ? {} : { username }),
			password,
			bypass: this.#inputs.bypass
				.getValue()
				.split(/[\s,]+/)
				.filter((token) => token !== ""),
		});
		if (!checked.ok) {
			this.#field = fieldOf(checked.problem);
			this.#error = problemText(checked.problem);
			return;
		}
		const { url, username: name, bypass } = checked.value;
		this.#busy = true;
		this.#error = undefined;
		this.#panel.changed();
		try {
			await this.#client.networkProxy.set({
				mode: "custom",
				custom: { url: url.url, ...(name === undefined ? {} : { username: name }), password, bypass: [...bypass] },
			});
			this.#notify(t("network.saved"));
			if (!this.#closed) this.#panel.popDetail();
		} catch (error) {
			if (!this.#closed) this.#error = failureText(error);
		} finally {
			this.#busy = false;
			this.#panel.changed();
		}
	}

	#passwordValue(active: boolean): string {
		const length = this.#inputs.password.getValue().length;
		const cursor = active ? `${CURSOR_MARKER}${renderFakeCursor(" ")}` : "";
		if (length > 0) return `********${cursor} ${theme.dim(t("network.form.passwordLength", { count: length }))}`;
		const hint = this.#clearPassword
			? theme.warning(t("network.form.passwordClearPending"))
			: theme.dim(this.#hasSavedPassword ? t("network.form.passwordSaved") : t("network.form.passwordNone"));
		return `${cursor}${active ? " " : ""}${hint}`;
	}

	#fieldHint(): string {
		switch (this.#field) {
			case "url":
				return t("network.form.urlHint");
			case "username":
				return t("network.form.usernameHint");
			case "password":
				return t("network.form.passwordHint");
			case "bypass":
				return t("network.form.bypassHint");
		}
	}

	lines(width: number, height: number): readonly string[] {
		const labels: Record<Field, string> = {
			url: t("network.form.url"),
			username: t("network.form.username"),
			password: t("network.form.password"),
			bypass: t("network.form.bypass"),
		};
		const labelWidth = Math.max(...FIELDS.map((field) => visibleWidth(labels[field])));
		const valueWidth = Math.max(1, width - 2 - labelWidth - 2);
		const rows = FIELDS.map((field) => {
			const active = this.#field === field;
			const input = this.#inputs[field];
			input.focused = active;
			const value =
				field === "password"
					? this.#passwordValue(active)
					: active
						? (input.render(valueWidth)[0] ?? "")
						: input.getValue() === ""
							? theme.dim(
									truncateToWidth(
										field === "url"
											? t("network.form.urlPlaceholder")
											: field === "bypass"
												? t("network.form.bypassPlaceholder")
												: "",
										valueWidth,
										"…",
									),
								)
							: truncateToWidth(input.getValue(), valueWidth, "…");
			const label = pad(labels[field], labelWidth);
			return `${active ? theme.accent("❯ ") : "  "}${active ? theme.accent(label) : label}  ${value}`;
		});
		const error = this.#error ? wrapTextWithAnsi(theme.error(this.#error), width) : [];
		const status = this.#busy ? [theme.dim(t("network.form.saving"))] : [];
		const hint = wrapTextWithAnsi(theme.dim(this.#fieldHint()), width);
		const title = theme.accent(t("network.form.title"));
		let out = [title, ...rows, ...error, ...status, ...hint];
		if (out.length > height) out = [...rows, ...error, ...status, ...hint];
		if (out.length > height) out = [...rows, ...error, ...status];
		return out.slice(0, height);
	}
}

type Action = "system" | "direct" | "custom" | "edit" | "test" | "reset";

const ACTIONS: readonly Action[] = ["system", "direct", "custom", "edit", "test", "reset"];

const isMode = (action: Action): action is NetworkProxyMode =>
	action === "system" || action === "direct" || action === "custom";

/** The /network panel body: status block, the actions and the last connectivity test, in one scrolling view. */
class NetworkDetail implements PickerDetail {
	backCloses = true;
	readonly #panel: PickerPanel;
	readonly #client: NetworkClient;
	readonly #notify: NetworkNotify;
	#index = 0;
	#offset = 0;
	#manual = false;
	#busy = false;
	#confirmReset = false;

	constructor(panel: PickerPanel, client: NetworkClient, notify: NetworkNotify) {
		this.#panel = panel;
		this.#client = client;
		this.#notify = notify;
	}

	#state(): NekoNetworkProxyState | undefined {
		return safeValue(this.#client.networkProxy.snapshot);
	}

	get help(): string {
		return shortcutHints(["↑↓", t("action.select")], ["Enter", t("network.action.apply")], ["Esc", t("action.close")]);
	}

	scroll(delta: number): void {
		this.#manual = true;
		this.#offset = Math.max(0, this.#offset + delta);
	}

	handleKey(data: string): boolean {
		if (this.#busy) return true;
		const confirming = this.#confirmReset;
		this.#confirmReset = false;
		if (matchesKey(data, "up") || matchesKey(data, "down")) {
			this.#manual = false;
			this.#index = Math.max(0, Math.min(ACTIONS.length - 1, this.#index + (matchesKey(data, "up") ? -1 : 1)));
			return true;
		}
		if (matchesKey(data, "pageUp") || matchesKey(data, "pageDown")) {
			this.scroll(matchesKey(data, "pageUp") ? -8 : 8);
			return true;
		}
		if (!matchesKey(data, "enter")) return false;
		const state = this.#state();
		const action = ACTIONS[this.#index];
		if (!state || action === undefined) return true;
		this.#manual = false;
		this.#activate(action, state, confirming);
		return true;
	}

	#activate(action: Action, state: NekoNetworkProxyState, confirmed: boolean): void {
		switch (action) {
			case "system":
			case "direct":
				if (state.mode !== action) this.#run(() => this.#client.networkProxy.set({ mode: action }), t("network.saved"));
				return;
			case "custom":
				if (state.mode !== "custom" && state.custom)
					this.#run(() => this.#client.networkProxy.set({ mode: "custom" }), t("network.saved"));
				else this.#openForm(state);
				return;
			case "edit":
				this.#openForm(state);
				return;
			case "test":
				if (state.test.state !== "running")
					this.#run(() => this.#client.networkProxy.test({}), undefined, t("network.test.failed"));
				return;
			case "reset":
				if (confirmed) this.#run(() => this.#client.networkProxy.reset({}), t("network.restored"));
				else this.#confirmReset = true;
				return;
		}
	}

	#openForm(state: NekoNetworkProxyState): void {
		this.#panel.showDetail(new NetworkFormDetail(this.#panel, this.#client, this.#notify, state.custom));
	}

	#run(work: () => Promise<unknown>, success?: string, failure?: string): void {
		this.#busy = true;
		this.#panel.changed();
		void work()
			.then(
				() => {
					if (success !== undefined) this.#notify(success);
				},
				(error) => this.#notify(failure ?? failureText(error), "error"),
			)
			.finally(() => {
				this.#busy = false;
				this.#panel.changed();
			});
	}

	#statusRows(state: NekoNetworkProxyState): string[] {
		const { effective } = state;
		const rows: [string, string][] = [
			[t("network.status.mode"), `${t(MODE_TEXT[state.mode].label)} · ${t(MODE_SOURCE[state.modeSource])}`],
			[
				t("network.status.route"),
				effective.route === "proxy"
					? `${t("network.route.proxy")} · ${plainLine(effective.proxyUrl ?? "")}`
					: t("network.route.direct"),
			],
			[t("network.status.source"), t(PROXY_SOURCE[effective.source])],
		];
		if (effective.httpProxyUrl !== undefined)
			rows.push([t("network.status.httpProxy"), plainLine(effective.httpProxyUrl)]);
		if (state.custom) {
			const parts = [plainLine(state.custom.url)];
			if (state.custom.username !== undefined)
				parts.push(t("network.status.customAccount", { username: plainLine(state.custom.username, 60) }));
			if (state.custom.hasPassword) parts.push(t("network.status.customPassword"));
			rows.push([t("network.status.custom"), parts.join(" · ")]);
		}
		const entries = effective.bypass.map((item) => plainLine(item.entry, 60));
		rows.push([
			t("network.status.bypass"),
			entries.length === 0
				? t("network.status.bypassEmpty")
				: t("network.status.bypassValue", {
						count: entries.length,
						entries: `${entries.slice(0, BYPASS_PREVIEW).join(", ")}${entries.length > BYPASS_PREVIEW ? " …" : ""}`,
					}),
		]);
		const labelWidth = Math.max(...rows.map(([label]) => visibleWidth(label)));
		return rows.map(([label, value]) => `${theme.dim(pad(label, labelWidth))}  ${value}`);
	}

	#actionRow(action: Action, state: NekoNetworkProxyState): string {
		const selected = ACTIONS[this.#index] === action;
		const mark = isMode(action) ? (state.mode === action ? "●" : "○") : " ";
		let label: string;
		if (isMode(action)) {
			label = t(MODE_TEXT[action].label);
			if (action === "custom" && state.custom) label += `  ${plainLine(state.custom.url)}`;
		} else if (action === "edit") label = t("network.action.edit");
		else if (action === "test")
			label = state.test.state === "running" ? t("network.test.running") : t("network.action.test");
		else label = this.#confirmReset ? t("network.action.resetConfirm") : t("network.action.reset");
		return selected ? `❯ ${mark} ${label}` : `  ${mark} ${label}`;
	}

	#description(action: Action): string {
		if (isMode(action)) return t(MODE_TEXT[action].description);
		if (action === "edit") return t("network.action.editDescription");
		if (action === "test") return t("network.action.testDescription");
		return t("network.action.resetDescription");
	}

	#testRows(state: NekoNetworkProxyState): string[] {
		const { test } = state;
		const rows = [theme.accent(t("network.test.title"))];
		if (test.state === "running") return [...rows, t("network.test.running")];
		if (test.results.length === 0)
			return [...rows, theme.dim(test.state === "idle" ? t("network.test.intro") : t("network.test.empty"))];
		for (const result of test.results) {
			const via = t(result.via === "proxy" ? "network.route.proxy" : "network.route.direct");
			const outcome = result.ok
				? theme.ok(
						result.status === undefined
							? t("network.test.reachable")
							: `${t("network.test.reachable")} · ${t("network.test.status", { status: result.status })}`,
					)
				: theme.error(
						result.error === undefined
							? t("network.test.unreachable")
							: `${t("network.test.unreachable")} · ${t(ERROR_CODE[result.error])}`,
					);
			rows.push(
				`${plainLine(result.host, 80)}  ${via}  ${outcome}  ${theme.dim(t("network.test.ms", { ms: Math.round(result.ms) }))}`,
			);
		}
		if (test.at !== undefined) rows.push(theme.dim(t("network.test.at", { time: formatDateTime(test.at) })));
		return rows;
	}

	lines(width: number, height: number): readonly string[] {
		const state = this.#state();
		if (!state) return [t("common.loading"), ...wrapTextWithAnsi(theme.dim(t("network.unavailable")), width)];
		const out: string[] = [];
		const push = (text: string) => out.push(...wrapTextWithAnsi(text, width));
		push(theme.accent(t("network.section.status")));
		for (const row of this.#statusRows(state)) push(row);
		if (state.effective.unsupported !== undefined)
			push(
				theme.warning(
					t(state.effective.unsupported === "pac" ? "network.unsupported.pac" : "network.unsupported.socks"),
				),
			);
		if (state.effective.credentialsUnavailable === true) push(theme.warning(t("network.credentialsUnavailable")));
		if (state.lastProxyError)
			push(
				theme.error(
					`${t("network.status.lastError")}: ${t(ERROR_CODE[state.lastProxyError.code])} · ${plainLine(state.lastProxyError.host, 80)} · ${formatDateTime(state.lastProxyError.at)}`,
				),
			);
		out.push("");
		push(theme.accent(t("network.section.mode")));
		let selectedLine = out.length;
		for (const [index, action] of ACTIONS.entries()) {
			const row = truncateToWidth(this.#actionRow(action, state), width, "…");
			if (index === this.#index) selectedLine = out.length;
			out.push(index === this.#index ? theme.selection(row) : row);
		}
		const description = wrapTextWithAnsi(theme.dim(this.#description(ACTIONS[this.#index] ?? "system")), width);
		out.push(...description, "");
		for (const row of this.#testRows(state)) push(row);

		const max = Math.max(0, out.length - height);
		if (!this.#manual) {
			const bottom = selectedLine + description.length;
			if (selectedLine < this.#offset) this.#offset = selectedLine;
			else if (bottom >= this.#offset + height) this.#offset = bottom - height + 1;
		}
		this.#offset = Math.min(max, Math.max(0, this.#offset));
		return out.slice(this.#offset, this.#offset + height);
	}
}

/** Opens the /network panel and keeps it in sync with the gateway; the returned function stops the sync. */
export function openNetworkPanel(panel: PickerPanel, client: NetworkClient, notify: NetworkNotify): () => void {
	const stop = subscribeState(client.networkProxy.snapshot, () => panel.changed());
	void panel.show(
		t("network.title"),
		async () => [],
		async () => {},
	);
	panel.showDetail(new NetworkDetail(panel, client, notify));
	return stop;
}
