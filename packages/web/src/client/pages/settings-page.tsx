import { MODEL_PROVIDERS } from "@neko-harness/core/credential-providers";
import { useEffect, useState } from "react";
import { CustomProvidersPanel } from "../components/custom-providers-panel";
import { ProviderCombobox } from "../components/provider-combobox";
import { ProviderCredentialCard } from "../components/provider-credential-card";
import { ProviderList } from "../components/provider-list";
import { SettingsShell } from "../components/settings-shell";
import { appActions } from "../lib/bootstrap";
import { useT } from "../lib/i18n/index.ts";
import { missingCredentialLabel, type ProviderOption } from "../lib/providers";
import { useNekoState } from "../lib/store";

type ProviderSpec = (typeof MODEL_PROVIDERS)[number];
type SettingsTab = "builtin" | "custom";

const HASH_PREFIX = "credential-";

function hashProviderId(): string {
	const hash = typeof window === "undefined" ? "" : window.location.hash.slice(1);
	return hash.startsWith(HASH_PREFIX) ? hash.slice(HASH_PREFIX.length) : "";
}

function builtinFromHash(): string {
	const id = hashProviderId();
	return MODEL_PROVIDERS.some((spec) => spec.id === id) ? id : "deepseek";
}

function initialTab(customIds: readonly string[]): SettingsTab {
	const id = hashProviderId();
	if (!id) return "builtin";
	if (MODEL_PROVIDERS.some((spec) => spec.id === id)) return "builtin";
	if (customIds.includes(id)) return "custom";
	return "builtin";
}

