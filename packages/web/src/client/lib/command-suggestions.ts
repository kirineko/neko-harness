import type { NekoSkillInfo } from "@neko-harness/core";
import { PERMISSION_MODES } from "@neko-harness/core/permissions";
import { type MatchTier, matchCommandName, matchDescription, offsetPositions } from "./command-fuzzy.ts";
import { getT } from "./i18n/index.ts";
import { PERMISSION_MODE_TEXT, permissionModeQuery } from "./permission-ui.ts";

export type CommandAction = "complete" | "chain" | "execute";
export type CommandGroup = "recent" | "commands" | "skills";

export interface CommandSuggestion {
	readonly key: string;
	readonly label: string;
	readonly description: string;
	readonly badge?: string;
	readonly action: CommandAction;
	readonly group?: CommandGroup;
	readonly labelMatches?: readonly number[];
	readonly descriptionMatches?: readonly number[];
}

export type CommandQueryToken =
	| {
			readonly kind: "command";
			readonly start: number;
			readonly end: number;
			readonly query: string;
	  }
	| {
			readonly kind: "permission-mode";
			readonly start: number;
			readonly end: number;
			readonly argStart: number;
			readonly query: string;
	  };

export interface CommandReplacement {
	readonly text: string;
	readonly cursor: number;
	readonly replaceStart: number;
	readonly replaceEnd: number;
	readonly inserted: string;
}

export interface CommandSuggestionOptions {
	readonly plan?: boolean;
	readonly permissions?: boolean;
	readonly cursor?: number;
	/** Raw filter text from the toolbar button's inline search input (no leading `/` required). */
	readonly rawQuery?: string;
	/** Force mode list (used when chaining `/permission` inside the toolbar button popover). */
	readonly mode?: "commands" | "permission-mode";
	/** Recently used command/skill keys, most recent first. */
	readonly recentKeys?: readonly string[];
}

export const isCommandQuery = (text: string): boolean => /^[ \t]*\/[^\s]*$/.test(text);

/** Whether the suggestion menu applies: a command name, or the mode argument of `/permission`. */
export const isCommandMenuQuery = (text: string): boolean =>
	isCommandQuery(text) || permissionModeQuery(text.trimStart()) !== null;

/**
 * Find the leading slash command token at the start of line 1 regardless of cursor position.
 * Useful when replacing an existing leading command from the toolbar menu button.
 */
export function leadingCommandToken(text: string): CommandQueryToken | null {
	const leading = /^[ \t]*/.exec(text)?.[0].length ?? 0;
	if (text[leading] !== "/") return null;
	let tokenEnd = leading + 1;
	while (tokenEnd < text.length && !/\s/.test(text[tokenEnd]!)) tokenEnd++;
	return {
		kind: "command",
		start: leading,
		end: tokenEnd,
		query: text.slice(leading + 1, tokenEnd),
	};
}

/**
 * Cursor-aware slash command token parser.
 * Matches when the cursor is inside the leading command token (even if trailing arguments exist),
 * or inside the single mode argument of `/permission <partial>`.
 */
export function commandQueryAt(text: string, cursor: number = text.length): CommandQueryToken | null {
	const pos = Math.max(0, Math.min(cursor, text.length));
	const leading = /^[ \t]*/.exec(text)?.[0].length ?? 0;
	if (text[leading] !== "/") return null;

	let tokenEnd = leading + 1;
	while (tokenEnd < text.length && !/\s/.test(text[tokenEnd]!)) tokenEnd++;

	if (pos > leading && pos <= tokenEnd) {
		return {
			kind: "command",
			start: leading,
			end: tokenEnd,
			query: text.slice(leading + 1, tokenEnd),
		};
	}

	const firstToken = text.slice(leading, tokenEnd);
	if (firstToken === "/permission") {
		const rest = text.slice(tokenEnd);
		const modeMatch = /^([ \t]+)(\S*)$/.exec(rest);
		if (modeMatch) {
			const argStart = tokenEnd + modeMatch[1]!.length;
			const end = argStart + modeMatch[2]!.length;
			if (pos >= argStart && pos <= end) {
				return {
					kind: "permission-mode",
					start: leading,
					end,
					argStart,
					query: modeMatch[2]!,
				};
			}
		}
	}

	return null;
}

/**
 * Replace a command token in place (preserving trailing arguments without creating double spaces),
 * or prepend a command cleanly before existing plain draft text when `token` is `null`.
 */
