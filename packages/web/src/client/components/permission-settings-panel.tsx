import {
	PERMISSION_LIMITS,
	PERMISSION_MODES,
	type PermissionMode,
	type PermissionRuleListKind,
	PRESET_DENY_RULES,
	parsePermissionRule,
} from "@neko-harness/core/permissions";
import { useRef, useState } from "react";
import type { NekoPermissionSettingsState } from "../lib/contract";
import { localizeCoreError } from "../lib/i18n/core-text.ts";
import { type PlainKey, useT } from "../lib/i18n/index.ts";
import { PERMISSION_MODE_TEXT } from "../lib/permission-ui";
import { Icon } from "./primitives";

const SOURCE_TEXT: Record<NekoPermissionSettingsState["source"], PlainKey> = {
	default: "context.source.default",
	config: "context.source.config",
	saved: "context.source.saved",
};

const PRESET_LABEL: Record<(typeof PRESET_DENY_RULES)[number]["id"], PlainKey> = {
	protected_env: "settings.permissions.preset.protected_env",
	edit_env: "settings.permissions.preset.edit_env",
	git_force_push: "settings.permissions.preset.git_force_push",
	rm_rf: "settings.permissions.preset.rm_rf",
};

export function PermissionSettingsPanel(props: {
	settings: NekoPermissionSettingsState | null;
	ready: boolean;
	onSetDefaultMode: (mode: PermissionMode) => Promise<void>;
	onAddRule: (list: PermissionRuleListKind, rule: string) => Promise<void>;
	onRemoveRule: (list: PermissionRuleListKind, rule: string) => Promise<void>;
	onReset: () => Promise<void>;
}) {
	const { settings, ready, onSetDefaultMode, onAddRule, onRemoveRule, onReset } = props;
	const t = useT();
	const [busy, setBusy] = useState(false);
	const pending = useRef(false);
	const [message, setMessage] = useState("");
	const [error, setError] = useState("");
	const [denyInput, setDenyInput] = useState("");
	const [allowInput, setAllowInput] = useState("");
	const disabled = busy || !ready || !settings;

	async function run(work: () => Promise<void>, done: string) {
		if (pending.current) return;
		pending.current = true;
		setBusy(true);
		setMessage("");
		setError("");
		try {
			await work();
			setMessage(done);
		} catch (e) {
			setError(e instanceof Error ? localizeCoreError(e.message) : t("settings.permissions.saveFailed"));
		} finally {
			pending.current = false;
			setBusy(false);
		}
	}

	const submitRule = async (list: PermissionRuleListKind, raw: string, clear: () => void) => {
		const trimmed = raw.trim();
		if (!trimmed) return;
		try {
			parsePermissionRule(trimmed);
		} catch (e) {
			setError(e instanceof Error ? localizeCoreError(e.message) : t("settings.permissions.saveFailed"));
			return;
		}
		await run(async () => {
			await onAddRule(list, trimmed);
			clear();
		}, t("settings.permissions.ruleAdded"));
	};

	if (!settings) return <p className="text-sm text-ink-500">{t("common.loading")}</p>;
	const currentMode = settings.effective.defaultMode;
	const denyRules = settings.effective.deny;
	const allowRules = settings.effective.allow;

	return (
		<div className="space-y-5">
			<section
				className="rounded-2xl border border-sakura-200 bg-surface p-5 shadow-soft"
				aria-labelledby="permission-default-mode"
			>
				<div className="mb-3 flex flex-wrap items-center justify-between gap-2">
					<h2 id="permission-default-mode" className="text-base font-bold text-ink-900">
						{t("settings.permissions.defaultModeTitle")}
					</h2>
					<span className="rounded-full bg-tianyi-50 px-3 py-1 text-xs text-tianyi-800">
						{t("settings.permissions.current", {
							mode: t(PERMISSION_MODE_TEXT[currentMode].label),
							source: t(SOURCE_TEXT[settings.source]),
						})}
					</span>
				</div>
				<p className="mb-3 text-xs text-ink-500">{t("settings.permissions.defaultModeHint")}</p>
				<fieldset className="m-0 flex min-w-0 flex-col gap-2 border-0 p-0" disabled={disabled}>
					<legend className="sr-only">{t("settings.permissions.defaultModeTitle")}</legend>
					{PERMISSION_MODES.map((mode) => (
						<label
							key={mode}
							className={`flex cursor-pointer items-start gap-3 rounded-xl border px-3 py-2.5 text-sm ${
								mode === currentMode ? "border-sakura-400 bg-sakura-50" : "border-sakura-100"
							} ${disabled ? "opacity-60" : ""}`}
						>
							<input
								type="radio"
								name="permission-default-mode"
								value={mode}
								checked={mode === currentMode}
								onChange={() =>
									mode !== currentMode && void run(() => onSetDefaultMode(mode), t("settings.permissions.saved"))
								}
								className="mt-1"
							/>
							<span className="min-w-0 flex-1">
								<span className="font-semibold text-ink-900">{t(PERMISSION_MODE_TEXT[mode].label)}</span>
								<span className="block text-xs text-ink-500">{t(PERMISSION_MODE_TEXT[mode].description)}</span>
							</span>
						</label>
					))}
				</fieldset>
				{settings.source === "config" && (
					<p className="mt-2 text-[11px] text-ink-400">{t("settings.permissions.fromConfig")}</p>
				)}
			</section>

			<section
				className="rounded-2xl border border-sakura-200 bg-surface p-5 shadow-soft"
				aria-labelledby="permission-deny-rules"
			>
				<h2 id="permission-deny-rules" className="text-base font-bold text-ink-900">
					{t("settings.permissions.denyTitle")}
				</h2>
				<p className="mt-1 text-xs text-sakura-800">{t("settings.permissions.denyHint")}</p>
				<div className="mt-3 flex flex-wrap items-center gap-1.5">
					<span className="text-xs text-ink-500">{t("settings.permissions.presets")}</span>
					{PRESET_DENY_RULES.map((preset) => {
						const added = denyRules.includes(preset.rule);
						return (
							<button
								key={preset.id}
								type="button"
								disabled={disabled || added}
								title={preset.rule}
								onClick={() => void run(() => onAddRule("deny", preset.rule), t("settings.permissions.ruleAdded"))}
								className="focus-neko rounded-full border border-sakura-200 bg-base px-2.5 py-0.5 text-xs text-ink-700 hover:bg-sakura-50 disabled:opacity-50"
							>
								+ {t(PRESET_LABEL[preset.id])}
							</button>
						);
					})}
				</div>
				<form
					className="mt-3 flex gap-2"
					onSubmit={(e) => {
						e.preventDefault();
						void submitRule("deny", denyInput, () => setDenyInput(""));
					}}
				>
					<input
						type="text"
						value={denyInput}
						maxLength={PERMISSION_LIMITS.maxRuleChars}
						disabled={disabled}
						placeholder={t("settings.permissions.rulePlaceholder")}
						aria-label={t("settings.permissions.denyTitle")}
						onChange={(e) => setDenyInput(e.target.value)}
						className="focus-neko min-w-0 flex-1 rounded-xl border border-sakura-200 bg-base px-3 py-1.5 font-mono text-xs text-ink-900"
					/>
					<button
						type="submit"
						disabled={disabled || !denyInput.trim()}
						className="focus-neko rounded-xl bg-sakura-100 px-3 py-1.5 text-xs font-medium text-sakura-800 hover:bg-sakura-200 disabled:opacity-50"
					>
						{t("settings.permissions.add")}
					</button>
				</form>
				{denyRules.length === 0 ? (
					<p className="mt-3 text-xs text-ink-400">{t("settings.permissions.empty")}</p>
				) : (
					<ul className="mt-3 space-y-1.5">
						{denyRules.map((rule) => (
							<li
								key={rule}
								className="flex items-center justify-between gap-2 rounded-xl border border-sakura-100 bg-base px-3 py-1.5 font-mono text-xs text-ink-800"
							>
								<span className="min-w-0 break-all">{rule}</span>
								<button
									type="button"
									disabled={disabled}
									aria-label={t("settings.permissions.remove", { rule })}
									onClick={() => void run(() => onRemoveRule("deny", rule), t("settings.permissions.ruleRemoved"))}
									className="focus-neko shrink-0 rounded-lg p-1 text-ink-500 hover:bg-sakura-50 hover:text-sakura-800 disabled:opacity-50"
								>
									<Icon name="trash" size={14} />
								</button>
							</li>
						))}
					</ul>
				)}
			</section>

			<section
				className="rounded-2xl border border-sakura-200 bg-surface p-5 shadow-soft"
				aria-labelledby="permission-allow-rules"
			>
				<h2 id="permission-allow-rules" className="text-base font-bold text-ink-900">
					{t("settings.permissions.allowTitle")}
				</h2>
				<p className="mt-1 text-xs text-ink-500">{t("settings.permissions.allowHint")}</p>
				<form
					className="mt-3 flex gap-2"
					onSubmit={(e) => {
						e.preventDefault();
						void submitRule("allow", allowInput, () => setAllowInput(""));
					}}
				>
					<input
						type="text"
						value={allowInput}
						maxLength={PERMISSION_LIMITS.maxRuleChars}
						disabled={disabled}
						placeholder={t("settings.permissions.rulePlaceholder")}
						aria-label={t("settings.permissions.allowTitle")}
						onChange={(e) => setAllowInput(e.target.value)}
						className="focus-neko min-w-0 flex-1 rounded-xl border border-sakura-200 bg-base px-3 py-1.5 font-mono text-xs text-ink-900"
					/>
					<button
						type="submit"
						disabled={disabled || !allowInput.trim()}
						className="focus-neko rounded-xl bg-tianyi-100 px-3 py-1.5 text-xs font-medium text-tianyi-800 hover:bg-tianyi-200 disabled:opacity-50"
					>
						{t("settings.permissions.add")}
					</button>
				</form>
				{allowRules.length === 0 ? (
					<p className="mt-3 text-xs text-ink-400">{t("settings.permissions.empty")}</p>
				) : (
					<ul className="mt-3 space-y-1.5">
						{allowRules.map((rule) => (
							<li
								key={rule}
								className="flex items-center justify-between gap-2 rounded-xl border border-sakura-100 bg-base px-3 py-1.5 font-mono text-xs text-ink-800"
							>
								<span className="min-w-0 break-all">{rule}</span>
								<button
									type="button"
									disabled={disabled}
									aria-label={t("settings.permissions.remove", { rule })}
									onClick={() => void run(() => onRemoveRule("allow", rule), t("settings.permissions.ruleRemoved"))}
									className="focus-neko shrink-0 rounded-lg p-1 text-ink-500 hover:bg-sakura-50 hover:text-sakura-800 disabled:opacity-50"
								>
									<Icon name="trash" size={14} />
								</button>
							</li>
						))}
					</ul>
				)}
			</section>

			<div className="flex flex-wrap items-center gap-3">
				<button
					type="button"
					disabled={disabled || settings.source !== "saved"}
					onClick={() => void run(onReset, t("settings.permissions.restored"))}
					className="focus-neko rounded-full border border-sakura-200 bg-surface px-4 py-1.5 text-xs text-ink-700 hover:bg-sakura-50 disabled:opacity-50"
				>
					{t("settings.permissions.restore")}
				</button>
				{message && (
					<output aria-live="polite" className="text-xs text-tianyi-800">
						{message}
					</output>
				)}
				{error && (
					<p role="alert" className="text-xs text-sakura-800">
						{error}
					</p>
				)}
			</div>
		</div>
	);
}
