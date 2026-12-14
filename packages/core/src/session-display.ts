export type SessionDisplay = {
	id: string;
	title: string;
	firstPromptPreview: string;
	createdAt: number;
	lastMessageAt: number | null;
	lastUsedAt: number;
	workspaceRoot: string;
	/** Set on a session made by forking another one; absent on others and on a gateway that cannot tell. */
	forkedFrom?: { sessionId: string; entryId: number };
};

/** Longest manual title in characters (code points); the server rejects longer ones, UIs show the limit. */
export const MANUAL_TITLE_MAX_CHARS = 80;

/**
 * A manual title as the server stores it (`normalizeManualTitle`: escape sequences dropped, control characters and
 * whitespace runs collapsed to one space), without Node-only code so a form can count the same characters before it
 * sends the title. `rename.test.ts` holds it to the server's result.
 */
export function normalizeTitleInput(value: string): string {
	return value
		.replace(
			// biome-ignore lint/suspicious/noControlCharactersInRegex: matches terminal escape sequences on purpose
			/\u001b\[[0-9;?]*[ -/]*[@-~]|\u001b\][^\u0007\u001b]*(?:\u0007|\u001b\\)/g,
			"",
		)
		.replace(/\p{Cc}/gu, " ")
		.replace(/\s+/g, " ")
		.trim();
}

export const sessionName = (session: Pick<SessionDisplay, "title" | "firstPromptPreview">, empty = "New session") =>
	session.title || session.firstPromptPreview || empty;

/**
 * The name of the session a fork came from, looked up in the visible sessions; `undefined` when the session is not a
 * fork or its source is not listed (archived), so callers show a bare fork marker instead.
 */
export const forkSource = (
	session: Pick<SessionDisplay, "forkedFrom">,
	all: readonly Pick<SessionDisplay, "id" | "title" | "firstPromptPreview">[],
	empty = "New session",
): string | undefined => {
	const source = session.forkedFrom && all.find((item) => item.id === session.forkedFrom!.sessionId);
	return source ? sessionName(source, empty) : undefined;
};

export const messageTime = (session: Pick<SessionDisplay, "lastMessageAt" | "createdAt">) =>
	session.lastMessageAt ?? session.createdAt;

export const byMessage = (a: SessionDisplay, b: SessionDisplay) =>
	messageTime(b) - messageTime(a) || Number(b.id) - Number(a.id);

export const byVisited = (a: SessionDisplay, b: SessionDisplay) =>
	b.lastUsedAt - a.lastUsedAt || Number(b.id) - Number(a.id);

export const matchesSession = (session: SessionDisplay, query: string) =>
	`${session.title} ${session.firstPromptPreview} ${session.id}`
		.toLocaleLowerCase()
		.includes(query.trim().toLocaleLowerCase());

export function relativeTime(at: number, now: number, language: "zh" | "en" = "en"): string {
	const minutes = Math.floor(Math.max(0, now - at) / 60_000);
	if (minutes < 1) return language === "zh" ? "刚刚" : "now";
	const hours = Math.floor(minutes / 60),
		days = Math.floor(hours / 24);
	if (days >= 30) return new Date(at).toLocaleDateString(language === "zh" ? "zh-CN" : "en-GB");
	const value = days || hours || minutes;
	const unit = days ? ["天", "d"] : hours ? ["小时", "h"] : ["分钟", "m"];
	return language === "zh" ? `${value} ${unit[0]}前` : `${value}${unit[1]}`;
}
