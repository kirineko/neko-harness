import { type ComponentProps, useEffect, useId, useRef, useState } from "react";
import type { StorageList, StorageSelection } from "../lib/contract";
import { formatDateTime } from "../lib/i18n/format.ts";
import { useT } from "../lib/i18n/index.ts";
import {
	formatSize,
	gatewayOffset,
	lastPageStart,
	SESSION_VIEW_SIZE,
	type StorageGroup,
	sharePercent,
	splitPath,
	storageMessage,
} from "../lib/storage-view.ts";
import { Icon } from "./primitives";
import { BTN, BTN_DANGER, FIELD, Notice, Pager, PathText, Pill, SelectField, type StorageApi } from "./storage-ui";

const DAY = 86_400_000;

/** One workspace in the accordion: the header is always visible, the session history opens right underneath it. */
export function WorkspaceItem({
	group,
	totalBytes,
	open,
	toggle,
	revision,
	refreshing,
	connect,
	reload,
	purge,
}: {
	group: StorageGroup;
	totalBytes: number;
	open: boolean;
	toggle: () => void;
	revision: number;
	refreshing: boolean;
	connect: () => StorageApi;
	reload: () => void;
	purge: (selection: StorageSelection) => void;
}) {
	const t = useT();
	const id = useId();
	const root = useRef<HTMLLIElement>(null);
	const { dir, name } = splitPath(group.path);
	const percent = sharePercent(group.bytes, totalBytes);
	// Opening a workspace far down the list would otherwise leave its header (and the history under it) off screen.
	useEffect(() => {
		const item = root.current;
		if (!open || !item || typeof item.scrollIntoView !== "function") return;
		const top = item.getBoundingClientRect().top;
		if (top < 64 || top > window.innerHeight * 0.6) item.scrollIntoView({ block: "start" });
	}, [open]);
	return (
		<li
			ref={root}
			className={`scroll-mt-16 overflow-clip rounded-2xl border bg-surface ${
				open ? "border-sakura-300 shadow-soft" : "border-sakura-200"
			}`}
		>
			<h3 className="m-0 font-normal">
				<button
					type="button"
					id={`${id}-toggle`}
					aria-expanded={open}
					aria-controls={`${id}-panel`}
					onClick={toggle}
					className="focus-neko group grid w-full grid-cols-[auto_minmax(0,1fr)_auto] items-center gap-x-2.5 px-3 py-3 text-left hover:bg-sakura-50 sm:grid-cols-[auto_auto_minmax(0,1fr)_auto] sm:gap-x-3 sm:px-4"
				>
					<Icon
						name="chevron"
						size={18}
						className="-rotate-90 text-ink-500 transition-transform group-aria-expanded:rotate-0"
					/>
					<span className="hidden size-8 items-center justify-center rounded-lg bg-ink-100 text-ink-600 group-aria-expanded:bg-sakura-100 group-aria-expanded:text-sakura-800 sm:inline-flex">
						<Icon name="folder" size={16} />
					</span>
					<span className="min-w-0">
						<span className="block text-sm [overflow-wrap:anywhere]">
							<span className="text-ink-500">
								<PathText path={dir} />
							</span>
							<span className="font-semibold text-ink-900">
								<PathText path={name} />
							</span>
						</span>
						<span className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-ink-500">
							<span>
								{t("storage.sessions")} {group.count} · {t("storage.archived")} {group.archived}
							</span>
							{group.removed && <Pill>{t("storage.removed")}</Pill>}
							{group.missing && <Pill tone="danger">{t("storage.missing")}</Pill>}
						</span>
						<span aria-hidden="true" className="mt-2 block h-1 overflow-hidden rounded-full bg-ink-100">
							<span className="block h-full rounded-full bg-sakura-400" style={{ width: `${percent}%` }} />
						</span>
					</span>
					<span className="text-right tabular-nums">
						<span className="block text-sm font-semibold text-ink-900">{formatSize(group.bytes)}</span>
						<span className="block text-xs text-ink-500">
							{t("storage.history")} · {percent}%
						</span>
					</span>
				</button>
			</h3>
			{open && (
				<section
					id={`${id}-panel`}
					aria-labelledby={`${id}-toggle`}
					className="border-t border-sakura-100 bg-base/70 p-3 sm:p-4"
				>
					<Details
						refreshing={refreshing}
						group={group}
						revision={revision}
						connect={connect}
						reload={reload}
						purge={purge}
					/>
				</section>
			)}
		</li>
	);
}

