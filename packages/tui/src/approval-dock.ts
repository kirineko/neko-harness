import { matchesKey, SelectList, Text, type TuiMouseEvent, truncateToWidth } from "@earendil-works/pi-tui";
import type { ToolApproval } from "@neko-harness/core";
import { type ApprovalDecision, isHighRisk, PERMISSION_LIMITS } from "@neko-harness/core/permissions";
import type { WireApprovalDecisionResult } from "@neko-harness/gateway";
import { approvalSourceTitle, approvalText, formatApprovalBody } from "./approval-ui.ts";
import { shortcutHints } from "./components/shortcut-hints.ts";
import { getLanguage, t } from "./i18n/index.ts";
import { getSelectListTheme, theme } from "./theme/index.ts";

export type ApprovalDecider = (input: {
	id: number;
	version: string;
	decision: ApprovalDecision;
	reason?: string;
}) => Promise<WireApprovalDecisionResult>;

type ChoiceOption = { value: ApprovalDecision; label: string };

function optionsFor(item: ToolApproval): ChoiceOption[] {
	const highRisk = isHighRisk(item.risk ?? []);
	const suggested = item.suggestedRule ?? null;
	if (!highRisk && suggested) {
		return [
			{ value: "allow_once", label: `1. ${t("approval.allowOnce")}` },
			{ value: "allow_session", label: `2. ${t("approval.allowSession", { rule: approvalText(suggested) })}` },
			{ value: "allow_always", label: `3. ${t("approval.allowAlways", { rule: approvalText(suggested) })}` },
			{ value: "deny", label: `4. ${t("approval.deny")}` },
		];
	}
	return [
		{ value: "allow_once", label: `1. ${t("approval.allowOnce")}` },
		{ value: "deny", label: `2. ${t("approval.deny")}` },
	];
}

/** Unified session-level approval dock above the editor: consumes `ChatView.approvals` and `chat.decideApproval` directly. */
export class ApprovalDock {
	height = 10;
	#items: ToolApproval[] = [];
	#decide: ApprovalDecider | undefined;
	#id: number | undefined;
	#presented: number | undefined;
	#changed: () => void;
	#notify: ((message: string) => void) | undefined;
	#choices: SelectList | undefined;
	#choiceKey = "";
	#choiceCount = 2;
	#offset = 0;
	#max = 0;
	#choiceRow = 0;
	#busy = new Set<number>();
	#settled = new Set<number>();
	#error = "";
	#reasonMode = false;
	#reasonText = "";

	constructor(changed: () => void, notify?: (message: string) => void) {
		this.#changed = changed;
		this.#notify = notify;
	}

