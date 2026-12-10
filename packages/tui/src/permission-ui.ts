import type { Watchable } from "@earendil-works/chord/watch";
import { matchesKey, wrapTextWithAnsi } from "@earendil-works/pi-tui";
import type { ChatView } from "@neko-harness/core";
import {
	isPermissionMode,
	PERMISSION_LIMITS,
	PERMISSION_MODES,
	type PermissionMode,
	type PermissionRuleListKind,
	PRESET_DENY_RULES,
	parsePermissionRule,
} from "@neko-harness/core/permissions";
import {
	type NekoPermissionSettingsState,
	safeValue,
	subscribeState,
	type WireSessionPermissionView,
} from "@neko-harness/gateway";
import type { NoticeLevel } from "./components/notice.ts";
import type { PickerDetail, PickerItem, PickerPanel } from "./components/picker.ts";
import { shortcutHints } from "./components/shortcut-hints.ts";
import { type PlainKey, t } from "./i18n/index.ts";
import { theme } from "./theme/index.ts";

const MODE_TEXT: Record<PermissionMode, { label: PlainKey; description: PlainKey }> = {
	yolo: { label: "permission.mode.yolo", description: "permission.mode.yoloDescription" },
	"auto-edit": { label: "permission.mode.auto-edit", description: "permission.mode.auto-editDescription" },
	ask: { label: "permission.mode.ask", description: "permission.mode.askDescription" },
};

const SOURCE_TEXT: Record<"session" | "default" | "config" | "saved", PlainKey> = {
	session: "permission.source.session",
	default: "context.source.default",
	config: "context.source.config",
	saved: "context.source.saved",
};

export type PermissionGatewayClient = {
	readonly permissions: {
		readonly snapshot: Watchable<NekoPermissionSettingsState>;
		setDefaultMode(input: { mode: PermissionMode }): Promise<unknown>;
		addRule(input: { list: PermissionRuleListKind; rule: string }): Promise<unknown>;
		removeRule(input: { list: PermissionRuleListKind; rule: string }): Promise<unknown>;
		reset(input: Record<string, never>): Promise<unknown>;
	};
};

export type PermissionChatHandle = {
	setPermissionMode(input: {
		mode: PermissionMode;
	}): Promise<{ view: WireSessionPermissionView; cascadedCount: number }>;
	clearSessionPermissionRules(): Promise<WireSessionPermissionView>;
};

export function permissionItems(
	globalState: NekoPermissionSettingsState | undefined,
	sessionView: WireSessionPermissionView | undefined,
): PickerItem[] {
	if (!globalState) return [];
	const items: PickerItem[] = [];
	const sessionMode = sessionView?.mode ?? globalState.effective.defaultMode;
	const sessionSource = sessionView?.source ?? globalState.source;

	for (const mode of PERMISSION_MODES) {
		items.push({
			value: `session:${mode}`,
			label: t("permission.sessionItem", { mode: t(MODE_TEXT[mode].label) }),
			...(sessionMode === mode
				? { rightLabel: `${t("common.currentSuffix").trim()}  ${t(SOURCE_TEXT[sessionSource])}` }
				: {}),
			description: t(MODE_TEXT[mode].description),
		});
	}

	const sessionRules = sessionView?.sessionRules ?? [];
	if (sessionRules.length > 0) {
		items.push({
			value: "session:clear",
			label: t("permission.sessionClear", { count: sessionRules.length }),
			description: sessionRules.join(", "),
		});
	}

	for (const mode of PERMISSION_MODES) {
		items.push({
			value: `global:${mode}`,
			label: t("permission.globalItem", { mode: t(MODE_TEXT[mode].label) }),
			...(globalState.effective.defaultMode === mode
				? { rightLabel: `${t("common.currentSuffix").trim()}  ${t(SOURCE_TEXT[globalState.source])}` }
				: {}),
			description: t(MODE_TEXT[mode].description),
		});
	}

	items.push({
		value: "add:deny",
		label: t("permission.addDeny"),
		description: t("permission.addRuleHint"),
	});
	for (const preset of PRESET_DENY_RULES) {
		if (!globalState.effective.deny.includes(preset.rule)) {
			items.push({
				value: `preset:${preset.rule}`,
				label: t("permission.presetDeny", { rule: preset.rule }),
			});
		}
	}
	for (const rule of globalState.effective.deny) {
		items.push({
			value: `rm:deny:${rule}`,
			label: t("permission.removeDeny", { rule }),
		});
	}

	items.push({
		value: "add:allow",
		label: t("permission.addAllow"),
		description: t("permission.addRuleHint"),
	});
	for (const rule of globalState.effective.allow) {
		items.push({
			value: `rm:allow:${rule}`,
			label: t("permission.removeAllow", { rule }),
		});
	}

	items.push({
		value: "global:reset",
		label: t("permission.reset"),
		description: t("permission.resetDescription"),
	});
	return items;
}

/** Handles `/permission <mode>` instant switch (strictly `/permission`, never `/perm`). */
export async function runPermissionSubcommand(
	args: string,
	chat: PermissionChatHandle | undefined,
	notify: (message: string, level?: NoticeLevel) => void,
): Promise<void> {
	const normalized = args.trim().toLowerCase();
	if (!isPermissionMode(normalized)) {
		notify(t("permission.usage"), "warning");
		return;
	}
	if (!chat) {
		notify(t("common.connecting"), "warning");
		return;
	}
	try {
		const res = await chat.setPermissionMode({ mode: normalized });
		const modeLabel = t(MODE_TEXT[res.view.mode].label);
		notify(
			res.cascadedCount > 0
				? t("permission.sessionSwitchedCascaded", { mode: modeLabel, count: res.cascadedCount })
				: t("permission.sessionSwitched", { mode: modeLabel }),
		);
	} catch (error) {
		notify(error instanceof Error ? error.message : String(error), "error");
	}
}

