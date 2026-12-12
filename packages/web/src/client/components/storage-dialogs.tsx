import { useEffect, useRef, useState } from "react";
import type { StoragePreview, StorageSelection, StorageSummary } from "../lib/contract";
import { formatDateTime } from "../lib/i18n/format.ts";
import { useT } from "../lib/i18n/index.ts";
import { formatSize, STORAGE_PAGE_SIZE, storageMessage } from "../lib/storage-view.ts";
import { Icon, Modal } from "./primitives";
import { BTN, Notice, Pager, PathText, Pill, type StorageApi } from "./storage-ui";

type DialogProps = { connect: () => StorageApi; close: () => void; done: (result: string) => void };

export function PurgeModal({ selection, connect, close, done }: DialogProps & { selection: StorageSelection }) {
	const t = useT();
	const [preview, setPreview] = useState<StoragePreview>();
	const [offset, setOffset] = useState(0);
	const [include, setInclude] = useState(false);
	const [error, setError] = useState<unknown>();
	const [working, setWorking] = useState(false);
	const lock = useRef(false);
	useEffect(() => {
		let live = true;
		setPreview(undefined);
		setError(undefined);
		setOffset(0);
		void Promise.resolve()
			.then(() => (live ? connect().preview({ ...selection, includeForks: include }) : undefined))
			.then(
				(value) => {
					if (live && value) setPreview(value);
				},
				(e) => {
					if (live) setError(e);
				},
			);
		return () => {
			live = false;
		};
	}, [connect, selection, include]);
	const act = async (move?: number) => {
		if (!preview || lock.current) return;
		lock.current = true;
		setWorking(true);
		try {
			if (move !== undefined) {
				setPreview(await connect().page({ token: preview.token, offset: move }));
				setOffset(move);
			} else {
				await connect().purge({ token: preview.token });
				done(t("storage.deleted", { n: preview.count, left: preview.total - preview.count }));
			}
		} catch (e) {
			setError(e);
		} finally {
			lock.current = false;
			setWorking(false);
		}
	};
	return (
		<Modal title={t("storage.confirm")} onClose={close} locked={working}>
			<div className="min-h-0 flex-1 space-y-3 overflow-y-auto p-4 text-sm">
				<div className="flex flex-wrap items-center gap-x-2 gap-y-1.5">
					<span className="font-semibold [overflow-wrap:anywhere] text-ink-900">
						{selection.path ??
							(selection.ids ? t("storage.selected", { n: selection.ids.length }) : t("storage.allGroups"))}
					</span>
					{selection.path && !selection.archived && !selection.before && (
						<Pill tone="danger">{t("storage.allSessions")}</Pill>
					)}
					{selection.archived && <Pill tone="accent">{t("storage.archived")}</Pill>}
					{selection.before ? <Pill>{t("storage.before", { time: formatDateTime(selection.before) })}</Pill> : null}
				</div>
				<p className="flex items-start gap-2 rounded-xl border border-(--diff-del) bg-(--diff-del-bg) px-3 py-2.5 text-(--diff-del)">
					<Icon name="alert" size={16} className="mt-0.5" />
					<span className="min-w-0 flex-1">{t("storage.warning")}</span>
				</p>
				{error != null ? (
					<Notice tone="error">{storageMessage(t, error)}</Notice>
				) : preview ? (
					<>
						<p className="font-semibold text-ink-900">
							{t("storage.preview", {
								n: preview.count,
								size: formatSize(preview.bytes),
								left: preview.total - preview.count,
							})}
						</p>
						<ul className="max-h-[40vh] list-none divide-y divide-sakura-100 overflow-auto rounded-xl border border-sakura-200 p-0">
							{preview.rows.map((row) => (
								<li key={row.id} className="flex items-start gap-3 px-3 py-2">
									<div className="min-w-0 flex-1">
										<p className="break-words font-medium text-ink-900">
											<span className="tabular-nums text-ink-500">#{row.id}</span> {row.title}
										</p>
										<p className="text-xs [overflow-wrap:anywhere] text-ink-500">
											<PathText path={row.path} />
										</p>
									</div>
									<div className="flex shrink-0 flex-col items-end gap-1">
										<span className="text-xs tabular-nums text-ink-700">{formatSize(row.bytes)}</span>
										{row.reason === "outside" ? (
											<Pill>{t("storage.outside")}</Pill>
										) : row.reason === "busy" ? (
											<Pill tone="info">{t("storage.active")}</Pill>
										) : row.reason === "dependency" ? (
											<Pill icon="fork" tone="accent">
												{t("storage.dependency")} #{row.blocking}
											</Pill>
										) : (
											<Pill tone="danger" icon="trash">
												{t("storage.delete")}
											</Pill>
										)}
									</div>
								</li>
							))}
						</ul>
						<Pager
							label={t("storage.sessions")}
							total={preview.total}
							offset={offset}
							size={STORAGE_PAGE_SIZE}
							move={(n) => void act(n)}
						/>
						{preview.needsForks && (
							<button
								type="button"
								disabled={working}
								className={BTN}
								onClick={() => {
									setInclude(true);
								}}
							>
								<Icon name="fork" size={14} />
								{t("storage.include")}
							</button>
						)}
					</>
				) : (
					<p className="flex items-center gap-2 py-3 text-ink-500">
						<Icon name="spinner" size={15} className="animate-spin" />
						{t("common.loading")}
					</p>
				)}
			</div>
			<div className="actions shrink-0 border-t border-sakura-200 px-4 py-3">
				<button type="button" disabled={working} onClick={close} className="btn-outline">
					{t("common.cancel")}
				</button>
				<button
					type="button"
					className="btn-danger"
					disabled={working || !preview?.canSubmit || error != null}
					onClick={() => void act()}
				>
					{working ? t("storage.running") : t("storage.confirm")}
				</button>
			</div>
		</Modal>
	);
}

export function VacuumModal({ connect, close, done }: DialogProps) {
	const t = useT();
	const [working, setWorking] = useState(false);
	const [error, setError] = useState<unknown>();
	const lock = useRef(false);
	const submit = async () => {
		if (lock.current) return;
		lock.current = true;
		setWorking(true);
		setError(undefined);
		try {
			const result = await connect().vacuum({});
			const total = (files: StorageSummary["files"]) => files.main + files.wal + files.shm + files.journal;
			const before = total(result.before);
			const after = total(result.after);
			done(
				t("storage.result", {
					before: formatSize(before),
					after: formatSize(after),
					saved: formatSize(Math.max(0, before - after)),
				}),
			);
		} catch (e) {
			setError(e);
		} finally {
			setWorking(false);
			lock.current = false;
		}
	};
	return (
		<Modal title={t("storage.vacuum")} onClose={close} locked={working}>
			<div className="space-y-3 p-4 text-sm">
				<p className="flex items-start gap-2 text-ink-700">
					<Icon name="info" size={16} className="mt-0.5 text-sakura-700" />
					<span className="min-w-0 flex-1">{t("storage.vacuumHint")}</span>
				</p>
				{error != null && <Notice tone="error">{storageMessage(t, error)}</Notice>}
			</div>
			<div className="actions shrink-0 border-t border-sakura-200 px-4 py-3">
				<button type="button" className="btn-outline" disabled={working} onClick={close}>
					{t("common.cancel")}
				</button>
				<button type="button" className="btn-primary" disabled={working || error != null} onClick={() => void submit()}>
					{t(working ? "storage.running" : "storage.vacuum")}
				</button>
			</div>
		</Modal>
	);
}