export function SettingsPage() {
	const { credentials, customProviders, phase } = useNekoState();
	const t = useT();
	const ready = phase === "ready" && credentials !== null;
	const customIds = customProviders?.providers.map((entry) => entry.id) ?? [];
	const customIdKey = customIds.join(",");
	const [tab, setTab] = useState<SettingsTab>(() => initialTab(customIds));
	const [selected, setSelected] = useState(builtinFromHash);
	const [highlightCustom, setHighlightCustom] = useState<string | undefined>(() => {
		const id = hashProviderId();
		return id && !MODEL_PROVIDERS.some((spec) => spec.id === id) ? id : undefined;
	});

	useEffect(() => {
		const knownCustom = new Set(customIdKey ? customIdKey.split(",") : []);
		const id = hashProviderId();
		if (id && knownCustom.has(id)) {
			setTab("custom");
			setHighlightCustom(id);
		}
	}, [customIdKey]);

	useEffect(() => {
		const knownCustom = new Set(customIdKey ? customIdKey.split(",") : []);
		const onHash = () => {
			const id = hashProviderId();
			if (!id) return;
			if (MODEL_PROVIDERS.some((spec) => spec.id === id)) {
				setTab("builtin");
				setSelected(id);
				setHighlightCustom(undefined);
			} else if (knownCustom.has(id)) {
				setTab("custom");
				setHighlightCustom(id);
			}
		};
		window.addEventListener("hashchange", onHash);
		window.addEventListener("popstate", onHash);
		return () => {
			window.removeEventListener("hashchange", onHash);
			window.removeEventListener("popstate", onHash);
		};
	}, [customIdKey]);

	function switchTab(next: SettingsTab) {
		setTab(next);
		if (next === "builtin") setHighlightCustom(undefined);
		if (window.location.hash.startsWith(`#${HASH_PREFIX}`)) {
			window.history.replaceState(null, "", `${window.location.pathname}${window.location.search}`);
		}
	}

	const spec: ProviderSpec = MODEL_PROVIDERS.find((item) => item.id === selected) ?? MODEL_PROVIDERS[0];
	const enabledOf = (item: ProviderSpec) => credentials?.statuses[item.id]?.enabled !== false;
	const options: ProviderOption[] = MODEL_PROVIDERS.map((item) => {
		const status = credentials?.statuses[item.id];
		const enabled = enabledOf(item);
		return {
			id: item.id,
			name: item.name,
			keywords: item.envVar,
			detail: !enabled
				? t("settings.credentials.disabled")
				: status && status.source !== "none"
					? t("settings.credentials.configured")
					: missingCredentialLabel(status, t("settings.credentials.keyMissing")),
			tone: !enabled ? "off" : status && status.source !== "none" ? "on" : "warn",
		};
	});
	const enabledCount = MODEL_PROVIDERS.filter(enabledOf).length;
	const enabledSummary = t("settings.credentials.enabledCount", {
		enabled: enabledCount,
		total: MODEL_PROVIDERS.length,
	});
	const customCount = customProviders?.providers.length ?? 0;
	const hasCredentials = credentials !== null;
	useEffect(() => {
		if (tab === "builtin" && hasCredentials && window.location.hash === `#${HASH_PREFIX}${selected}`) {
			document.getElementById(`${HASH_PREFIX}${selected}`)?.scrollIntoView?.({ block: "center" });
		}
	}, [tab, hasCredentials, selected]);

	return (
		<SettingsShell active="credentials">
			<div className="mx-auto w-full max-w-5xl px-5 pt-6 pb-3">
				<div className="flex flex-wrap items-center gap-x-3 gap-y-2">
					<h1 className="text-xl font-bold text-ink-900">{t("settings.credentials.title")}</h1>
					<span className="ml-auto text-xs text-ink-500">
						{phase === "ready" ? t("common.connected") : t("common.connecting")}
					</span>
				</div>
				<p className="mt-1 text-sm text-ink-500">{t("settings.credentials.intro")}</p>
				<div
					role="tablist"
					aria-label={t("settings.credentials.tabLabel")}
					className="mt-3 inline-flex max-w-full rounded-full border border-sakura-200 bg-surface p-0.5"
				>
					<button
						type="button"
						role="tab"
						aria-selected={tab === "builtin"}
						onClick={() => switchTab("builtin")}
						className={`focus-neko rounded-full px-3.5 py-1.5 text-xs font-semibold transition ${
							tab === "builtin" ? "bg-sakura-100 text-sakura-800" : "text-ink-600 hover:text-ink-900"
						}`}
					>
						{t("settings.credentials.tabBuiltin")} ({enabledCount}/{MODEL_PROVIDERS.length})
					</button>
					<button
						type="button"
						role="tab"
						aria-selected={tab === "custom"}
						onClick={() => switchTab("custom")}
						className={`focus-neko rounded-full px-3.5 py-1.5 text-xs font-semibold transition ${
							tab === "custom" ? "bg-sakura-100 text-sakura-800" : "text-ink-600 hover:text-ink-900"
						}`}
					>
						{t("settings.credentials.tabCustom")} ({customCount})
					</button>
				</div>
			</div>
			<main className="mx-auto w-full max-w-5xl px-5 pb-8">
				{tab === "builtin" ? (
					<div className="md:grid md:grid-cols-[16rem_minmax(0,1fr)] md:items-start md:gap-5">
						<div className="mb-4 flex flex-wrap items-center gap-x-3 gap-y-1 md:hidden">
							<div className="w-full min-w-0 sm:w-80">
								<ProviderCombobox
									label={t("settings.credentials.providerLabel")}
									options={options}
									value={spec.id}
									onChange={setSelected}
								/>
							</div>
							<span className="text-xs text-ink-500">{enabledSummary}</span>
						</div>
						<ProviderList
							className="hidden md:flex"
							label={t("settings.credentials.providerLabel")}
							summary={enabledSummary}
							options={options}
							value={spec.id}
							onChange={setSelected}
						/>
						<ProviderCredentialCard
							key={spec.id}
							spec={spec}
							status={credentials?.statuses[spec.id]}
							ready={ready}
							enable={{
								enabled: enabledOf(spec),
								locked: spec.id === "deepseek",
								onChange: (value) => appActions.setProviderEnabled(spec.id, value),
							}}
						/>
					</div>
				) : (
					<div className="max-w-4xl">
						<CustomProvidersPanel
							state={customProviders}
							credentials={credentials}
							ready={ready}
							highlightId={highlightCustom}
						/>
					</div>
				)}
			</main>
		</SettingsShell>
	);
}
