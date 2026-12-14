import { SUBAGENT_BASE_TOOLS, SUBAGENT_BASES, type SubagentBase } from "@neko-harness/core/subagent-tools";
import type { SubagentIsolation } from "@neko-harness/core/worktree-types";
import { subscribeState } from "@neko-harness/gateway/client-session";
import { type ComponentPropsWithoutRef, type ReactNode, useEffect, useId, useRef, useState } from "react";
import { Icon } from "../components/primitives";
import { SettingsShell } from "../components/settings-shell";
import { appActions } from "../lib/bootstrap";
import type { NekoRoles, WireRole } from "../lib/contract";
import { useT } from "../lib/i18n/index.ts";
import { useNekoState } from "../lib/store";

type Snapshot = Awaited<ReturnType<NekoRoles["read"]>>;
type Models = ReturnType<typeof useNekoState>["models"];
type Profile = WireRole["profile"];

const card = "rounded-2xl border border-sakura-200 bg-surface p-5 shadow-soft";

const field =
	"focus-neko w-full min-w-0 rounded-xl border border-sakura-200 bg-surface px-3 py-2 text-sm text-ink-900 disabled:opacity-60";

const chip =
	"inline-flex items-center gap-1.5 rounded-full border px-3 py-1 text-xs transition-colors peer-disabled:opacity-60";

const secondary =
	"focus-neko rounded-full border border-sakura-200 bg-surface px-3.5 py-1.5 text-xs font-medium text-ink-700 hover:bg-sakura-50 disabled:opacity-50";

const danger =
	"focus-neko rounded-full border border-sakura-300 bg-surface px-3.5 py-1.5 text-xs font-medium text-sakura-800 hover:bg-sakura-50 disabled:opacity-50";

const primary =
	"btn-primary btn-lift focus-neko inline-flex items-center gap-1.5 rounded-full px-5 py-2 text-sm font-semibold";

const TONE = {
	on: "bg-tianyi-50 text-tianyi-800",
	off: "bg-ink-100 text-ink-600",
	warn: "bg-sakura-100 text-sakura-900",
	plain: "bg-ink-50 text-ink-600",
};

const THINKING = ["off", "minimal", "low", "medium", "high", "xhigh", "max"];

const blank: WireRole = {
	id: "",
	version: "",
	trusted: false,
	profile: { enabled: true, base: "coder", description: "", prompt: "" },
};

export function SettingsRolesPage() {
	return (
		<SettingsShell active="roles">
			<RoleSettings />
		</SettingsShell>
	);
}

function Pill({ tone, children }: { tone: keyof typeof TONE; children: ReactNode }) {
	return (
		<span className={`inline-flex shrink-0 items-center rounded-full px-2 py-0.5 text-xs font-medium ${TONE[tone]}`}>
			{children}
		</span>
	);
}

function RoleCard(props: {
	entry: WireRole;
	models: Models;
	onEdit: () => void;
	onCopy: () => void;
	onDelete: () => void;
}) {
	const t = useT();
	const { entry, models } = props;
	const { id, profile, trusted } = entry;
	const builtin = !id.includes(":");
	const project = id.startsWith("project:");
	const modelName = profile.model
		? (models.find((m) => m.provider === profile.model?.provider && m.modelId === profile.model?.modelId)?.name ??
			profile.model.modelId)
		: t("roles.inherit");
	return (
		<article
			data-role={id}
			className={`flex min-w-0 flex-col gap-3 rounded-2xl border p-4 ${
				project && !trusted ? "border-sakura-300 bg-sakura-50" : "border-sakura-100 bg-surface"
			}`}
		>
			<div className="flex flex-wrap items-center gap-x-2 gap-y-1">
				<h4 className="min-w-0 flex-1 break-all font-mono text-sm font-semibold text-ink-900">{id}</h4>
				<Pill tone={profile.enabled ? "on" : "off"}>{t(profile.enabled ? "roles.on" : "roles.off")}</Pill>
				{profile.base === "coder" && profile.isolation === "worktree" && (
					<Pill tone="on">{t("roles.isolationBadge")}</Pill>
				)}
				{project && <Pill tone={trusted ? "on" : "warn"}>{t(trusted ? "roles.trusted" : "roles.untrusted")}</Pill>}
			</div>
			{profile.description && <p className="line-clamp-3 break-words text-sm text-ink-700">{profile.description}</p>}
			{project && !trusted && <p className="text-xs text-sakura-800">{t("roles.untrustedHint")}</p>}
			<dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-3 gap-y-1 text-xs">
				<dt className="text-ink-500">{t("roles.base")}</dt>
				<dd className="text-ink-800">{profile.base}</dd>
				<dt className="text-ink-500">{t("roles.model")}</dt>
				<dd className="truncate text-ink-800">{modelName}</dd>
				<dt className="text-ink-500">{t("roles.thinking")}</dt>
				<dd className="text-ink-800">{profile.thinking ?? t("roles.inherit")}</dd>
			</dl>
			<div className="mt-auto flex flex-wrap items-center gap-2 pt-1">
				<button className={secondary} type="button" onClick={props.onEdit}>
					{t("roles.edit")}
				</button>
				<button className={secondary} type="button" onClick={props.onCopy}>
					{t("roles.copy")}
				</button>
				<button className={`${danger} ml-auto`} type="button" onClick={props.onDelete}>
					{t(builtin ? "roles.reset" : "roles.delete")}
				</button>
			</div>
		</article>
	);
}

