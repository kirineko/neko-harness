import type { ChatItem, ChatView } from "@neko-harness/core";
import { type ForkAnchor, forkAnchorOf } from "@neko-harness/core/fork-anchor";
import { safeValue, subscribeState } from "@neko-harness/gateway/client-session";
import type { NekoChat } from "@neko-harness/gateway/contract";
import type { PickerItem, PickerPanel } from "./components/picker.ts";
import { shortcutHints } from "./components/shortcut-hints.ts";
import { t } from "./i18n/index.ts";
import { plainLine } from "./plain-text.ts";

/** The text a long message is searched by; the row itself is cut to the panel width. */
const SEARCH_CHARS = 2000;

/** Message text is untrusted: control and spoofing characters come out escaped, never as terminal sequences. */
const oneLine = (text: string) => plainLine(text, SEARCH_CHARS);

/** An empty-session view arrives before the first projection and has no working directory yet. */
const loaded = (view: ChatView | undefined): view is ChatView => view !== undefined && view.cwd !== "";

export const anchorValue = (anchor: ForkAnchor): string => `${anchor.kind}:${anchor.entryId}`;

export function anchorOfValue(value: string): ForkAnchor | undefined {
	const [kind, id] = value.split(":");
	const entryId = Number(id);
	if ((kind !== "before" && kind !== "after") || !Number.isSafeInteger(entryId)) return undefined;
	return { kind, entryId };
}

function preview(item: ChatItem): string {
	const text = "text" in item ? oneLine(item.text) : "";
	if (text !== "" || item.type !== "user") return text;
	const images = item.images?.length ?? 0;
	return images > 0 ? t(images > 1 ? "queue.imagesMany" : "queue.imagesOne", { count: images }) : "";
}

/**
 * One row per place the conversation can be forked at, newest first: a user message (the fork stops before it and the
 * editor gets its text back) or a finished answer (the fork keeps it). The anchors come from `forkAnchorOf`, the same
 * predicate the Web client uses; the server validates the chosen one again.
 */
export function rewindItems(items: readonly ChatItem[]): PickerItem[] {
	const rows: PickerItem[] = [];
	for (let index = items.length - 1; index >= 0; index--) {
		const item = items[index]!;
		const anchor = forkAnchorOf(item);
		if (anchor === undefined) continue;
		const text = preview(item);
		const kind = anchor.kind === "before" ? t("rewind.user") : t("rewind.answer");
		rows.push({
			value: anchorValue(anchor),
			label: text === "" ? kind : `${kind} · ${text}`,
			description: anchor.kind === "before" ? t("rewind.userHint") : t("rewind.answerHint"),
			searchText: text.slice(0, SEARCH_CHARS),
		});
	}
	return rows;
}

/** The attached session's view once it has been projected; the list shows Loading until then. */
function projectedView(chat: Pick<NekoChat, "view">): { view: Promise<ChatView>; stop: () => void } {
	const now = safeValue(chat.view);
	if (loaded(now)) return { view: Promise.resolve(now), stop: () => {} };
	let stop = () => {};
	let done = false;
	const view = new Promise<ChatView>((resolve) => {
		const check = () => {
			const next = safeValue(chat.view);
			if (done || !loaded(next)) return;
			done = true;
			resolve(next);
			stop();
		};
		stop = subscribeState(chat.view, check);
		check();
	});
	return { view, stop: () => stop() };
}

/** What `fork` can ask about the panel it runs for. */
export type RewindPanelState = {
	/** The panel was closed (Esc) while the fork was still in flight, so its result must not switch the session. */
	readonly dismissed: () => boolean;
	/** Ignores keys, Esc included, until the returned function is called: the switch under way cannot be called back. */
	readonly lock: () => () => void;
};

/** What `applyRewind` needs from the app: the session it runs on and the few effects of a rewind. */
export type RewindHost = {
	readonly sessionId: string;
	forkAt(anchor: ForkAnchor): Promise<{ session: { id: string }; draft?: string; imagesDropped: number }>;
	switchSession(id: string): Promise<void>;
	setDraft(text: string): void;
	notice(text: string): void;
};

/** Forks at `anchor`, switches to the fork and hands the original message text back to the editor, unsent. */
export async function applyRewind(host: RewindHost, anchor: ForkAnchor, panel: RewindPanelState): Promise<void> {
	const forked = await host.forkAt(anchor);
	// Esc after the request left cannot recall it; the fork exists, but the user asked not to go there.
	if (panel.dismissed()) {
		host.notice(t("rewind.cancelledAfterFork"));
		return;
	}
	// The check above is the last point where Esc can still cancel: switchSession lets go of the session before it
	// attaches the next one, so the panel stops taking keys until that is done.
	const unlock = panel.lock();
	try {
		await host.switchSession(forked.session.id);
	} catch (error) {
		// A failure strands the editor without a session until the original is attached again.
		await host.switchSession(host.sessionId).catch(() => {});
		throw error;
	} finally {
		unlock();
	}
	if (forked.draft) host.setDraft(forked.draft);
	if (forked.imagesDropped > 0) host.notice(t("rewind.imagesNotRestored"));
}

/**
 * Opens the `/rewind` panel on the attached session. Choosing a row hands its anchor to `fork`, which forks, switches
 * session and fills the editor; the panel stays in its "applying" state meanwhile, so a second Enter does nothing. The
 * returned function marks the panel dismissed and releases the view subscription; it belongs in the panel's close hook.
 */
export function openRewindPanel(
	panel: PickerPanel,
	chat: Pick<NekoChat, "view">,
	fork: (anchor: ForkAnchor, state: RewindPanelState) => Promise<void>,
): () => void {
	if (panel.open) return () => {};
	let dismissed = false;
	const state: RewindPanelState = {
		dismissed: () => dismissed,
		lock: () => {
			panel.locked = true;
			return () => {
				panel.locked = false;
			};
		},
	};
	const source = projectedView(chat);
	panel.emptyText = t("rewind.empty");
	panel.help = shortcutHints(["↑↓", t("action.select")], ["Enter", t("action.rewind")], ["Esc", t("action.close")]);
	void panel.show(
		t("rewind.title"),
		async () => rewindItems((await source.view).items),
		async (value) => {
			const anchor = anchorOfValue(value);
			if (anchor === undefined) throw new Error(t("rewind.empty"));
			await fork(anchor, state);
		},
	);
	return () => {
		dismissed = true;
		source.stop();
	};
}
