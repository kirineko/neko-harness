import { type AutocompleteProvider, CombinedAutocompleteProvider, type SlashCommand } from "@earendil-works/pi-tui";
import { type FileCandidates, mentionAt, mentionValue } from "@neko-harness/core/file-mentions";
import type { BoundedEditor } from "./components/editor.ts";
import { t } from "./i18n/index.ts";
import { imagePaths } from "./image-input.ts";

/** Native editor insertion/quoting, with gateway-backed @ enumeration. */
export function fileCompletion(
	commands: SlashCommand[],
	root: string,
	notice: (text: string) => void,
	search: (query: string, signal: AbortSignal) => Promise<FileCandidates>,
): AutocompleteProvider {
	const native = new CombinedAutocompleteProvider(commands, root, null);
	let lastNotice = "";
	const notify = (text: string) => {
		if (text !== lastNotice) {
			lastNotice = text;
			notice(text);
		}
	};
	return {
		triggerCharacters: ["@"],
		applyCompletion: native.applyCompletion.bind(native),
		shouldTriggerFileCompletion: native.shouldTriggerFileCompletion.bind(native),
		async getSuggestions(lines, line, col, options) {
			const token = mentionAt(lines[line] ?? "", col);
			if (!token) return native.getSuggestions(lines, line, col, options);
			try {
				const value = await search(token.query, options.signal);
				if (options.signal.aborted) return null;
				if (value.incomplete) notify(t("files.incomplete"));
				else if (value.limited) notify(t("files.limited"));
				else if (!value.entries.length) notify(t("files.none"));
				else lastNotice = "";
				const prefix = (lines[line] ?? "").slice(token.start, col);
				const quoted = prefix.startsWith('@"');
				return value.entries.length
					? {
							prefix,
							// `trigger` makes the editor drop the `@` after inserting, and put it back to keep completing.
							items: value.entries.map((item) => ({
								value: `@${mentionValue(item.path, item.kind === "directory", quoted)}`,
								trigger: "@",
								label: item.name + (item.kind === "directory" ? "/" : ""),
								description: item.path,
							})),
						}
					: null;
			} catch (error) {
				if (!options.signal.aborted)
					notify(error instanceof Error ? t("files.retrySearch", { message: error.message }) : t("files.failed"));
				return null;
			}
		},
	};
}

/** Swaps a completed image path for its attachment reference, unless the draft or session changed meanwhile. */
export function withImageReferences(
	provider: AutocompleteProvider,
	editor: Pick<BoundedEditor, "getCursor" | "getLines" | "getText" | "replaceRange">,
	images: {
		session: () => string;
		attach: (paths: string[]) => Promise<string>;
		settled: () => void;
		failed: (error: unknown) => void;
	},
): AutocompleteProvider {
	return {
		...provider,
		applyCompletion: (lines, line, col, item, prefix) => {
			const result = provider.applyCompletion(lines, line, col, item, prefix);
			// The editor drops the trigger, so the draft holds the bare value.
			const inserted = item.value.slice(item.trigger?.length ?? 0);
			const paths = imagePaths(inserted);
			if (paths?.length !== 1) return result;
			queueMicrotask(() => {
				const before = editor.getText();
				const session = images.session();
				const cursor = editor.getCursor();
				const lineStart = editor
					.getLines()
					.slice(0, cursor.line)
					.reduce((n, text) => n + text.length + 1, 0);
				// The same path may appear earlier in the draft; take the one just inserted before the cursor.
				const at = before.lastIndexOf(inserted, lineStart + cursor.col - inserted.length);
				if (at < 0) return;
				void images
					.attach(paths)
					.then((refs) => {
						if (session === images.session() && editor.getText() === before)
							editor.replaceRange(at, at + inserted.length, refs);
						images.settled();
					})
					.catch(images.failed);
			});
			return result;
		},
	};
}
