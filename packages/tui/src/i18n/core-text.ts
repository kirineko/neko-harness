import type { ChatItem } from "@neko-harness/core";
import {
	CONTINUE_UNSUPPORTED,
	JOBS_UNSUPPORTED,
	PLAN_UNSUPPORTED,
	QUESTIONS_UNSUPPORTED,
	QUEUE_UNSUPPORTED,
	TODOS_UNSUPPORTED,
} from "@neko-harness/gateway/client-session";
import { plainText } from "../plain-text.ts";
import { type PlainKey, t } from "./index.ts";

/** A plan decision carries the user's feedback, possibly from another client: shown as plain text. */
export function systemText(item: Extract<ChatItem, { type: "system" }>): string {
	return item.planDecision ? plainText(item.text) : localizeCoreText(item.text);
}

/**
 * Maps the English strings core and the gateway client send to the current interface language at display time.
 * The wording is pinned by `packages/core/test/fixtures/core-ui-strings.json`; unmatched text is returned as is.
 */

const STATUS: readonly { pattern: RegExp; show: (match: RegExpMatchArray) => string }[] = [
	{ pattern: /^Thinking\.\.\.$/, show: () => t("core.status.thinking") },
	{ pattern: /^Running (.+)\.\.\.$/, show: (m) => t("core.status.running", { tool: m[1] ?? "" }) },
	{ pattern: /^Retrying \(attempt (\d+)\)\.\.\.$/, show: (m) => t("core.status.retrying", { attempt: m[1] ?? "" }) },
];

const EXACT: ReadonlyMap<string, PlainKey> = new Map<string, PlainKey>([
	["[context compacted]", "core.system.compacted"],
	["[new context]", "core.system.newContext"],
	["Not run: response interrupted.", "core.note.notRun"],
	["Stopped.", "core.note.stopped"],
	["Response truncated before completion.", "core.note.truncated"],
	[JOBS_UNSUPPORTED, "core.unsupported.jobs"],
	[QUEUE_UNSUPPORTED, "core.unsupported.queue"],
	[TODOS_UNSUPPORTED, "core.unsupported.todos"],
	[QUESTIONS_UNSUPPORTED, "core.unsupported.questions"],
	[PLAN_UNSUPPORTED, "core.unsupported.plan"],
	[CONTINUE_UNSUPPORTED, "core.unsupported.continue"],
	["PLAN_BUSY: Wait for the current run to finish or stop it first.", "core.error.planBusy"],
	["CONTINUE_BUSY: The session is running; wait for it to finish.", "core.error.continueBusy"],
	["CONTINUE_UNAVAILABLE: The last run was answered; there is nothing to continue.", "core.error.continueUnavailable"],
]);

const ERRORS: readonly { pattern: RegExp; show: (match: RegExpMatchArray) => string }[] = [
	{
		pattern: /^PROVIDER_DISABLED: (.+) is not enabled\. Enable it in \/login or Web settings, or switch model\.$/,
		show: (m) => t("core.error.providerDisabled", { name: m[1] ?? "" }),
	},
	{
		pattern: /^PROVIDER_DISABLED: (.+) is not enabled\.$/,
		show: (m) => t("core.error.providerDisabledShort", { name: m[1] ?? "" }),
	},
	{
		pattern: /^PROVIDER_KEY_REQUIRED: Sign in or select an API key for (.+) in \/login or Web settings\.$/,
		show: (m) => t("core.error.providerLoginRequired", { name: m[1] ?? "" }),
	},
	{
		pattern: /^PROVIDER_KEY_REQUIRED: Configure (an?) (.+) API key in \/login or Web settings\.$/,
		show: (m) =>
			t(m[1] === "an" ? "core.error.providerKeyRequiredAn" : "core.error.providerKeyRequired", { name: m[2] ?? "" }),
	},
	{
		pattern:
			/^PROVIDER_NOT_FOUND: (.+) named by this subagent role does not exist\. Change the role's model in Web settings\.$/,
		show: (m) => t("core.error.roleModelNotFound", { name: m[1] ?? "" }),
	},
	{
		pattern: /^PROVIDER_NOT_FOUND: (.+) is no longer configured\. Switch model in \/model or Web settings\.$/,
		show: (m) => t("core.error.providerNotFound", { name: m[1] ?? "" }),
	},
	{
		pattern: /^FORK_POINT_INVALID: This point cannot be used to fork the conversation\.$/,
		show: () => t("core.error.forkPointInvalid"),
	},
	{
		pattern: /^RENAME_INVALID: The title must be 1 to (\d+) characters\.$/,
		show: (m) => t("core.error.renameInvalid", { max: m[1] ?? "" }),
	},
];

/** Run status (`view.status`) in the current language. */
export function localizeStatus(text: string): string {
	for (const { pattern, show } of STATUS) {
		const match = text.match(pattern);
		if (match) return show(match);
	}
	return text;
}

/** Fixed core and gateway strings (system rows, tool and answer notes, "gateway does not support" notices). */
export function localizeCoreText(text: string): string {
	const key = EXACT.get(text);
	if (key !== undefined) return t(key);
	const failed = /^Error: ([\s\S]*)$/.exec(text);
	return failed ? t("core.note.error", { message: failed[1] ?? "" }) : text;
}

/** Errors that core raises with a `CODE:` prefix; any other message is returned as is. */
export function localizeError(message: string): string {
	for (const { pattern, show } of ERRORS) {
		const match = message.match(pattern);
		if (match) return show(match);
	}
	return localizeCoreText(message);
}