class AddRuleDetail implements PickerDetail {
	#list: PermissionRuleListKind;
	#text = "";
	#error = "";
	#busy = false;
	#onSubmit: (rule: string) => Promise<void>;
	#onDone: () => void;
	#changed: () => void;

	constructor(
		list: PermissionRuleListKind,
		onSubmit: (rule: string) => Promise<void>,
		onDone: () => void,
		changed: () => void,
	) {
		this.#list = list;
		this.#onSubmit = onSubmit;
		this.#onDone = onDone;
		this.#changed = changed;
	}

	get help(): string {
		return shortcutHints(["Enter", t("action.save")], ["Esc", t("action.back")]);
	}

	handleKey(key: string): boolean {
		if (this.#busy) return true;
		if (matchesKey(key, "enter")) {
			const trimmed = this.#text.trim();
			if (!trimmed) return true;
			try {
				parsePermissionRule(trimmed);
			} catch (error) {
				this.#error = error instanceof Error ? error.message : String(error);
				this.#changed();
				return true;
			}
			this.#busy = true;
			this.#error = "";
			this.#changed();
			void this.#onSubmit(trimmed)
				.then(() => this.#onDone())
				.catch((error) => {
					this.#error = error instanceof Error ? error.message : String(error);
					this.#busy = false;
					this.#changed();
				});
			return true;
		}
		if (matchesKey(key, "backspace")) {
			this.#text = this.#text.slice(0, -1);
			this.#error = "";
			this.#changed();
			return true;
		}
		if (key.length === 1 && key >= " " && key !== "\x7f") {
			if (this.#text.length < PERMISSION_LIMITS.maxRuleChars) {
				this.#text += key;
				this.#error = "";
				this.#changed();
			}
			return true;
		}
		return false;
	}

	lines(width: number): readonly string[] {
		const listName = t(this.#list === "deny" ? "permission.listDeny" : "permission.listAllow");
		const rows = [
			theme.accent(t("permission.addRuleTitle", { list: listName })),
			theme.dim(t("permission.addRuleHint")),
			"",
			...wrapTextWithAnsi(t("permission.addRulePrompt", { text: `${this.#text}▌` }), width),
		];
		if (this.#error) rows.push("", ...wrapTextWithAnsi(theme.error(this.#error), width));
		return rows;
	}
}

/** Opens the `/permission` interactive panel and keeps it synced with gateway settings & session view. */
export function openPermissionPanel(
	panel: PickerPanel,
	client: PermissionGatewayClient,
	chat: PermissionChatHandle | undefined,
	getView: () => ChatView | undefined,
	notify: (message: string, level?: NoticeLevel) => void,
	requestRender: () => void,
): () => void {
	const items = () => permissionItems(safeValue(client.permissions.snapshot), getView()?.permissions);
	const stop = subscribeState(client.permissions.snapshot, () => panel.update(items()));
	panel.emptyText = t("permission.empty");
	void panel.show(
		t("permission.title"),
		async () => items(),
		async (value) => {
			if (value.startsWith("session:")) {
				const target = value.slice("session:".length);
				if (!chat) {
					notify(t("common.connecting"), "warning");
					return;
				}
				if (target === "clear") {
					await chat.clearSessionPermissionRules();
					notify(t("permission.sessionClearDone"));
					return;
				}
				if (isPermissionMode(target)) {
					const res = await chat.setPermissionMode({ mode: target });
					const modeLabel = t(MODE_TEXT[res.view.mode].label);
					notify(
						res.cascadedCount > 0
							? t("permission.sessionSwitchedCascaded", { mode: modeLabel, count: res.cascadedCount })
							: t("permission.sessionSwitched", { mode: modeLabel }),
					);
				}
				return;
			}
			if (value === "global:reset") {
				await client.permissions.reset({});
				notify(t("permission.resetDone"));
				return;
			}
			if (value.startsWith("global:")) {
				const target = value.slice("global:".length);
				if (isPermissionMode(target)) {
					await client.permissions.setDefaultMode({ mode: target });
					notify(t("permission.globalSet", { mode: t(MODE_TEXT[target].label) }));
				}
				return;
			}
			if (value.startsWith("preset:")) {
				const rule = value.slice("preset:".length);
				await client.permissions.addRule({ list: "deny", rule });
				notify(t("permission.ruleAdded", { rule }));
				return;
			}
			if (value === "add:deny" || value === "add:allow") {
				const list: PermissionRuleListKind = value === "add:deny" ? "deny" : "allow";
				return new AddRuleDetail(
					list,
					async (rule) => {
						await client.permissions.addRule({ list, rule });
						notify(t("permission.ruleAdded", { rule }));
					},
					() => {
						panel.popDetail();
						panel.update(items());
					},
					requestRender,
				);
			}
			if (value.startsWith("rm:deny:") || value.startsWith("rm:allow:")) {
				const list: PermissionRuleListKind = value.startsWith("rm:deny:") ? "deny" : "allow";
				const rule = value.slice(list === "deny" ? "rm:deny:".length : "rm:allow:".length);
				await client.permissions.removeRule({ list, rule });
				notify(t("permission.ruleRemoved", { rule }));
			}
		},
	);
	return stop;
}