function RoleGroup({ title, hint, children }: { title: string; hint?: string; children: ReactNode }) {
	return (
		<section className="space-y-3">
			<div>
				<h3 className="text-sm font-bold text-ink-900">{title}</h3>
				{hint && <p className="mt-0.5 text-xs text-ink-500">{hint}</p>}
			</div>
			{children}
		</section>
	);
}

function Section({ title, children }: { title: string; children: ReactNode }) {
	return (
		<section className={card}>
			<h3 className="mb-4 text-sm font-bold text-ink-900">{title}</h3>
			<div className="grid min-w-0 gap-4 sm:grid-cols-2">{children}</div>
		</section>
	);
}

function Field({ label, wide, children }: { label: string; wide?: boolean; children: (id: string) => ReactNode }) {
	const id = useId();
	return (
		<div className={`min-w-0 text-sm ${wide ? "sm:col-span-2" : ""}`}>
			<label htmlFor={id} className="text-xs font-medium text-ink-600">
				{label}
			</label>
			<div className="mt-1">{children(id)}</div>
		</div>
	);
}

/** A native select hides its arrow behind the platform theme, so the arrow is drawn to match the other settings pages. */
function Select({ children, ...props }: ComponentPropsWithoutRef<"select">) {
	return (
		<div className="relative">
			<select {...props} className={`${field} cursor-pointer appearance-none pr-9 disabled:cursor-not-allowed`}>
				{children}
			</select>
			<span aria-hidden className="pointer-events-none absolute inset-y-0 right-3 flex items-center text-ink-500">
				<Icon name="chevron" size={16} />
			</span>
		</div>
	);
}

const sameTools = (a: readonly string[], b: readonly string[]) =>
	a.length === b.length && a.every((n) => b.includes(n));

function ToolPicker(props: {
	options: readonly string[];
	defaults: readonly string[];
	value: readonly string[];
	onChange: (value: string[]) => void;
}) {
	const t = useT();
	const hintId = useId();
	const { options, defaults, value } = props;
	return (
		<fieldset aria-describedby={hintId} className="m-0 min-w-0 border-0 p-0 text-sm sm:col-span-2">
			<legend className="sr-only">{t("roles.tools")}</legend>
			<div className="flex min-h-6 items-center justify-between gap-2">
				<span aria-hidden className="text-xs font-medium text-ink-600">
					{t("roles.tools")}
				</span>
				{!sameTools(value, defaults) && (
					<button
						type="button"
						className="focus-neko rounded-full px-2 py-0.5 text-xs font-medium text-tianyi-800 hover:bg-tianyi-50"
						onClick={() => props.onChange([...defaults])}
					>
						{t("roles.reset")}
					</button>
				)}
			</div>
			<div className="mt-1 flex flex-wrap gap-2">
				{options.map((name) => {
					const checked = value.includes(name);
					return (
						<label key={name} className="choice-focus cursor-pointer rounded-full">
							<input
								type="checkbox"
								className="peer sr-only"
								checked={checked}
								onChange={() => props.onChange(options.filter((n) => (n === name ? !checked : value.includes(n))))}
							/>
							<span
								className={`${chip} font-mono ${
									checked
										? "border-tianyi-300 bg-tianyi-50 text-tianyi-800"
										: "border-sakura-200 bg-surface text-ink-600 hover:bg-sakura-50"
								}`}
							>
								<Icon name="check" size={12} className={checked ? "" : "opacity-0"} />
								{name}
							</span>
						</label>
					);
				})}
			</div>
			<p id={hintId} className="mt-2 text-xs text-ink-500">
				{t("roles.toolsHint")}
			</p>
			{value.length === 0 && <output className="mt-1 block text-xs text-sakura-800">{t("roles.toolsNone")}</output>}
		</fieldset>
	);
}