type Order = "bytes" | "activity";

function Details({
	group,
	revision,
	refreshing,
	connect,
	reload,
	purge,
}: {
	group: StorageGroup;
	revision: number;
	refreshing: boolean;
	connect: () => StorageApi;
	reload: () => void;
	purge: (selection: StorageSelection) => void;
}) {
	const t = useT();
	const path = group.path;
	// The gateway returns up to STORAGE_PAGE_SIZE sessions per request; the view pages through that chunk
	// SESSION_VIEW_SIZE at a time and only asks again once the page crosses into another chunk.
	const [loaded, setLoaded] = useState<{ revision: number; chunk: number; list: StorageList }>();
	const [error, setError] = useState<unknown>();
	const [loading, setLoading] = useState(true);
	const [selected, setSelected] = useState<number[]>([]);
	const [offset, setOffset] = useState(0);
	const [search, setSearch] = useState("");
	const [status, setStatus] = useState("");
	const [days, setDays] = useState("");
	const [before, setBefore] = useState(0);
	const [order, setOrder] = useState<Order>("bytes");
	const [restoreError, setRestoreError] = useState<unknown>();
	const [saving, setSaving] = useState(false);
	const pageBox = useRef<HTMLInputElement>(null);
	const shown = useRef(0);
	const chunk = gatewayOffset(offset);
	const reset = () => {
		setOffset(0);
		setSelected([]);
	};
	const locked = refreshing || loading || saving || loaded?.revision !== revision || loaded.chunk !== chunk;
	// biome-ignore lint/correctness/useExhaustiveDependencies: selections belong to a single storage revision
	useEffect(() => {
		setSelected([]);
		setRestoreError(undefined);
	}, [revision]);
	useEffect(() => {
		let live = true;
		setError(undefined);
		setLoading(true);
		void Promise.resolve()
			.then(() =>
				connect().list({
					revision,
					path,
					search,
					order,
					offset: chunk,
					...(status ? { archived: status === "archived" } : {}),
					...(before ? { before } : {}),
				}),
			)
			.then(
				(list) => {
					if (!live) return;
					setLoaded({ revision, chunk, list });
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
	}, [connect, revision, path, search, status, before, order, chunk]);
	const list = loaded?.list;
	const ready = loaded?.chunk === chunk;
	// While the next chunk loads, the previous page stays on screen instead of showing the wrong rows.
	useEffect(() => {
		if (ready) shown.current = offset;
	});
	const from = ready ? offset : shown.current;
	const rows = loaded ? loaded.list.items.slice(from - loaded.chunk, from - loaded.chunk + SESSION_VIEW_SIZE) : [];
	useEffect(() => {
		if (!list || !ready) return;
		const last = lastPageStart(list.total, SESSION_VIEW_SIZE);
		if (offset > last) setOffset(last);
	}, [list, ready, offset]);
	const restore = async (id: number) => {
		setRestoreError(undefined);
		setSaving(true);
		try {
			await connect().restore({ id });
			reload();
		} catch (e) {
			setRestoreError(e);
		} finally {
			setSaving(false);
		}
	};
	const pickable = rows.filter((x) => !x.busy).map((x) => x.id);
	const picked = pickable.filter((id) => selected.includes(id)).length;
	useEffect(() => {
		if (pageBox.current) pageBox.current.indeterminate = picked > 0 && picked < pickable.length;
	}, [picked, pickable.length]);
	const togglePage = () =>
		setSelected((ids) =>
			picked === pickable.length && picked > 0
				? ids.filter((id) => !pickable.includes(id))
				: [...ids, ...pickable.filter((id) => !ids.includes(id))],
		);
	return (
		<div className="space-y-3">
			<div className="grid gap-2 sm:grid-cols-[minmax(0,1fr)_repeat(3,9.5rem)]">
				<label className="relative block min-w-0">
					<Icon
						name="search"
						size={15}
						className="pointer-events-none absolute top-1/2 left-3 -translate-y-1/2 text-ink-400"
					/>
					<input
						type="search"
						className={`${FIELD} w-full pl-9`}
						value={search}
						placeholder={t("storage.filter")}
						aria-label={t("storage.filter")}
						onChange={(e) => {
							reset();
							setSearch(e.target.value);
						}}
					/>
				</label>
				<div className="grid grid-cols-2 gap-2 sm:contents">
					<SelectField
						label={t("storage.statusLabel")}
						value={status}
						onChange={(value) => {
							reset();
							setStatus(value);
						}}
					>
						<option value="">{t("storage.all")}</option>
						<option value="archived">{t("storage.archived")}</option>
						<option value="normal">{t("storage.normal")}</option>
					</SelectField>
					<SelectField
						label={t("storage.timeLabel")}
						value={days}
						onChange={(value) => {
							reset();
							setDays(value);
							setBefore(value ? Date.now() - Number(value) * DAY : 0);
						}}
					>
						<option value="">{t("storage.anytime")}</option>
						{[30, 90, 180].map((n) => (
							<option key={n} value={n}>
								{t("storage.days", { n })}
							</option>
						))}
					</SelectField>
					<SelectField
						className="col-span-2 sm:col-span-1"
						label={t("storage.sortLabel")}
						value={order}
						onChange={(value) => {
							setOffset(0);
							setOrder(value === "bytes" ? "bytes" : "activity");
						}}
					>
						<option value="bytes">{t("storage.size")}</option>
						<option value="activity">{t("storage.activity")}</option>
					</SelectField>
				</div>
			</div>
			{restoreError != null && (
				<Notice tone="error" onDismiss={() => setRestoreError(undefined)}>
					{storageMessage(t, restoreError)}
				</Notice>
			)}
			{error != null ? (
				<Notice tone="error">{storageMessage(t, error)}</Notice>
			) : !list ? (
				<p className="flex items-center gap-2 py-6 text-ink-500">
					<Icon name="spinner" size={15} className="animate-spin" />
					{t("common.loading")}
				</p>
			) : (
				<div aria-busy={loading} className="overflow-hidden rounded-xl border border-sakura-200 bg-surface">
					<div className="flex flex-wrap items-center gap-x-3 gap-y-2 border-b border-sakura-100 bg-sakura-50/60 px-3 py-2">
						<label className="flex cursor-pointer items-center gap-2.5">
							<input
								ref={pageBox}
								type="checkbox"
								className="size-4 accent-sakura-600"
								aria-label={t("storage.selectPage")}
								disabled={!pickable.length || locked}
								checked={picked > 0 && picked === pickable.length}
								onChange={togglePage}
							/>
							<span className="text-sm font-medium tabular-nums">{t("storage.selected", { n: selected.length })}</span>
						</label>
						<span className="text-xs text-ink-500 tabular-nums">
							{t("storage.sessions")} {list.total}
						</span>
						<button
							type="button"
							className={`${BTN_DANGER} ml-auto`}
							disabled={locked || !selected.length}
							onClick={() => purge({ revision, ids: selected })}
						>
							<Icon name="trash" size={14} />
							{t("storage.delete")}
						</button>
					</div>
					{!list.total ? (
						<p className="px-4 py-8 text-center text-ink-500">{t("storage.empty")}</p>
					) : (
						<ul className={`m-0 list-none divide-y divide-sakura-100 p-0 ${loading ? "opacity-60" : ""}`}>
							{rows.map((x) => (
								<li
									key={x.id}
									className={`flex flex-wrap items-center gap-x-3 gap-y-2 px-3 py-2.5 ${
										selected.includes(x.id) ? "bg-sakura-50" : ""
									}`}
								>
									<label className="flex min-w-0 flex-1 basis-56 cursor-pointer items-start gap-2.5">
										<input
											type="checkbox"
											className="mt-1 size-4 shrink-0 accent-sakura-600"
											disabled={x.busy || locked}
											checked={selected.includes(x.id)}
											onChange={() =>
												setSelected((ids) => (ids.includes(x.id) ? ids.filter((i) => i !== x.id) : [...ids, x.id]))
											}
										/>
										<span className="min-w-0">
											<span className="block text-sm font-medium break-words text-ink-900">{x.title}</span>
											<span className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-ink-500">
												<span className="tabular-nums">
													#{x.id} · {formatDateTime(x.activity)}
												</span>
												{x.archived && (
													<Pill icon="archive" tone="accent">
														{t("storage.archived")}
													</Pill>
												)}
												{x.busy && <Pill tone="info">{t("storage.active")}</Pill>}
												{x.forks > 0 && (
													<Pill icon="fork" tone="accent" title={t("storage.dependencyHint", { n: x.forks })}>
														{t("storage.dependency")} ×{x.forks}
													</Pill>
												)}
												{x.parent != null && (
													<Pill icon="fork">
														{t("storage.fork")} #{x.parent}
													</Pill>
												)}
											</span>
										</span>
									</label>
									<span className="ml-auto text-sm tabular-nums text-ink-700">{formatSize(x.bytes)}</span>
									{x.archived && (
										<button type="button" className={BTN} disabled={locked} onClick={() => void restore(x.id)}>
											<Icon name="reset" size={13} />
											{t("storage.restore")}
										</button>
									)}
								</li>
							))}
						</ul>
					)}
					{list.total > SESSION_VIEW_SIZE && (
						<div className="border-t border-sakura-100 px-3 py-2">
							<Pager
								label={t("storage.sessions")}
								total={list.total}
								offset={offset}
								size={SESSION_VIEW_SIZE}
								move={setOffset}
							/>
						</div>
					)}
				</div>
			)}
			{error == null && list && (
				<section
					aria-label={t("storage.bulk")}
					className="rounded-xl border border-dashed border-sakura-300 px-3 py-2.5 sm:px-4"
				>
					<div className="flex flex-wrap items-baseline gap-x-3 gap-y-0.5">
						<h4 className="m-0 text-sm font-semibold text-ink-900">{t("storage.bulk")}</h4>
						<p className="m-0 text-xs text-ink-500">{t("storage.bulkHint")}</p>
					</div>
					<ul className="m-0 mt-1.5 grid list-none divide-y divide-sakura-100 p-0 sm:grid-cols-[minmax(0,1fr)_auto] sm:gap-x-4">
						<BulkAction
							hint={t("storage.cleanHint", { n: group.archived })}
							label={t("storage.clean")}
							icon="archive"
							disabled={locked || !group.archived}
							onClick={() => purge({ revision, path, archived: true })}
						/>
						{before > 0 && (
							<BulkAction
								hint={t("storage.olderHint", { time: formatDateTime(before) })}
								label={t("storage.older", { n: days })}
								icon="clock"
								disabled={locked}
								onClick={() => purge({ revision, path, before })}
							/>
						)}
						<BulkAction
							hint={t("storage.clearHint", { n: group.count })}
							label={t("storage.clear")}
							icon="trash"
							disabled={locked || !group.count}
							onClick={() => purge({ revision, path })}
						/>
					</ul>
				</section>
			)}
		</div>
	);
}

function BulkAction({
	hint,
	label,
	icon,
	disabled,
	onClick,
}: {
	hint: string;
	label: string;
	icon: ComponentProps<typeof Icon>["name"];
	disabled?: boolean;
	onClick: () => void;
}) {
	return (
		<li className="flex flex-wrap items-center gap-x-4 gap-y-2 py-2 first:pt-1 last:pb-0 sm:col-span-2 sm:grid sm:grid-cols-subgrid">
			<p className="m-0 min-w-52 flex-1 text-xs text-ink-600 sm:min-w-0">{hint}</p>
			<button type="button" className={`${BTN_DANGER} sm:w-full`} disabled={disabled} onClick={onClick}>
				<Icon name={icon} size={14} />
				{label}
			</button>
		</li>
	);
}
