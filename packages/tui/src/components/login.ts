import {
	type Component,
	CURSOR_MARKER,
	Input,
	isKeyRelease,
	matchesKey,
	renderFakeCursor,
	truncateToWidth,
	visibleWidth,
	wrapTextWithAnsi,
} from "@earendil-works/pi-tui";
import {
	CREDENTIAL_PROVIDERS,
	type CredentialProviderSpec,
	isModelProvider,
	LOCKED_PROVIDERS,
} from "@neko-harness/core";
import type { NekoCredentialState, NekoCustomProvidersState } from "@neko-harness/gateway";
import { type LoginClient, type LoginStep, startModelLogin } from "@neko-harness/gateway/client-session";
import type { ClipboardWriteResult } from "../clipboard-write.ts";
import { t } from "../i18n/index.ts";
import { plainLine } from "../plain-text.ts";
import { type QuotaView, quotaDetails } from "../quota-ui.ts";
import { style, theme } from "../theme/index.ts";
import { shortcutHints } from "./shortcut-hints.ts";

const AUTO_CLOSE_MS = 800;
const newFilter = () => new Input({ prompt: "❯ ", placeholder: t("common.filterPlaceholder") });

type CredentialStatus = NekoCredentialState["statuses"][string];
type Group = "model" | "custom" | "search";

type LoginSpec = {
	id: string;
	name: string;
	envVar: string;
	signupUrl: string;
	kind: CredentialProviderSpec["kind"];
	keyless?: boolean;
	customKeyless?: boolean;
};

/** One list row; DeepSeek has two (model and web search) that share a single credential. */
type Row = { spec: LoginSpec; group: Group };
type Entry = { header: string } | { row: Row };

const isLocked = (id: string) => (LOCKED_PROVIDERS as readonly string[]).includes(id);
const SEARCH_ALIASES = ["deepseek"];

const listRows = (custom: NekoCustomProvidersState | undefined): Row[] => {
	const modelRows: Row[] = CREDENTIAL_PROVIDERS.filter((spec) => spec.kind === "model").map((spec) => ({
		spec,
		group: "model",
	}));
	const customRows: Row[] = (custom?.providers ?? []).map((entry) => ({
		spec: {
			id: entry.id,
			name: plainLine(entry.name),
			envVar: plainLine(entry.apiKeyEnv ?? ""),
			signupUrl: plainLine(entry.baseUrl),
			kind: "model",
			customKeyless: entry.auth === "none",
		},
		group: "custom",
	}));
	const searchRows: Row[] = CREDENTIAL_PROVIDERS.filter((spec) => spec.kind === "search").map((spec) => ({
		spec,
		group: "search",
	}));
	for (const id of SEARCH_ALIASES) {
		const spec = CREDENTIAL_PROVIDERS.find((item) => item.id === id);
		if (spec) searchRows.push({ spec, group: "search" });
	}
	return [...modelRows, ...customRows, ...searchRows];
};

const compact = (value: string) => value.toLowerCase().replace(/\s+/g, "");

/**
 * Two levels: a filterable provider list, then the masked key input of one provider.
 * Key input is never rendered; replacing it also discards its undo/kill buffers.
 */
export class LoginPanel implements Component {
	height = 10;
	focused = false;
	open = false;
	#level: "list" | "key" = "list";
	#filter = newFilter();
	#index = 0;
	#inputs = new Map<string, Input>();
	#state: NekoCredentialState | undefined;
	#custom: NekoCustomProvidersState | undefined;
	#provider = "deepseek";
	#group: Group = "model";
	#message = "";
	#busy = false;
	#confirmingRemove = false;
	#generation = 0;
	#closeTimer: ReturnType<typeof setTimeout> | undefined;
	#unsubscribe: (() => void) | undefined;
	#unsubscribeCustom: (() => void) | undefined;
	readonly #changed: () => void;
	readonly #closed: () => void;
	readonly #save: (provider: string, key: string) => Promise<void>;
	readonly #remove: (provider: string) => Promise<void>;
	readonly #toggle: (provider: string, enabled: boolean) => Promise<void>;
	readonly #autoCloseMs: number;
	readonly #client?: () => LoginClient;
	readonly #copy?: (url: string) => Promise<ClipboardWriteResult>;
	#flow?: ReturnType<typeof startModelLogin>;
	#step?: LoginStep;
	#urlOffset = 0;
	#detailsOffset = 0;
	readonly #quota?: QuotaView;
	#callback = new Input();