function RoleForm(props: {
	edit: WireRole;
	models: Models;
	scope: string;
	busy: boolean;
	error: boolean;
	/** The file changed since the form was opened, so what the user reviewed is no longer what would be trusted. */
	changed: boolean;
	onSave: (id: string, profile: Profile) => void;
	onTrust: () => void;
	onCancel: () => void;
	onInvalid: () => void;
}) {
	const t = useT();
	const { edit, models, busy } = props;
	const p = edit.profile;
	const [base, setBase] = useState<SubagentBase>(p.base);
	const [isolation, setIsolation] = useState<SubagentIsolation>(
		p.base === "coder" && p.isolation === "worktree" ? "worktree" : "shared",
	);
	const [tools, setTools] = useState<string[]>(() => [...(p.tools ?? SUBAGENT_BASE_TOOLS[p.base])]);
	const defaults = SUBAGENT_BASE_TOOLS[base];
	// Coders can also be allowed MCP tools, which depend on the installation; keep the ones a saved role already names.
	const options = [...defaults, ...(base === "coder" ? (p.tools ?? []).filter((n) => !defaults.includes(n)) : [])];
	const currentModel = p.model ? JSON.stringify([p.model.provider, p.model.modelId]) : "";
	const known = models.find((m) => m.provider === p.model?.provider && m.modelId === p.model?.modelId);
	return (
		<form
			className="space-y-4"
			onSubmit={(e) => {
				e.preventDefault();
				const form = new FormData(e.currentTarget);
				const get = (name: string) => String(form.get(name) ?? "").trim();
				// FormData omits disabled options, including a configured model that is offline.
				const value = e.currentTarget.querySelector<HTMLSelectElement>("select[name=model]")!.value;
				const selected =
					value === currentModel ? p.model : models.find((m) => JSON.stringify([m.provider, m.modelId]) === value);
				if (value && !selected) {
					props.onInvalid();
					return;
				}
				const thinking = get("thinking") as typeof p.thinking;
				props.onSave(edit.id || props.scope + get("name"), {
					base,
					enabled: form.has("enabled"),
					description: get("description"),
					prompt: get("prompt"),
					// Every default tool selected means "use the base role", which also covers tools added later.
					...(sameTools(tools, defaults) ? {} : { tools }),
					...(get("turns") ? { maxTurns: Number(get("turns")) } : {}),
					...(thinking ? { thinking } : {}),
					...(selected ? { model: { provider: selected.provider, modelId: selected.modelId } } : {}),
					...(base === "coder" && isolation === "worktree" ? { isolation: "worktree" as const } : {}),
				});
			}}
		>
			<h2 className="text-[15px] font-bold text-ink-900">
				{edit.id ? t("roles.editTitle", { id: edit.id }) : t("roles.new")}
			</h2>
			<fieldset disabled={busy} className="m-0 min-w-0 space-y-4 border-0 p-0">
				<Section title={t("roles.group.identity")}>
					<Field label={t("roles.name")}>
						{(id) => (
							<>
								<input
									id={id}
									name="name"
									required
									pattern={"[a-zA-Z0-9_\\-]{1,64}"}
									disabled={!!edit.id}
									defaultValue={edit.id}
									className={field}
								/>
							</>
						)}
					</Field>
					<Field label={t("roles.base")}>
						{(id) => (
							<>
								<Select
									id={id}
									value={base}
									disabled={!!edit.id && !edit.id.includes(":")}
									onChange={(e) => {
										const next = e.target.value as SubagentBase;
										const following = SUBAGENT_BASE_TOOLS[next];
										// An untouched selection follows the base role; a customized one only loses what the new base forbids.
										setTools(sameTools(tools, defaults) ? [...following] : tools.filter((n) => following.includes(n)));
										if (next !== "coder") setIsolation("shared");
										setBase(next);
									}}
								>
									{SUBAGENT_BASES.map((name) => (
										<option key={name}>{name}</option>
									))}
								</Select>
							</>
						)}
					</Field>
					<label className="flex items-center gap-2 text-sm text-ink-800 sm:col-span-2">
						<input name="enabled" type="checkbox" defaultChecked={p.enabled} className="size-4 accent-sakura-600" />
						{t("roles.on")}
					</label>
				</Section>
				<Section title={t("roles.group.prompt")}>
					<Field label={t("roles.description")} wide>
						{(id) => (
							<>
								<input id={id} className={field} name="description" maxLength={512} defaultValue={p.description} />
							</>
						)}
					</Field>
					<Field label={t("roles.prompt")} wide>
						{(id) => (
							<>
								<textarea
									id={id}
									name="prompt"
									rows={7}
									className={`${field} font-mono text-xs leading-relaxed`}
									maxLength={32768}
									defaultValue={p.prompt}
								/>
							</>
						)}
					</Field>
				</Section>
				<Section title={t("roles.group.model")}>
					<Field label={t("roles.model")}>
						{(id) => (
							<>
								<Select id={id} name="model" defaultValue={currentModel}>
									<option value="">{t("roles.inherit")}</option>
									{p.model && !known && (
										<option disabled value={currentModel}>
											{p.model.modelId}
										</option>
									)}
									{models.map((m) => (
										<option
											key={JSON.stringify([m.provider, m.modelId])}
											disabled={!m.available}
											value={JSON.stringify([m.provider, m.modelId])}
										>
											{m.provider} · {m.name}
										</option>
									))}
								</Select>
							</>
						)}
					</Field>
					<Field label={t("roles.thinking")}>
						{(id) => (
							<>
								<Select id={id} name="thinking" defaultValue={p.thinking ?? ""}>
									<option value="">{t("roles.inherit")}</option>
									{THINKING.map((level) => (
										<option key={level}>{level}</option>
									))}
								</Select>
							</>
						)}
					</Field>
				</Section>
				<Section title={t("roles.group.limits")}>
					<ToolPicker options={options} defaults={defaults} value={tools} onChange={setTools} />
					<Field label={t("roles.turns")}>
						{(id) => (
							<>
								<input
									id={id}
									type="number"
									name="turns"
									className={field}
									min={1}
									placeholder={t("roles.inherit")}
									defaultValue={p.maxTurns}
								/>
							</>
						)}
					</Field>
					<Field label={t("roles.isolation")}>
						{(id) => (
							<>
								<Select
									id={id}
									name="isolation"
									value={base === "coder" ? isolation : "shared"}
									disabled={base !== "coder"}
									onChange={(e) => setIsolation(e.target.value === "worktree" ? "worktree" : "shared")}
								>
									<option value="shared">{t("roles.isolation.shared")}</option>
									<option value="worktree">{t("roles.isolation.worktree")}</option>
								</Select>
								<p className="mt-1.5 text-xs text-ink-500">
									{t(base === "coder" ? "roles.isolationHint" : "roles.isolationDisabledHint")}
								</p>
							</>
						)}
					</Field>
					<p className="flex items-start gap-2 text-xs text-ink-600 sm:col-span-2">
						<Icon name="info" size={14} className="mt-0.5 shrink-0 text-tianyi-700" />
						{t("roles.rules")}
					</p>
				</Section>
				{edit.id.startsWith("project:") && (
					<div className="flex flex-wrap items-center gap-3 rounded-2xl border border-sakura-300 bg-sakura-50 p-4 text-sm">
						<Pill tone={edit.trusted ? "on" : "warn"}>{t(edit.trusted ? "roles.trusted" : "roles.untrusted")}</Pill>
						<span className="min-w-0 flex-1 basis-56 text-xs text-ink-700">
							{t(props.changed ? "roles.changed" : "roles.review")}
						</span>
						<button type="button" className={secondary} disabled={props.changed} onClick={props.onTrust}>
							{t(edit.trusted ? "roles.revoke" : "roles.trust")}
						</button>
					</div>
				)}
			</fieldset>
			{props.error && (
				<p
					role="alert"
					className="flex items-center gap-2 rounded-xl border border-sakura-300 bg-sakura-50 px-4 py-3 text-sm text-sakura-900"
				>
					<Icon name="alert" size={16} className="shrink-0" />
					{t("roles.failed")}
				</p>
			)}
			<div className="flex flex-wrap items-center gap-2 pt-1">
				<button type="submit" disabled={busy} className={primary}>
					{t("roles.save")}
				</button>
				<button className={secondary} disabled={busy} type="button" onClick={props.onCancel}>
					{t("roles.cancel")}
				</button>
			</div>
		</form>
	);
}

