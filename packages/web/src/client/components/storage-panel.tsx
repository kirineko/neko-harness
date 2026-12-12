import { useEffect, useRef, useState } from "react";
import type { StorageSelection, StorageSummary } from "../lib/contract";
import { formatDateTime } from "../lib/i18n/format.ts";
import { useT } from "../lib/i18n/index.ts";
import {
	formatSize,
	lastPageStart,
	storageMessage,
	storageTotals,
	storageUsage,
	WORKSPACE_VIEW_SIZE,
} from "../lib/storage-view.ts";
import { Icon } from "./primitives";
import { PurgeModal, VacuumModal } from "./storage-dialogs";
import { BTN, BTN_DANGER, CARD, FIELD, Loading, Notice, Pager, type StorageApi } from "./storage-ui";
import { WorkspaceItem } from "./storage-workspace";

export type { StorageApi } from "./storage-ui";

export function StoragePanel({ connect, ready }: { connect: () => StorageApi; ready: boolean }) {
	const t = useT();
	const [summary, setSummary] = useState<StorageSummary>();
	const [search, setSearch] = useState("");
	const [error, setError] = useState<unknown>();
	const [refresh, setRefresh] = useState(0);
	const [loading, setLoading] = useState(false);
	const [path, setPath] = useState("");
	const [offset, setOffset] = useState(0);
	const list = useRef<HTMLElement>(null);
	const [request, setRequest] = useState<StorageSelection>();
	const [vacuum, setVacuum] = useState(false);
	const [notice, setNotice] = useState("");
	const reload = () => setRefresh((x) => x + 1);
	// biome-ignore lint/correctness/useExhaustiveDependencies: manual refresh invalidates the previous request
	useEffect(() => {
		let live = true;
		setError(undefined);
		if (!ready) {
			setSummary(undefined);
			setLoading(false);
			return;
		}
		setLoading(true);
		void Promise.resolve()
			.then(() => connect().summary())
			.then(
				(s) => {
					if (!live) return;
					setSummary(s);
					setLoading(false);
				},
				(e) => {
					if (!live) return;
					setError(e);
					setLoading(false);
				},
			);
		return () => {
			live = false;
		};
	}, [connect, ready, refresh]);
	const needle = search.trim().toLowerCase();
	const groups = summary?.groups.filter((g) => g.path.toLowerCase().includes(needle)) ?? [];
	// A refresh can shrink the list; clamp here so the view never ends up past the last page.
	const start = Math.min(offset, lastPageStart(groups.length, WORKSPACE_VIEW_SIZE));
	const visible = groups.slice(start, start + WORKSPACE_VIEW_SIZE);
	const totals = summary ? storageTotals(summary.groups) : undefined;
	const usage = summary ? storageUsage(summary.files, summary.free) : undefined;
	const maintained = (text: string) => {
		setNotice(text);
		setRequest(undefined);
		setVacuum(false);
		setSummary(undefined);
	};
	return (
		<main className="mx-auto w-full max-w-4xl space-y-5 px-5 py-6 text-sm text-ink-900">
			<header>
				<div className="flex flex-wrap items-center gap-x-3 gap-y-2">
					<h1 className="text-xl font-bold">{t("settings.menu.storage")}</h1>
					<div className="ml-auto flex flex-wrap items-center gap-x-3 gap-y-2">
						{summary && (
							<span className="text-xs text-ink-500">
								{t("storage.updated", { time: formatDateTime(summary.time) })}
							</span>
						)}
						<button type="button" className={BTN} disabled={!ready} onClick={reload}>
							<Icon name="reset" size={14} className={loading ? "animate-spin" : undefined} />
							{t("storage.refresh")}
						</button>
					</div>
				</div>
				<p className="mt-1 text-ink-500">{t("storage.intro")}</p>
			</header>
			{vacuum && <VacuumModal connect={connect} close={() => setVacuum(false)} done={maintained} />}
			{request && (
				<PurgeModal connect={connect} selection={request} close={() => setRequest(undefined)} done={maintained} />
			)}
			{notice && (
				<Notice tone="success" onDismiss={() => setNotice("")}>
					{notice}
				</Notice>
			)}
			{error != null ? (
				<Notice tone="error">{storageMessage(t, error)}</Notice>
			) : !ready || !summary || !totals || !usage ? (
				<Loading label={t(ready ? "common.loading" : "common.connecting")} />
			) : (
				<>
					<section className={`${CARD} p-5`} aria-label={t("settings.menu.storage")}>
						<div className="flex flex-wrap items-end justify-between gap-x-8 gap-y-3">
							<div>
								<p className="text-xs text-ink-500">{t("storage.total")}</p>
								<p className="mt-0.5 text-3xl font-bold tabular-nums">{formatSize(usage.total)}</p>
							</div>
							<dl className="m-0 flex gap-6">
								{[
									[t("storage.groups"), totals.workspaces],
									[t("storage.sessions"), totals.sessions],
									[t("storage.archived"), totals.archived],
								].map(([label, value]) => (
									<div key={label}>
										<dt className="text-xs text-ink-500">{label}</dt>
										<dd className="m-0 mt-0.5 text-lg font-semibold tabular-nums">{value}</dd>
									</div>
								))}
							</dl>
						</div>
						<div aria-hidden="true" className="mt-4 flex h-2 overflow-hidden rounded-full bg-ink-100">
							<span className="bg-sakura-500" style={{ flex: `${usage.live} 1 0` }} />
							<span className="bg-tianyi-400" style={{ flex: `${usage.reusable} 1 0` }} />
							<span className="bg-ink-300" style={{ flex: `${usage.logs} 1 0` }} />
						</div>
						<ul className="m-0 mt-3 flex list-none flex-wrap gap-x-5 gap-y-1.5 p-0 text-xs text-ink-600">
							<li className="flex items-center gap-1.5">
								<span aria-hidden="true" className="size-2.5 rounded-full bg-sakura-500" />
								{t("storage.used")}
								<strong className="tabular-nums text-ink-900">{formatSize(usage.live)}</strong>
							</li>
							<li className="flex items-center gap-1.5">
								<span aria-hidden="true" className="size-2.5 rounded-full bg-tianyi-400" />
								{t("storage.free")}
								<strong className="tabular-nums text-ink-900">{formatSize(usage.reusable)}</strong>
							</li>
							<li className="flex flex-wrap items-center gap-x-1.5">
								<span aria-hidden="true" className="size-2.5 rounded-full bg-ink-300" />
								{t("storage.logs")}
								<strong className="tabular-nums text-ink-900">{formatSize(usage.logs)}</strong>
								<span className="text-ink-500">
									(WAL {formatSize(summary.files.wal)} · SHM {formatSize(summary.files.shm)} · Journal{" "}
									{formatSize(summary.files.journal)})
								</span>
							</li>
						</ul>
						<div className="mt-4 flex flex-wrap items-center gap-x-4 gap-y-3 border-t border-sakura-100 pt-4">
							<p className="m-0 min-w-56 flex-1 text-xs text-ink-500">{t("storage.vacuumHint")}</p>
							<button type="button" className={BTN} onClick={() => setVacuum(true)}>
								<Icon name="layers" size={14} />
								{t("storage.vacuum")}
							</button>
						</div>
					</section>
					<section ref={list} aria-labelledby="storage-groups" className="scroll-mt-4">
						<div className="mb-3 flex flex-wrap items-center gap-x-3 gap-y-2">
							<h2 id="storage-groups" className="text-lg font-bold text-ink-900">
								{t("storage.groups")} <span className="font-medium text-ink-500 tabular-nums">{groups.length}</span>
							</h2>
							<div className="ml-auto flex min-w-0 flex-1 flex-wrap items-center justify-end gap-2 sm:flex-none">
								<label className="relative block min-w-0 flex-1 sm:w-64 sm:flex-none">
									<Icon
										name="search"
										size={15}
										className="pointer-events-none absolute top-1/2 left-3 -translate-y-1/2 text-ink-400"
									/>
									<input
										type="search"
										className={`${FIELD} w-full pl-9`}
										aria-label={t("storage.search")}
										placeholder={t("storage.search")}
										value={search}
										onChange={(e) => {
											const next = e.target.value.trim().toLowerCase();
											const first = summary.groups
												.filter((g) => g.path.toLowerCase().includes(next))
												.slice(0, WORKSPACE_VIEW_SIZE);
											if (path && !first.some((g) => g.path === path)) setPath("");
											setOffset(0);
											setSearch(e.target.value);
										}}
									/>
								</label>
								<button
									type="button"
									className={`${BTN_DANGER} h-10`}
									disabled={!totals.archived}
									onClick={() => setRequest({ revision: summary.revision, archived: true })}
								>
									<Icon name="archive" size={14} />
									{t("storage.cleanAll")}
								</button>
							</div>
						</div>
						{groups.length ? (
							<ul className="m-0 list-none space-y-2.5 p-0">
								{visible.map((g) => (
									<WorkspaceItem
										key={g.path}
										group={g}
										totalBytes={totals.bytes}
										open={path === g.path}
										toggle={() => setPath(path === g.path ? "" : g.path)}
										revision={summary.revision}
										refreshing={loading}
										connect={connect}
										reload={reload}
										purge={setRequest}
									/>
								))}
							</ul>
						) : (
							<p className={`${CARD} px-4 py-10 text-center text-ink-500`}>{t("storage.empty")}</p>
						)}
						{groups.length > WORKSPACE_VIEW_SIZE && (
							<div className="mt-3">
								<Pager
									label={t("storage.groups")}
									total={groups.length}
									offset={start}
									size={WORKSPACE_VIEW_SIZE}
									move={(next) => {
										setPath("");
										setOffset(next);
										list.current?.scrollIntoView?.({ block: "start" });
									}}
								/>
							</div>
						)}
					</section>
				</>
			)}
		</main>
	);
}