	constructor(options: {
		client?: () => LoginClient;
		quota?: QuotaView;
		copy?: (url: string) => Promise<ClipboardWriteResult>;
		changed: () => void;
		closed: () => void;
		save: (provider: string, key: string) => Promise<void>;
		remove: (provider: string) => Promise<void>;
		/** 切换模型 provider 启用状态；DeepSeek 在面板内本地拒绝，不会调用。 */
		toggle: (provider: string, enabled: boolean) => Promise<void>;
		/** 成功后自动关闭延迟；测试可注入小值。 */
		autoCloseMs?: number;
	}) {
		this.#client = options.client;
		this.#quota = options.quota;
		this.#copy = options.copy;
		this.#changed = options.changed;
		this.#closed = options.closed;
		this.#save = options.save;
		this.#remove = options.remove;
		this.#toggle = options.toggle;
		this.#autoCloseMs = options.autoCloseMs ?? AUTO_CLOSE_MS;
	}

	/** `initial` opens that provider's key input directly (used by /search); Esc then returns to its list group. */
	show(
		state: NekoCredentialState | undefined,
		subscribe: (fn: (state: NekoCredentialState) => void) => () => void,
		initial?: { provider: string; group: Group },
		custom?: {
			state: NekoCustomProvidersState | undefined;
			subscribe: (fn: (state: NekoCustomProvidersState) => void) => () => void;
		},
	) {
		this.#cancelLogin();
		this.#generation++;
		this.#clearCloseTimer();
		this.open = true;
		this.#level = "list";
		this.#busy = false;
		this.#confirmingRemove = false;
		this.#message = "";
		this.#inputs.clear();
		this.#filter = newFilter();
		this.#index = 0;
		this.#provider = "deepseek";
		this.#group = "model";
		this.#state = state;
		this.#custom = custom?.state;
		this.#detailsOffset = 0;
		if (initial) {
			this.#provider = initial.provider;
			this.#group = initial.group;
			this.#level = "key";
		}
		this.#unsubscribe?.();
		this.#unsubscribe = subscribe((value) => {
			if (this.open) {
				this.#state = value;
				this.#changed();
			}
		});
		this.#unsubscribeCustom?.();
		this.#unsubscribeCustom = custom?.subscribe((value) => {
			if (!this.open) return;
			const current = this.#visible()[this.#index];
			this.#custom = value;
			if (this.#level === "key" && this.#group === "custom") {
				const stillExists = listRows(this.#custom).some(
					(row) => row.group === "custom" && row.spec.id === this.#provider,
				);
				if (!stillExists) {
					this.#level = "list";
					this.#confirmingRemove = false;
					this.#message = t("login.customRemoved", { id: plainLine(this.#provider) });
				}
			}
			const nextItems = this.#visible();
			if (current) {
				const kept = nextItems.findIndex((row) => row.spec.id === current.spec.id && row.group === current.group);
				this.#index = kept >= 0 ? kept : Math.max(0, Math.min(this.#index, nextItems.length - 1));
			} else {
				this.#index = Math.max(0, Math.min(this.#index, nextItems.length - 1));
			}
			this.#changed();
		});
		this.#changed();
		if (initial) this.#quota?.request(this.#quotaProvider);
	}

	get #quotaProvider() {
		return this.#group === "model" && this.#client && this.#status?.mode === "oauth" && this.#status.oauthConfigured
			? this.#provider
			: undefined;
	}

	close() {
		this.#cancelLogin();
		this.#generation++;
		this.#clearCloseTimer();
		this.open = false;
		this.#confirmingRemove = false;
		this.#inputs.clear();
		this.#filter = newFilter();
		this.#unsubscribe?.();
		this.#unsubscribe = undefined;
		this.#unsubscribeCustom?.();
		this.#unsubscribeCustom = undefined;
		this.#closed();
		this.#changed();
	}

	invalidate() {}

	get #input(): Input {
		let input = this.#inputs.get(this.#provider);
		if (!input) {
			input = new Input();
			this.#inputs.set(this.#provider, input);
		}
		return input;
	}

	get #status(): CredentialStatus | undefined {
		return this.#state?.statuses[this.#provider];
	}

	#visible(): Row[] {
		const query = compact(this.#filter.getValue());
		const all = listRows(this.#custom);
		if (query === "") return all;
		return all.filter(({ spec }) => compact(`${spec.name} ${spec.id} ${spec.envVar}`).includes(query));
	}

	#isEnabled(spec: LoginSpec): boolean {
		return isLocked(spec.id) || this.#state?.statuses[spec.id]?.enabled === true;
	}

	handleInput(data: string) {
		if (isKeyRelease(data)) return;
		if (matchesKey(data, "ctrl+c")) {
			this.close();
			return;
		}
		if (this.#level === "list") this.#handleList(data);
		else this.#handleKey(data);
		this.#changed();
	}

	#handleList(data: string) {
		if (matchesKey(data, "escape")) {
			this.close();
			return;
		}
		if (this.#busy) return;
		const items = this.#visible();
		if (matchesKey(data, "up") || matchesKey(data, "down")) {
			const delta = matchesKey(data, "up") ? -1 : 1;
			this.#index = Math.max(0, Math.min(items.length - 1, this.#index + delta));
			this.#message = "";
		} else if (matchesKey(data, "space")) {
			const row = items[this.#index];
			if (row) void this.#toggleEnabled(row);
		} else if (matchesKey(data, "enter")) {
			const row = items[this.#index];
			if (!row) return;
			if (row.spec.customKeyless) {
				this.#message = t("login.customNoKey", { name: row.spec.name });
				return;
			}
			this.#provider = row.spec.id;
			this.#group = row.group;
			this.#level = "key";
			this.#detailsOffset = 0;
			this.#quota?.request(this.#quotaProvider);
			this.#message = "";
		} else {
			const before = this.#filter.getValue();
			this.#filter.handleInput(data);
			if (this.#filter.getValue() !== before) {
				this.#index = 0;
				this.#message = "";
			}
		}
	}

	#cancelLogin() {
		this.#flow?.cancel();
		this.#flow = undefined;
		this.#step = undefined;
		this.#urlOffset = 0;
		this.#callback = new Input();
		this.#message = "";
	}

	#startLogin(client: LoginClient) {
		// A saved key schedules an auto-close; the flow started after it must not be cancelled by that timer.
		this.#clearCloseTimer();
		this.#message = "";
		this.#confirmingRemove = false;
		this.#step = { phase: "waiting", flowId: "" };
		this.#flow = startModelLogin(client, this.#provider, (step) => {
			if (step.phase !== "waiting") {
				this.#cancelLogin();
				this.#message = t(`modelLogin.${step.phase}`);
			} else this.#step = step;
			this.#changed();
		});
	}

	async #selectAuth(action: "key" | "oauth" | "logout") {
		this.#clearCloseTimer();
		const generation = this.#generation;
		this.#busy = true;
		this.#message = "";
		this.#confirmingRemove = false;
		try {
			await this.#client?.().selectAuth({ provider: this.#provider, action });
			if (generation === this.#generation && action === "oauth") this.#quota?.request(this.#quotaProvider);
		} catch {
			if (generation === this.#generation) this.#message = t("modelLogin.switch");
		} finally {
			if (generation === this.#generation) {
				this.#busy = false;
				this.#changed();
			}
		}
	}

	#handleKey(data: string) {
		if (this.#step) {
			const url = this.#step.url;
			if (matchesKey(data, "escape")) this.#cancelLogin();
			else if (url && matchesKey(data, "down")) this.#urlOffset++;
			else if (url && matchesKey(data, "up")) this.#urlOffset = Math.max(0, this.#urlOffset - 1);
			else if (matchesKey(data, "ctrl+y") && url && this.#copy) {
				const flow = this.#flow;
				void this.#copy(url)
					.then(
						(result) => (result.osc52Sent ? t("modelLogin.osc52") : t("modelLogin.copied")),
						() => t("modelLogin.copyFailed"),
					)
					.then((message) => {
						if (this.#flow === flow) {
							this.#message = message;
							this.#changed();
						}
					});
			} else if (this.#step.manual) {
				if (matchesKey(data, "enter")) {
					const value = this.#callback.getValue().trim();
					if (value) this.#flow?.answer(value);
					this.#callback = new Input();
				} else this.#callback.handleInput(data);
			}
			return;
		}
		if (!this.#busy && this.#client && this.#status?.mode) {
			if (!this.#confirmingRemove && this.#quota?.entry(this.#quotaProvider)) {
				if (matchesKey(data, "ctrl+g")) {
					this.#quota.request(this.#provider, true);
					return;
				}
				if (matchesKey(data, "up") || matchesKey(data, "down")) {
					this.#detailsOffset = Math.max(0, this.#detailsOffset + (matchesKey(data, "down") ? 1 : -1));
					return;
				}
			}
			if (matchesKey(data, "ctrl+o")) {
				if (this.#status.loginPending) this.#message = t("modelLogin.other");
				else this.#startLogin(this.#client());
				return;
			}
			if (matchesKey(data, "ctrl+t")) {
				void this.#selectAuth(this.#status.mode === "key" ? "oauth" : "key");
				return;
			}
			if (matchesKey(data, "ctrl+x") && this.#status.oauthConfigured) {
				void this.#selectAuth("logout");
				return;
			}
		}
		if (matchesKey(data, "escape")) {
			// Saving, or a pending auto-close, means the panel is finished: Esc closes it instead of going back.
			if (this.#busy || this.#closeTimer !== undefined) this.close();
			else this.#backToList();
			return;
		}
		if (this.#busy) return;
		const confirming = this.#confirmingRemove;
		this.#confirmingRemove = false;
		if (confirming && !matchesKey(data, "ctrl+r")) this.#message = "";
		const input = this.#input;
		if (matchesKey(data, "enter")) void this.#apply(false);
		else if (matchesKey(data, "ctrl+r") && this.#status?.savedConfigured) {
			if (confirming) void this.#apply(true);
			else {
				this.#confirmingRemove = true;
				this.#message = t("login.pressAgain");
			}
		} else if (matchesKey(data, "tab")) this.#backToList();
		else {
			input.handleInput(data);
			if (input.getValue().length > 4096) input.setValue(input.getValue().slice(0, 4096));
		}
	}

	#backToList() {
		const index = this.#visible().findIndex((row) => row.spec.id === this.#provider && row.group === this.#group);
		if (index >= 0) this.#index = index;
		this.#level = "list";
		this.#confirmingRemove = false;
		this.#message = "";
	}

	async #toggleEnabled({ spec, group }: Row) {
		if (group === "search") {
			this.#message = isModelProvider(spec.id)
				? t("login.searchShared", { name: spec.name })
				: t("login.searchNoSwitch", { name: spec.name });
			return;
		}
		if (isLocked(spec.id)) {
			this.#message = t("login.alwaysEnabled", { name: spec.name });
			return;
		}
		if (group !== "custom" && !isModelProvider(spec.id)) return;
		const enable = !this.#isEnabled(spec);
		const generation = this.#generation;
		this.#busy = true;
		this.#message = enable ? t("login.enabling") : t("login.disabling");
		this.#changed();
		try {
			await this.#toggle(spec.id, enable);
			if (generation === this.#generation)
				this.#message = enable
					? spec.customKeyless
						? t("login.enabledNoKey", { name: spec.name })
						: t("login.enabled", { name: spec.name })
					: t("login.disabled", { name: spec.name });
		} catch (error) {
			if (generation === this.#generation)
				this.#message = error instanceof Error ? error.message : t("login.updateFailed");
		} finally {
			if (generation === this.#generation) {
				this.#busy = false;
				this.#changed();
			}
		}
	}

	#clearCloseTimer() {
		if (this.#closeTimer !== undefined) clearTimeout(this.#closeTimer);
		this.#closeTimer = undefined;
	}

	#scheduleAutoClose(generation: number) {
		this.#clearCloseTimer();
		this.#closeTimer = setTimeout(() => {
			this.#closeTimer = undefined;
			if (generation === this.#generation && this.open) this.close();
		}, this.#autoCloseMs);
	}

	async #apply(remove: boolean) {
		const key = this.#input.getValue().trim();
		if (!remove) {
			if (!key) {
				this.#message = t("login.enterKey");
				this.#changed();
				return;
			}
			if (Array.from(key).some((char) => char.charCodeAt(0) < 32)) {
				this.#message = t("login.keyControlChar");
				this.#changed();
				return;
			}
		}
		const generation = this.#generation;
		const provider = this.#provider;
		this.#busy = true;
		this.#message = remove ? t("login.removing") : t("login.saving");
		this.#changed();
		try {
			if (remove) await this.#remove(provider);
			else await this.#save(provider, key);
			if (generation === this.#generation) {
				this.#inputs.set(provider, new Input());
				this.#message = remove ? t("login.removed") : t("login.saved");
				this.#scheduleAutoClose(generation);
			}
		} catch (error) {
			if (generation === this.#generation)
				this.#message = error instanceof Error ? error.message : t("login.keyFailed");
		} finally {
			if (generation === this.#generation) {
				this.#busy = false;
				this.#changed();
			}
		}
	}

	#frame(rows: string[], help: string, width: number): string[] {
		const body = Math.max(0, this.height - 1);
		while (rows.length < body) rows.push("");
		return [...rows.slice(0, body), help].map((line) =>
			theme.panel(` ${truncateToWidth(line, Math.max(1, width - 2), "...", true)} `),
		);
	}

	render(width: number): readonly string[] {
		return this.#level === "list" ? this.#renderList(width) : this.#renderKey(width);
	}

	#renderList(width: number): string[] {
		const w = Math.max(1, width - 2);
		const items = this.#visible();
		this.#index = Math.max(0, Math.min(this.#index, items.length - 1));
		const selected = items[this.#index];
		const rows = [theme.accent(style.bold(t("login.title")))];
		if (this.height >= 4) {
			this.#filter.focused = this.focused;
			rows.push(...this.#filter.render(w).slice(0, 1));
		}
		const showStatus = this.height >= 6;
		const entries: Entry[] = [];
		let group: string | undefined;
		for (const row of items) {
			const next =
				row.group === "search"
					? t("login.groupSearch")
					: row.group === "custom"
						? t("login.groupCustom")
						: t("login.groupModel");
			if (next !== group) entries.push({ header: next });
			group = next;
			entries.push({ row });
		}
		const count = Math.max(1, this.height - rows.length - 1 - (showStatus ? 1 : 0));
		const at = entries.findIndex((entry) => "row" in entry && entry.row === selected);
		const start = Math.max(0, Math.min(at - Math.floor(count / 2), entries.length - count));
		for (const entry of entries.slice(start, start + count)) {
			if ("header" in entry) {
				rows.push(theme.dim(` ${entry.header}`));
				continue;
			}
			const { spec, group: rowGroup } = entry.row;
			const status = this.#state?.statuses[spec.id];
			const enabled = this.#isEnabled(spec);
			const modelRow = rowGroup === "model" || rowGroup === "custom";
			const mark = modelRow ? (enabled ? "[x]" : "[ ]") : "   ";
			const right = !status
				? t("login.statusLoading")
				: spec.customKeyless
					? t("login.rowNoKey")
					: !spec.envVar
						? status.source
						: t("login.rowStatus", {
								source: status.source,
								state: status.environmentConfigured ? t("login.envSet") : t("login.envUnset"),
							});
			const leftWidth = Math.max(1, w - 3 - visibleWidth(right));
			const left = truncateToWidth(
				`${mark} ${spec.name}${modelRow && isLocked(spec.id) ? t("login.alwaysOn") : ""}`,
				leftWidth,
				"...",
			);
			const label = `${left}${" ".repeat(Math.max(1, leftWidth - visibleWidth(left) + 1))}${right}`;
			if (entry.row === selected) rows.push(theme.selection(`❯ ${label}`));
			else rows.push(modelRow && !enabled ? theme.dim(`  ${label}`) : `  ${label}`);
		}
		if (items.length === 0) rows.push(t("login.noMatch"));
		if (showStatus) {
			while (rows.length < this.height - 2) rows.push("");
			const hint = selected
				? selected.group === "custom"
					? selected.spec.customKeyless
						? t("login.hintCustomNoKey")
						: selected.spec.envVar
							? t("login.hintCustomEnv", { env: selected.spec.envVar })
							: t("login.hintCustom")
					: selected.group === "search" && isModelProvider(selected.spec.id)
						? t("login.hintShared", { name: selected.spec.name, env: selected.spec.envVar })
						: t("login.hintEnv", { env: selected.spec.envVar })
				: "";
			rows.push(this.#message || (hint ? theme.dim(hint) : ""));
		}
		const help = this.#busy
			? shortcutHints(["Esc", t("action.close")])
			: shortcutHints(
					["↑↓", t("action.select")],
					["Space", t("action.toggle")],
					["Enter", t("action.key")],
					["Esc", t("action.close")],
				);
		return this.#frame(rows, help, width);
	}

	#renderKey(width: number): string[] {
		const state = this.#status;
		const allRows = listRows(this.#custom);
		const found =
			allRows.find((row) => row.spec.id === this.#provider && row.group === this.#group)?.spec ??
			allRows.find((row) => row.spec.id === this.#provider)?.spec;
		if (!found) {
			this.#level = "list";
			this.#confirmingRemove = false;
			this.#message = t("login.customRemoved", { id: plainLine(this.#provider) });
			return this.#renderList(width);
		}
		const spec = found;
		if (this.#step) {
			const step = this.#step;
			const rows = [`${spec.name} · ${t("modelLogin.wait")}`];
			if (step.code) rows.push(theme.accent(plainLine(step.code)));
			if (step.manual) rows.push(this.#callback.getValue() ? "******** ↵" : t("modelLogin.paste"));
			if (this.#message) rows.push(this.#message);
			if (step.url) {
				// Leave a scrollable line for the URL even when the terminal is short.
				const lines = wrapTextWithAnsi(plainLine(step.url, Infinity), Math.max(1, width - 2));
				if (rows.length >= this.height - 1) rows.shift();
				const count = Math.max(1, this.height - 1 - rows.length);
				this.#urlOffset = Math.min(this.#urlOffset, Math.max(0, lines.length - count));
				rows.push(...lines.slice(this.#urlOffset, this.#urlOffset + count));
			}
			return this.#frame(rows, t("modelLogin.copy"), width);
		}
		const source = state?.source === "keyless" ? t("login.sourceKeyless") : (state?.source ?? t("common.loading"));
		const keyLength = this.#input.getValue().length;
		// 与 Input 组件同一习语：聚焦时发射零宽硬件光标标记 + fake cursor（无硬件光标时解析为反色块）。
		// 光标恒在固定星号之后，位置不随密钥长度变化；失焦时不渲染光标。
		const marker = this.focused ? CURSOR_MARKER : "";
		const keyLabel = t("login.keyLabel");
		const paste = [...t("login.pasteKey")];
		const keyRow =
			keyLength > 0
				? `${keyLabel}********${marker}${this.focused ? renderFakeCursor(" ") : ""} ${t("login.keyLength", { count: keyLength })}`
				: `${keyLabel}${marker}${this.focused ? `${renderFakeCursor(paste[0] ?? " ")}${paste.slice(1).join("")}` : paste.join("")}`;
		const tag =
			this.#group === "search"
				? isModelProvider(spec.id)
					? t("login.tagSearchShared")
					: t("login.tagSearch")
				: this.#isEnabled(spec)
					? t("login.tagEnabled")
					: t("login.tagDisabled");
		const defaultMessage = spec.keyless
			? t("login.keylessMessage", { name: spec.name })
			: (this.#group === "model" || this.#group === "custom") && !this.#isEnabled(spec)
				? t("login.disabledMessage")
				: this.#group === "custom" && !spec.envVar
					? t("login.savedCustomOnly")
					: t("login.savedOverrides");
		const provider = t("login.provider", { name: spec.name, tag });
		const message = this.#message || defaultMessage;
		const environment = spec.envVar
			? t("login.environment", {
					env: spec.envVar,
					state: state
						? state.environmentConfigured
							? t("login.envConfigured")
							: t("login.envNotConfigured")
						: t("common.loading"),
				})
			: t("login.environmentNone");
		const sourceRow = t("login.activeSource", { source });
		// 小窗口先保住提供方、密钥行与状态消息。
		const rows = [provider, keyRow, message];
		if (state?.mode && this.#client) {
			rows.push(
				t("modelLogin.hint"),
				[
					state.mode === "oauth" ? "OAuth" : t("modelLogin.apiKey"),
					state.oauthConfigured ? t("modelLogin.saved") : t("modelLogin.missing"),
					state.savedConfigured ? t("modelLogin.keySaved") : "",
				]
					.filter(Boolean)
					.join(" · "),
			);
			if (state.mode === "oauth") rows.push(t("modelLogin.key"));
		}
		const entry = this.#quota?.entry(this.#quotaProvider);
		if (entry) {
			// Keep the masked input, feedback and actions pinned. Scroll even the last window on short terminals.
			const details = [
				...rows.splice(Math.min(3, Math.max(1, this.height - 2))),
				...quotaDetails(entry, Date.now(), this.#quotaProvider),
				environment,
				sourceRow,
				spec.signupUrl,
			].flatMap((line) => wrapTextWithAnsi(line, Math.max(1, width - 2)));
			const count = Math.max(1, this.height - rows.length - 1);
			if (details.length > count) {
				rows[0] = `${t("quota.scroll")} · ${provider}`;
			}
			this.#detailsOffset = Math.min(this.#detailsOffset, Math.max(0, details.length - count));
			rows.push(...details.slice(this.#detailsOffset, this.#detailsOffset + count));
		} else rows.push(environment, sourceRow, spec.signupUrl);
		const help = this.#busy
			? shortcutHints(["Esc", t("action.close")])
			: this.#confirmingRemove
				? shortcutHints(["Ctrl+R", t("action.confirmRemove")], ["Esc", t("action.back")])
				: state?.savedConfigured
					? shortcutHints(
							["Enter", t("action.save")],
							["Ctrl+R", t("action.remove")],
							["Tab", t("action.providers")],
							["Esc", t("action.back")],
						)
					: shortcutHints(["Enter", t("action.save")], ["Tab", t("action.providers")], ["Esc", t("action.back")]);
		return this.#frame(rows, help, width);
	}
}