export function replaceCommandToken(
	text: string,
	token: CommandQueryToken | null,
	label: string,
	options: { readonly trailingSpace?: boolean } = {},
): CommandReplacement {
	const wantSpace = options.trailingSpace !== false;
	if (token !== null) {
		const before = text.slice(0, token.start);
		const after = text.slice(token.end);
		const hasSpaceAfter = after.length > 0 && after[0] === " ";
		const inserted = wantSpace && !hasSpaceAfter ? `${label} ` : label;
		const nextText = before + inserted + after;
		const cursor = wantSpace && hasSpaceAfter ? token.start + label.length + 1 : token.start + inserted.length;
		return { text: nextText, cursor, replaceStart: token.start, replaceEnd: token.end, inserted };
	}

	const hasSpaceStart = text.length > 0 && text[0] === " ";
	const inserted = wantSpace && !hasSpaceStart ? `${label} ` : label;
	const nextText = inserted + text;
	const cursor = wantSpace && hasSpaceStart ? label.length + 1 : inserted.length;
	return { text: nextText, cursor, replaceStart: 0, replaceEnd: 0, inserted };
}

interface Candidate {
	readonly key: string;
	readonly label: string;
	/** Bare name without leading `/` or `/skill:` or `/permission `. */
	readonly bareName: string;
	/** Offset of `bareName` inside `label`. */
	readonly bareOffset: number;
	/** Label without leading `/` for Tier 4 full-label matching (only set when different from `bareName`). */
	readonly fullName?: string;
	readonly fullOffset?: number;
	readonly description: string;
	readonly aliases?: readonly string[];
	readonly badge?: string;
	readonly action: CommandAction;
	readonly group: Exclude<CommandGroup, "recent">;
	readonly isSkill: boolean;
}

interface ScoredCandidate {
	readonly candidate: Candidate;
	readonly tier: MatchTier;
	readonly score: number;
	readonly mruRank: number;
	readonly order: number;
	readonly labelMatches?: readonly number[];
	readonly descriptionMatches?: readonly number[];
}

const MAX_RECENT_ITEMS = 3;
const SKILL_PREFIX = "skill:";

function mergeSorted(
	a: readonly number[] | undefined,
	b: readonly number[] | undefined,
): readonly number[] | undefined {
	if (!a?.length) return b;
	if (!b?.length) return a;
	return [...new Set([...a, ...b])].sort((x, y) => x - y);
}

function scoreSingleQuery(
	candidate: Candidate,
	query: string,
	skillOnly: boolean,
): { tier: MatchTier; score: number; labelMatches?: readonly number[]; descriptionMatches?: readonly number[] } | null {
	if (skillOnly && !candidate.isSkill) return null;

	const bareMatch = matchCommandName(query, candidate.bareName);
	if (bareMatch) {
		return {
			tier: bareMatch.tier,
			score: bareMatch.score,
			labelMatches: offsetPositions(bareMatch.positions, candidate.bareOffset),
		};
	}

	if (!skillOnly && candidate.fullName !== undefined && candidate.fullOffset !== undefined) {
		const fullMatch = matchCommandName(query, candidate.fullName);
		if (fullMatch) {
			return {
				tier: 4,
				score: fullMatch.score,
				labelMatches: offsetPositions(fullMatch.positions, candidate.fullOffset),
			};
		}
	}

	const descMatch = matchDescription(query, candidate.description);
	if (descMatch) {
		return {
			tier: 5,
			score: descMatch.score,
			descriptionMatches: descMatch.positions,
		};
	}

	if (candidate.aliases) {
		for (const alias of candidate.aliases) {
			const aliasMatch = matchDescription(query, alias);
			if (aliasMatch) {
				return {
					tier: 5,
					score: aliasMatch.score,
				};
			}
		}
	}

	return null;
}