export function RoleSettings() {
	const t = useT();
	const { phase, models, workspaces } = useNekoState();
	const [level, setLevel] = useState<"user" | "project">("user");
	const [chosen, setChosen] = useState("");
	const workspaceId = useId();
	const [snapshot, setSnapshot] = useState<Snapshot>();
	const [edit, setEdit] = useState<WireRole>();
	// What the open form was read from: trust may only bind to the version the user reviewed, and the draft belongs to
	// the project it was opened in even if the project list changes underneath it.
	const [opened, setOpened] = useState<{ version: string; workspace: string }>();
	const [busy, setBusy] = useState(false);
	const [loadFailed, setLoadFailed] = useState(false);
	const [saveFailed, setSaveFailed] = useState(false);
	const [saved, setSaved] = useState(false);
	const refresh = useRef<() => Promise<void>>(async () => {});
	const top = useRef<HTMLElement>(null);
	const editing = !!edit;
	const service = phase === "ready" ? appActions.roles?.() : undefined;
	// A project that was removed or never picked falls back to the first one, so project scope always names a workspace.
	const workspace =
		level === "project" ? ((workspaces.find((w) => w.path === chosen) ?? workspaces[0])?.path ?? "") : "";
	const noProject = level === "project" && !workspace;
	const scope = level === "project" ? "project:" : "user:";
	const location = workspace ? { workspace } : {};
	const draftLocation = opened ? (opened.workspace ? { workspace: opened.workspace } : {}) : location;

	useEffect(() => {
		setSnapshot(undefined);
		setLoadFailed(false);
		if (!service) return;
		let disposed = false;
		let running = false;
		let again = false;
		// Reads that arrive while one is in flight collapse into one follow-up read, so a save never shows a stale list.
		const load = async () => {
			if (running) {
				again = true;
				return;
			}
			running = true;
			try {
				do {
					again = false;
					try {
						const value = await service.read(workspace ? { workspace } : {});
						if (disposed) return;
						setSnapshot(value);
						setLoadFailed(false);
					} catch {
						if (!disposed) setLoadFailed(true);
					}
				} while (again && !disposed);
			} finally {
				running = false;
			}
		};
		refresh.current = load;
		// The subscription delivers the current value at once when it is hydrated, which already covers the first read.
		let delivered = false;
		const stop = subscribeState(service.snapshot, () => {
			delivered = true;
			void load();
		});
		if (!delivered) void load();
		return () => {
			disposed = true;
			stop();
		};
	}, [service, workspace]);

	// The list and the form are different heights, so a view switch would otherwise leave the page scrolled mid-way.
	// biome-ignore lint/correctness/useExhaustiveDependencies: only the switch between list and form matters
	useEffect(() => {
		top.current?.scrollIntoView?.({ block: "start" });
	}, [editing]);

	async function run(fn: (api: NekoRoles) => Promise<unknown>) {
		if (!service || busy) return;
		setBusy(true);
		setSaveFailed(false);
		setSaved(false);
		try {
			await fn(service);
			setEdit(undefined);
			setSaved(true);
			await refresh.current();
		} catch {
			setSaveFailed(true);
			await syncEdit(service);
		} finally {
			setBusy(false);
		}
	}
	// A failed save usually means the file changed elsewhere; adopt its current version so a retry keeps the draft.
	async function syncEdit(api: NekoRoles) {
		const current = edit;
		if (!current?.id) return;
		try {
			const next = await api.read(draftLocation);
			if ((opened?.workspace ?? workspace) === workspace) setSnapshot(next);
			const fresh = next.entries.find((entry) => entry.id === current.id);
			if (fresh)
				setEdit((prev) => (prev?.id === fresh.id ? { ...prev, version: fresh.version, trusted: fresh.trusted } : prev));
		} catch {
			// The retry will report the failure again.
		}
	}
	async function changeTrust(entry: WireRole) {
		if (!service || busy) return;
		setBusy(true);
		setSaveFailed(false);
		setSaved(false);
		try {
			await service.change({
				...draftLocation,
				id: entry.id,
				version: opened?.version ?? entry.version,
				action: entry.trusted ? "revoke" : "trust",
			});
			await syncEdit(service);
		} catch {
			setSaveFailed(true);
		} finally {
			setBusy(false);
		}
	}
	function open(entry: WireRole) {
		setSaved(false);
		setSaveFailed(false);
		setOpened({ version: entry.version, workspace });
		setEdit(entry);
	}

	const policy = snapshot?.policy;
	const entries = snapshot?.entries ?? [];
	const mine = entries.filter((e) => e.id.startsWith(scope));
	const cardFor = (entry: WireRole) => (
		<RoleCard
			key={entry.id}
			entry={entry}
			models={models}
			onEdit={() => open(entry)}
			onCopy={() => open({ ...blank, profile: entry.profile })}
			onDelete={() => {
				const builtin = !entry.id.includes(":");
				if (window.confirm(t(builtin ? "roles.reset" : "roles.confirm")))
					void run((api) => api.change({ ...location, id: entry.id, version: entry.version, action: "delete" }));
			}}
		/>
	);

	return (
		<main className="mx-auto w-full min-w-0 max-w-4xl space-y-6 px-5 py-6 text-ink-900">
			<header ref={top} className="scroll-mt-16">
				<div className="flex flex-wrap items-center gap-x-3 gap-y-2">
					<h1 className="text-xl font-bold">{t("settings.menu.roles")}</h1>
					<span className="ml-auto text-xs text-ink-500">
						{phase === "ready" ? t("common.connected") : t("common.connecting")}
					</span>
				</div>
				<p className="mt-1 text-sm text-ink-500">{t("roles.hint")}</p>
			</header>
			{saved && !edit && (
				<output
					aria-live="polite"
					className="flex items-center gap-2 rounded-xl border border-tianyi-200 bg-tianyi-50 px-4 py-2.5 text-sm text-tianyi-900"
				>
					<Icon name="check" size={14} className="shrink-0" />
					{t("roles.saved")}
				</output>
			)}
			{(loadFailed || (saveFailed && !edit)) && (
				<div
					role="alert"
					className="flex flex-wrap items-center gap-3 rounded-xl border border-sakura-300 bg-sakura-50 px-4 py-3 text-sm text-sakura-900"
				>
					<Icon name="alert" size={16} className="shrink-0" />
					<span className="min-w-0 flex-1">{t(loadFailed ? "roles.unavailable" : "roles.failed")}</span>
					{loadFailed && (
						<button type="button" className={secondary} onClick={() => void refresh.current()}>
							{t("roles.reload")}
						</button>
					)}
				</div>
			)}
			{!snapshot && !loadFailed && (
				<p className="text-sm text-ink-500">{t(service ? "common.loading" : "roles.unavailable")}</p>
			)}
			{edit ? (
				<RoleForm
					edit={edit}
					models={models}
					scope={scope}
					busy={busy}
					error={saveFailed}
					onInvalid={() => setSaveFailed(true)}
					changed={opened !== undefined && edit.version !== opened.version}
					onTrust={() => void changeTrust(edit)}
					onCancel={() => {
						setEdit(undefined);
						setSaveFailed(false);
					}}
					onSave={(id, profile) =>
						void run((api) => api.change({ ...draftLocation, id, version: edit.version, action: "save", profile }))
					}
				/>
			) : (
				snapshot && (
					<>
						{policy && (
							<section className={card} aria-labelledby="roles-policy">
								<div className="flex flex-wrap items-center justify-between gap-2">
									<h2 id="roles-policy" className="text-[15px] font-bold text-ink-900">
										{t("roles.policy")}
									</h2>
									<Pill tone={policy.enabled ? "on" : "off"}>{t(policy.enabled ? "roles.on" : "roles.off")}</Pill>
								</div>
								<p className="mt-1 text-xs text-ink-500">{t("roles.policyHint")}</p>
								<form
									key={policy.revision}
									className="mt-4 space-y-4"
									onSubmit={(e) => {
										e.preventDefault();
										const form = new FormData(e.currentTarget);
										void run((api) =>
											api.policy({
												revision: policy.revision,
												enabled: form.has("enabled"),
												limit: Number(form.get("limit")),
												mode: form.get("mode") === "background" ? "background" : "foreground",
											}),
										);
									}}
								>
									<fieldset disabled={busy} className="m-0 grid min-w-0 gap-4 border-0 p-0 sm:grid-cols-2">
										<label className="flex items-center gap-2 text-sm text-ink-800 sm:col-span-2">
											<input
												type="checkbox"
												name="enabled"
												defaultChecked={policy.enabled}
												className="size-4 accent-sakura-600"
											/>
											{t("roles.enabled")}
										</label>
										<Field label={t("roles.limit")}>
											{(id) => (
												<>
													<input
														id={id}
														className={field}
														name="limit"
														type="number"
														required
														min="1"
														defaultValue={policy.limit}
													/>
													<span className="mt-1 block text-xs text-ink-500">{t("roles.limitHint")}</span>
												</>
											)}
										</Field>
										<Field label={t("roles.mode")}>
											{(id) => (
												<>
													<Select id={id} name="mode" defaultValue={policy.mode}>
														{(["background", "foreground"] as const).map((m) => (
															<option key={m} value={m}>
																{t(`roles.${m}`)}
															</option>
														))}
													</Select>
													<span className="mt-1 block text-xs text-ink-500">{t("roles.modeHint")}</span>
												</>
											)}
										</Field>
									</fieldset>
									<div className="flex flex-wrap items-center gap-3">
										<button className={primary} type="submit" disabled={busy}>
											{t("roles.save")}
										</button>
									</div>
								</form>
							</section>
						)}
						<section className="space-y-5" aria-labelledby="roles-list">
							<div className="flex flex-wrap items-end justify-between gap-3">
								<div className="min-w-0">
									<h2 id="roles-list" className="text-[15px] font-bold text-ink-900">
										{t("roles.rolesTitle")}
									</h2>
									<p className="mt-0.5 text-xs text-ink-500">{t("roles.scopeHint")}</p>
								</div>
								<button className={primary} type="button" disabled={busy || noProject} onClick={() => open(blank)}>
									<Icon name="plus" size={14} />
									{t("roles.new")}
								</button>
							</div>
							<div className="flex flex-wrap items-end gap-x-4 gap-y-3">
								<div role="radiogroup" aria-label={t("roles.scope")}>
									<span className="block text-xs font-medium text-ink-600">{t("roles.scope")}</span>
									<div className="mt-1 inline-flex gap-1 rounded-full border border-sakura-200 bg-surface p-1">
										{(["user", "project"] as const).map((item) => (
											<label key={item} className="choice-focus cursor-pointer rounded-full">
												<input
													type="radio"
													name="roles-scope"
													value={item}
													className="peer sr-only"
													checked={level === item}
													disabled={busy}
													onChange={() => {
														setLevel(item);
														setSaveFailed(false);
													}}
												/>
												<span
													className={`${chip} border-transparent px-4 py-1.5 font-medium ${
														level === item ? "bg-tianyi-50 text-tianyi-800" : "text-ink-600 hover:bg-sakura-50"
													}`}
												>
													{t(`roles.${item}`)}
												</span>
											</label>
										))}
									</div>
								</div>
								{level === "project" && workspaces.length > 0 && (
									<div className="min-w-48 max-w-full flex-1 text-sm sm:max-w-md">
										<label htmlFor={workspaceId} className="text-xs font-medium text-ink-600">
											{t("roles.workspace")}
										</label>
										<div className="mt-1">
											<Select
												id={workspaceId}
												value={workspace}
												disabled={busy}
												onChange={(e) => {
													setChosen(e.target.value);
													setSaveFailed(false);
												}}
											>
												{workspaces.map((w) => (
													<option key={w.path} value={w.path}>
														{w.path}
													</option>
												))}
											</Select>
										</div>
									</div>
								)}
							</div>
							{noProject ? (
								<p className="rounded-2xl border border-dashed border-sakura-200 px-4 py-6 text-center text-sm text-ink-500">
									{t("roles.noProject")}
								</p>
							) : (
								<>
									<RoleGroup title={t("roles.builtin")} hint={t("roles.builtinHint")}>
										<div className="grid gap-3 md:grid-cols-2">
											{entries.filter((e) => !e.id.includes(":")).map(cardFor)}
										</div>
									</RoleGroup>
									<RoleGroup title={t(`roles.${level}`)}>
										{mine.length ? (
											<div className="grid gap-3 md:grid-cols-2">{mine.map(cardFor)}</div>
										) : (
											<p className="rounded-2xl border border-dashed border-sakura-200 px-4 py-6 text-center text-sm text-ink-500">
												{t("roles.empty")}
											</p>
										)}
									</RoleGroup>
								</>
							)}
						</section>
					</>
				)
			)}
		</main>
	);
}
