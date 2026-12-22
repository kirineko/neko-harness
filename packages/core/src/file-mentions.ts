/** Browser-safe path references; selecting a reference never reads file content. */
export type FileCandidate = { name: string; path: string; kind: "file" | "directory" };
export type FileCandidates = { entries: FileCandidate[]; limited: boolean; incomplete: boolean };
export type Mention = { start: number; end: number; query: string };

/** A removed `@`: the text before it and the path inserted in its place. */
export type MentionAnchor = { before: string; inserted: string };

// Whitespace or CJK punctuation, which pi-tui reads as the end of a path in prose.
const SEPARATOR =
	/\s|(?=\p{Punctuation})[\p{Script_Extensions=Han}\p{Script_Extensions=Hiragana}\p{Script_Extensions=Katakana}\p{Script_Extensions=Hangul}\p{Script_Extensions=Bopomofo}]|[，．：；！？（）［］｛｝“”‘’…—]/u;

export function mentionAt(text: string, cursor: number): Mention | null {
	const before = text.slice(0, cursor);
	const match = /(?:^|\s|[([{])(@(?:"[^"\n]*"?|[^\s"]*))$/.exec(before);
	if (!match?.[1]) return null;
	const raw = match[1];
	return { start: cursor - raw.length, end: cursor, query: raw.slice(1).replace(/^"|"$/g, "") };
}

/** The inserted path still being typed at the cursor, read as the mention it was before its `@` was removed. */
export function anchoredMention(text: string, cursor: number, anchor: MentionAnchor): Mention | null {
	const start = anchor.before.length;
	const token = text.slice(start, cursor);
	// A space outside quotes or a closing quote ends the path.
	if (!text.startsWith(anchor.before) || !token.startsWith(anchor.inserted) || !/^(?:"[^"\n]*|[^\s"]*)$/.test(token))
		return null;
	return { start, end: cursor, query: token.replace(/^"/, "") };
}

/**
 * The text a chosen path is written as. It carries no `@`, so like pi-tui's completion it has to read as one path by
 * itself: a leading `!` would run a shell command and a root entry could be taken for a slash command.
 */
export function mentionValue(path: string, directory = false, quoted = false): string {
	const full = directory && !path.endsWith("/") ? `${path}/` : path;
	const value = full.startsWith("!") ? `./${full}` : full;
	return quoted || SEPARATOR.test(value) || /^\/[^/]+$/.test(value) ? `"${value}"` : value;
}

/**
 * Replaces the reference, including its trigger, with the path. `end` is where the replaced text stopped and
 * `inserted` what completion can continue from.
 */
export function replaceMention(text: string, token: Mention, path: string, directory: boolean) {
	const quoted = /^@?"/.test(text.slice(token.start, token.start + 2));
	const value = mentionValue(path, directory, quoted);
	const suffix = directory ? "" : " ";
	const end = quoted && text[token.end] === '"' ? token.end + 1 : token.end;
	const inserted = directory && value.endsWith('"') ? value.slice(0, -1) : value;
	return {
		text: text.slice(0, token.start) + value + suffix + text.slice(end),
		cursor: token.start + (directory ? inserted.length : value.length + suffix.length),
		end,
		inserted,
	};
}