function scoreCandidate(
	candidate: Candidate,
	rawQuery: string,
	mruRank: number,
	order: number,
): ScoredCandidate | null {
	const trimmed = rawQuery.trim();
	if (!trimmed) {
		return { candidate, tier: 0, score: 0, mruRank, order };
	}

	const normalized = trimmed.startsWith("/") ? trimmed.slice(1) : trimmed;
	if (!normalized) {
		return { candidate, tier: 0, score: 0, mruRank, order };
	}

	const lower = normalized.toLowerCase();
	if (lower.startsWith(SKILL_PREFIX)) {
		if (!candidate.isSkill) return null;
		const bareQuery = normalized.slice(SKILL_PREFIX.length);
		if (bareQuery.length === 0) {
			return {
				candidate,
				tier: 1,
				score: 0,
				mruRank,
				order,
				labelMatches: [1, 2, 3, 4, 5, 6],
			};
		}
		const match = scoreSingleQuery(candidate, bareQuery, true);
		if (!match) return null;
		return {
			candidate,
			tier: match.tier,
			score: match.score,
			mruRank,
			order,
			labelMatches: mergeSorted([1, 2, 3, 4, 5, 6], match.labelMatches),
			descriptionMatches: match.descriptionMatches,
		};
	}

	// Single-token query (standard `/` typing or single word in toolbar search)
	if (!/\s/.test(normalized)) {
		const match = scoreSingleQuery(candidate, normalized, false);
		if (!match) return null;
		return { candidate, mruRank, order, ...match };
	}

	// Multi-token query from toolbar inline search: every token must match name/label or description.
	const tokens = normalized.split(/\s+/).filter(Boolean);
	let worstTier: MatchTier = 0;
	let totalScore = 0;
	let labelMatches: readonly number[] | undefined;
	let descriptionMatches: readonly number[] | undefined;
	for (const token of tokens) {
		const hit = scoreSingleQuery(candidate, token, false);
		if (!hit) return null;
		if (hit.tier > worstTier) worstTier = hit.tier;
		totalScore += hit.score;
		labelMatches = mergeSorted(labelMatches, hit.labelMatches);
		descriptionMatches = mergeSorted(descriptionMatches, hit.descriptionMatches);
	}
	return { candidate, tier: worstTier, score: totalScore, mruRank, order, labelMatches, descriptionMatches };
}

function buildMruIndex(recentKeys?: readonly string[]): Map<string, number> {
	const map = new Map<string, number>();
	if (!recentKeys) return map;
	for (const key of recentKeys) {
		if (!map.has(key)) map.set(key, map.size);
	}
	return map;
}

function toSuggestion(scored: ScoredCandidate, group?: CommandGroup): CommandSuggestion {
	const { candidate, labelMatches, descriptionMatches } = scored;
	return {
		key: candidate.key,
		label: candidate.label,
		description: candidate.description,
		...(candidate.badge ? { badge: candidate.badge } : {}),
		action: candidate.action,
		...(group ? { group } : {}),
		...(labelMatches?.length ? { labelMatches } : {}),
		...(descriptionMatches?.length ? { descriptionMatches } : {}),
	};
}

function compareScored(a: ScoredCandidate, b: ScoredCandidate): number {
	if (a.tier !== b.tier) return a.tier - b.tier;
	// Exact built-in command match (e.g. `/plan`) always takes precedence over a same-named skill (`/skill:plan`)
	// regardless of MRU recency.
	if (a.tier === 0 && a.candidate.isSkill !== b.candidate.isSkill) {
		return a.candidate.isSkill ? 1 : -1;
	}
	// Gentle bounded MRU boost inside the same match tier so recently used items surface first
	// without overriding a strictly higher tier or a dramatically better alignment.
	const mruBonusA = a.mruRank < Number.POSITIVE_INFINITY ? -Math.max(1, 6 - a.mruRank) : 0;
	const mruBonusB = b.mruRank < Number.POSITIVE_INFINITY ? -Math.max(1, 6 - b.mruRank) : 0;
	const scoreDiff = a.score + mruBonusA - (b.score + mruBonusB);
	if (Math.abs(scoreDiff) > 1e-6) return scoreDiff;
	if (a.mruRank !== b.mruRank) return a.mruRank - b.mruRank;
	return a.order - b.order;
}

function rankPermissionModes(query: string, mru: Map<string, number>): CommandSuggestion[] {
	const t = getT();
	const candidates: Candidate[] = PERMISSION_MODES.map((mode) => ({
		key: `permission:${mode}`,
		label: `/permission ${mode}`,
		bareName: mode,
		bareOffset: "/permission ".length,
		description: t(PERMISSION_MODE_TEXT[mode].description),
		aliases: [t(PERMISSION_MODE_TEXT[mode].label)],
		action: "execute",
		group: "commands",
		isSkill: false,
	}));

	const trimmed = query.trim();
	if (!trimmed) {
		return candidates.map((candidate, order) =>
			toSuggestion({
				candidate,
				tier: 0,
				score: 0,
				mruRank: mru.get(candidate.key) ?? Number.POSITIVE_INFINITY,
				order,
			}),
		);
	}

	const scored: ScoredCandidate[] = [];
	for (let i = 0; i < candidates.length; i++) {
		const candidate = candidates[i]!;
		const hit = scoreCandidate(candidate, trimmed, mru.get(candidate.key) ?? Number.POSITIVE_INFINITY, i);
		if (hit) scored.push(hit);
	}
	scored.sort(compareScored);
	return scored.map((entry) => toSuggestion(entry));
}