	get #pending(): ToolApproval[] {
		return this.#items
			.filter(
				(item) => item.status === "pending" && item.preview?.kind !== "computer_app" && !this.#settled.has(item.id),
			)
			.sort((a, b) => a.createdAt - b.createdAt || a.id - b.id);
	}

	get visible(): boolean {
		return this.#pending.length > 0;
	}

	get focused(): boolean {
		return this.#pending.length > 0;
	}

	update(approvals: readonly ToolApproval[], decide?: ApprovalDecider) {
		this.#items = [...approvals];
		if (decide !== undefined) this.#decide = decide;
		const liveIds = new Set(approvals.filter((a) => a.status === "pending").map((a) => a.id));
		for (const id of [...this.#settled]) {
			if (!liveIds.has(id)) this.#settled.delete(id);
		}
		this.#sync();
		this.#changed();
	}

	close() {
		this.#items = [];
		this.#decide = undefined;
		this.#settled.clear();
		this.#busy.clear();
		this.#id = undefined;
		this.#presented = undefined;
		this.#reasonMode = false;
		this.#reasonText = "";
		this.#error = "";
		this.#changed();
	}

	#ensureChoices(item: ToolApproval, resetIndex = false): SelectList {
		const opts = optionsFor(item);
		const key = `${item.id}:${getLanguage()}:${opts.map((o) => o.value).join(",")}`;
		if (this.#choices && this.#choiceKey === key && !resetIndex) return this.#choices;
		const prevValue = this.#choices?.getSelectedItem()?.value;
		const prevIndex = resetIndex
			? 0
			: Math.max(
					0,
					opts.findIndex((o) => o.value === prevValue),
				);
		const list = new SelectList(opts, opts.length, getSelectListTheme());
		list.onSelect = ({ value }) => {
			void this.#submit(value as ApprovalDecision);
		};
		list.setSelectedIndex(prevIndex);
		this.#choices = list;
		this.#choiceKey = key;
		this.#choiceCount = opts.length;
		return list;
	}

	#sync() {
		const pending = this.#pending;
		const selected = pending.find((item) => item.id === this.#id) ?? pending[0];
		if (selected?.id === this.#id) return;
		this.#id = selected?.id;
		this.#presented = undefined;
		this.#offset = 0;
		this.#error = "";
		this.#reasonMode = false;
		this.#reasonText = "";
		if (selected) this.#ensureChoices(selected, true);
	}

	async #submit(decision: ApprovalDecision, reason?: string) {
		const item = this.#pending.find((candidate) => candidate.id === this.#id);
		if (!item || !this.#decide || this.#presented !== item.id || this.#busy.has(item.id)) return;
		this.#busy.add(item.id);
		this.#reasonMode = false;
		this.#changed();
		try {
			const trimmed = reason?.trim();
			const result = await this.#decide({
				id: item.id,
				version: item.version,
				decision,
				...(trimmed ? { reason: trimmed } : {}),
			});
			if (result.status !== "pending") this.#settled.add(item.id);
			if (result.cascadedCount > 0) {
				this.#notify?.(t("approval.cascadedNotice", { count: result.cascadedCount }));
			}
			this.#reasonText = "";
			this.#sync();
		} catch (error) {
			if (this.#id === item.id) this.#error = error instanceof Error ? error.message : String(error);
		} finally {
			this.#busy.delete(item.id);
			this.#changed();
		}
	}

	scroll(delta: number) {
		this.#offset = Math.max(0, Math.min(this.#max, this.#offset + delta));
		this.#changed();
	}

	handleInput(data: string): boolean {
		if (!this.focused || matchesKey(data, "ctrl+c")) return false;
		const item = this.#pending.find((candidate) => candidate.id === this.#id);
		if (!item) return true;

		if (this.#reasonMode) {
			if (matchesKey(data, "escape")) {
				this.#reasonMode = false;
				this.#reasonText = "";
			} else if (matchesKey(data, "enter")) {
				void this.#submit("deny", this.#reasonText);
			} else if (matchesKey(data, "backspace")) {
				this.#reasonText = this.#reasonText.slice(0, -1);
			} else if (data.length === 1 && data >= " " && data !== "\x7f") {
				if (this.#reasonText.length < PERMISSION_LIMITS.maxReasonChars) {
					this.#reasonText += data;
				}
			}
			this.#changed();
			return true;
		}

		// Esc never authorizes an approval.
		if (matchesKey(data, "escape")) return true;

		if (matchesKey(data, "pageUp")) this.scroll(-Math.max(1, this.height - this.#choiceCount - 2));
		else if (matchesKey(data, "pageDown")) this.scroll(Math.max(1, this.height - this.#choiceCount - 2));
		else if (data === "[" || data === "]") {
			const pending = this.#pending;
			const index = pending.findIndex((candidate) => candidate.id === this.#id);
			const next = pending[(index + (data === "]" ? 1 : -1) + pending.length) % pending.length];
			if (next && next.id !== this.#id) {
				this.#id = next.id;
				this.#presented = undefined;
				this.#offset = 0;
				this.#error = "";
				this.#ensureChoices(next, true);
			}
		} else if (data === "r" || data === "R") {
			if (this.#presented === item.id && !this.#busy.has(item.id)) {
				this.#reasonMode = true;
				this.#reasonText = "";
			}
		} else if (/^[1-4]$/.test(data)) {
			const opts = optionsFor(item);
			const idx = Number(data) - 1;
			if (idx >= 0 && idx < opts.length && this.#presented === item.id && !this.#busy.has(item.id)) {
				this.#ensureChoices(item).setSelectedIndex(idx);
			}
		} else if (matchesKey(data, "up") || matchesKey(data, "down") || matchesKey(data, "enter")) {
			this.#ensureChoices(item).handleInput(data);
		}
		this.#changed();
		return true;
	}

	handleMouse(event: TuiMouseEvent) {
		if (event.type === "wheel") {
			this.scroll(event.wheelDelta ?? 0);
			return { handled: true };
		}
		const item = this.#pending.find((candidate) => candidate.id === this.#id);
		if (item && !this.#reasonMode && event.y >= this.#choiceRow && event.y < this.#choiceRow + this.#choiceCount) {
			const result = this.#ensureChoices(item).handleMouse({
				...event,
				y: event.y - this.#choiceRow,
				height: this.#choiceCount,
			});
			this.#changed();
			return { ...result, handled: true };
		}
		return { handled: true };
	}

	render(width: number): readonly string[] {
		if (!this.visible) return [];
		const pending = this.#pending;
		const item = pending.find((candidate) => candidate.id === this.#id);
		if (!item) return [];
		this.#presented = item.id;
		const choices = this.#ensureChoices(item);
		const title = approvalSourceTitle(item);
		const headerText = approvalText(
			t("approval.header", { index: pending.indexOf(item) + 1, total: pending.length, title }),
		);
		const header = isHighRisk(item.risk ?? [])
			? theme.error(truncateToWidth(headerText, width))
			: theme.accent(truncateToWidth(headerText, width));
		const body = new Text(formatApprovalBody(item, this.#error), 0, 0).render(width);
		const footerRows = this.#reasonMode ? 2 : this.#choiceCount + 1;
		const bodyHeight = Math.max(1, this.height - footerRows - 1);
		this.#max = Math.max(0, body.length - bodyHeight);
		this.#offset = Math.min(this.#offset, this.#max);
		const rows = [header, ...body.slice(this.#offset, this.#offset + bodyHeight)];
		this.#choiceRow = rows.length;
		if (this.#busy.has(item.id)) {
			rows.push(theme.dim(t("approval.submittingDots")));
		} else if (this.#reasonMode) {
			rows.push(
				theme.warning(truncateToWidth(t("approval.denyReasonPrompt", { text: `${this.#reasonText}▌` }), width)),
			);
		} else {
			rows.push(...choices.render(width));
		}
		const keyHint = this.#choiceCount === 4 ? "1-4/↑↓" : "1-2/↑↓";
		rows.push(
			truncateToWidth(
				shortcutHints(
					[keyHint, t("action.select")],
					["Enter", t("action.confirm")],
					["R", t("approval.denyReasonKey")],
					...(pending.length > 1 ? [["[/]", t("action.request")] as const] : []),
					["PgUp/PgDn", t("action.scroll")],
				),
				width,
			),
		);
		return rows;
	}

	invalidate() {
		this.#choices?.invalidate();
	}
}