/** `plan`: the gateway supports plan mode; without it `/plan` is not offered. */
export function commandSuggestions(
	text: string,
	skills: readonly NekoSkillInfo[],
	options: CommandSuggestionOptions = {},
): CommandSuggestion[] {
	const t = getT();
	const mru = buildMruIndex(options.recentKeys);
	const permissionsEnabled = options.permissions !== false;

	if (options.mode === "permission-mode") {
		if (!permissionsEnabled) return [];
		return rankPermissionModes(options.rawQuery ?? "", mru);
	}

	let query: string;
	if (options.rawQuery !== undefined) {
		const rawTrimmed = options.rawQuery.trimStart();
		const permSub = permissionsEnabled ? permissionModeQuery(rawTrimmed) : null;
		if (permSub !== null) return rankPermissionModes(permSub, mru);
		query = options.rawQuery;
	} else {
		const token = commandQueryAt(text, options.cursor ?? text.length);
		if (token?.kind === "permission-mode") {
			if (!permissionsEnabled) return [];
			return rankPermissionModes(token.query, mru);
		}
		if (token === null) {
			// Keep existing fallback when caller passes plain/empty text (e.g. opened menu with empty draft).
			const permSub = permissionsEnabled ? permissionModeQuery(text.trimStart()) : null;
			if (permSub !== null) return rankPermissionModes(permSub, mru);
			query = isCommandQuery(text) ? text.trimStart().slice(1) : "";
		} else {
			query = token.query;
		}
	}

	const candidates: Candidate[] = [
		{
			key: "compact",
			label: "/compact",
			bareName: "compact",
			bareOffset: 1,
			description: t("command.compact"),
			action: "complete",
			group: "commands",
			isSkill: false,
		},
		...(options.plan === true
			? [
					{
						key: "plan",
						label: "/plan",
						bareName: "plan",
						bareOffset: 1,
						description: t("command.plan"),
						action: "execute" as const,
						group: "commands" as const,
						isSkill: false,
					},
				]
			: []),
		...(permissionsEnabled
			? [
					{
						key: "permission",
						label: "/permission",
						bareName: "permission",
						bareOffset: 1,
						description: t("command.permission"),
						action: "chain" as const,
						group: "commands" as const,
						isSkill: false,
					},
				]
			: []),
		...skills.map(
			(skill): Candidate => ({
				key: `skill:${skill.name}`,
				label: `/skill:${skill.name}`,
				bareName: skill.name,
				bareOffset: "/skill:".length,
				fullName: `skill:${skill.name}`,
				fullOffset: 1,
				description: skill.description,
				...(skill.level === "builtin" ? { badge: t("command.builtin") } : {}),
				action: "complete",
				group: "skills",
				isSkill: true,
			}),
		),
	];

	const normalizedQuery = query.trim().replace(/^\/+/, "");
	// Empty query -> browse mode with grouped sections (recent / commands / skills).
	if (normalizedQuery === "") {
		const recentEntries: ScoredCandidate[] = [];
		const usedKeys = new Set<string>();
		if (mru.size > 0) {
			const available = candidates
				.map((candidate, order) => ({
					candidate,
					tier: 0 as MatchTier,
					score: 0,
					mruRank: mru.get(candidate.key) ?? Number.POSITIVE_INFINITY,
					order,
				}))
				.filter((entry) => entry.mruRank < Number.POSITIVE_INFINITY)
				.sort((a, b) => a.mruRank - b.mruRank)
				.slice(0, MAX_RECENT_ITEMS);
			for (const entry of available) {
				recentEntries.push(entry);
				usedKeys.add(entry.candidate.key);
			}
		}

		const results: CommandSuggestion[] = [];
		for (const entry of recentEntries) results.push(toSuggestion(entry, "recent"));
		for (let i = 0; i < candidates.length; i++) {
			const candidate = candidates[i]!;
			if (usedKeys.has(candidate.key)) continue;
			results.push(
				toSuggestion({ candidate, tier: 0, score: 0, mruRank: Number.POSITIVE_INFINITY, order: i }, candidate.group),
			);
		}
		return results;
	}

	// Non-empty query -> flat relevance-ranked list (no grouping).
	const scored: ScoredCandidate[] = [];
	for (let i = 0; i < candidates.length; i++) {
		const candidate = candidates[i]!;
		const hit = scoreCandidate(candidate, normalizedQuery, mru.get(candidate.key) ?? Number.POSITIVE_INFINITY, i);
		if (hit) scored.push(hit);
	}
	scored.sort(compareScored);
	return scored.map((entry) => toSuggestion(entry));
}
