/**
 * Zero-dependency fuzzy & multi-signal matcher for Web/Desktop slash commands.
 *
 * Lower tier and lower score mean a better match.
 * Tiers:
 *   0 - exact bare name match
 *   1 - prefix match on bare name
 *   2 - contiguous substring or all-word-boundary acronym on bare name
 *   3 - subsequence fuzzy match on bare name
 *   4 - full-label match (e.g. `skill:...`)
 *   5 - guarded description substring match
 */

export type MatchTier = 0 | 1 | 2 | 3 | 4 | 5;

export interface TextMatch {
	readonly score: number;
	readonly positions: readonly number[];
}

export interface RankedTextMatch extends TextMatch {
	readonly tier: Exclude<MatchTier, 4 | 5>;
}

const WORD_BOUNDARY = /[\s\-_./:]/;
const MAX_DP_QUERY = 32;
const MAX_DP_TEXT = 160;

function hasNonAscii(value: string): boolean {
	for (let i = 0; i < value.length; i++) {
		if (value.charCodeAt(i) > 0x7f) return true;
	}
	return false;
}

export function isWordBoundary(text: string, index: number): boolean {
	if (index <= 0) return true;
	const prev = text[index - 1];
	return prev !== undefined && WORD_BOUNDARY.test(prev);
}

/** Score a sorted list of matched indices in `textLower` (lower is better). */
function scorePositions(textLower: string, positions: readonly number[]): number {
	let score = 0;
	let last = -1;
	let run = 0;
	for (const i of positions) {
		if (last === i - 1) {
			run++;
			score -= Math.min(run, 4) * 6;
		} else {
			run = 1;
			if (last >= 0) {
				const gap = i - last - 1;
				score += 2 + (gap - 1) * 0.25;
			}
		}
		if (isWordBoundary(textLower, i)) score -= 12;
		score += i * 0.1;
		last = i;
	}
	return score;
}

/** Find the best contiguous occurrence of `needle` inside `haystack` (both lowercase). */
function bestContiguousMatch(needle: string, haystack: string): TextMatch | null {
	let best: TextMatch | null = null;
	for (let start = haystack.indexOf(needle); start !== -1; start = haystack.indexOf(needle, start + 1)) {
		const positions: number[] = [];
		for (let k = 0; k < needle.length; k++) positions.push(start + k);
		const score = scorePositions(haystack, positions);
		if (best === null || score < best.score) best = { score, positions };
	}
	return best;
}

/** Greedy subsequence fallback for unusually long inputs. */
function greedySubsequenceMatch(needle: string, haystack: string): TextMatch | null {
	const positions: number[] = [];
	let last = -1;
	for (let q = 0; q < needle.length; q++) {
		const found = haystack.indexOf(needle[q]!, last + 1);
		if (found === -1) return null;
		positions.push(found);
		last = found;
	}
	return { score: scorePositions(haystack, positions), positions };
}

/**
 * Optimal subsequence alignment using affine gap penalty so word-boundary acronyms
 * (e.g. `oe` -> `openspec-explore`) and contiguous runs beat scattered early letters.
 */
function optimalSubsequenceMatch(needle: string, haystack: string): TextMatch | null {
	const qLen = needle.length;
	const tLen = haystack.length;
	if (qLen === 0) return { score: 0, positions: [] };
	if (qLen > tLen) return null;
	if (qLen > MAX_DP_QUERY || tLen > MAX_DP_TEXT) {
		const greedy = greedySubsequenceMatch(needle, haystack);
		const contiguous = bestContiguousMatch(needle, haystack);
		if (!greedy) return contiguous;
		if (!contiguous) return greedy;
		return contiguous.score <= greedy.score ? contiguous : greedy;
	}

	const INF = Number.POSITIVE_INFINITY;
	const best: number[][] = Array.from({ length: qLen }, () => new Array<number>(tLen).fill(INF));
	const prev: number[][] = Array.from({ length: qLen }, () => new Array<number>(tLen).fill(-1));
	const run: number[][] = Array.from({ length: qLen }, () => new Array<number>(tLen).fill(0));

	const firstChar = needle[0]!;
	let hasFirst = false;
	for (let t = 0; t < tLen; t++) {
		if (haystack[t] !== firstChar) continue;
		hasFirst = true;
		best[0]![t] = (isWordBoundary(haystack, t) ? -12 : 0) + t * 0.1;
		run[0]![t] = 1;
	}
	if (!hasFirst) return null;

	for (let q = 1; q < qLen; q++) {
		const ch = needle[q]!;
		const prevRow = best[q - 1]!;
		const prevRunRow = run[q - 1]!;
		const curRow = best[q]!;
		const curPrev = prev[q]!;
		const curRun = run[q]!;
		let matchedRow = false;

		for (let t = q; t < tLen; t++) {
			if (haystack[t] !== ch) continue;
			const boundaryBonus = isWordBoundary(haystack, t) ? -12 : 0;
			const posPenalty = t * 0.1;
			let minScore = INF;
			let bestP = -1;
			let bestRun = 1;

			for (let p = q - 1; p < t; p++) {
				const base = prevRow[p]!;
				if (base === INF) continue;
				let stepScore: number;
				let nextRun: number;
				if (p === t - 1) {
					nextRun = prevRunRow[p]! + 1;
					stepScore = -Math.min(nextRun, 4) * 6;
				} else {
					nextRun = 1;
					const gap = t - p - 1;
					stepScore = 2 + (gap - 1) * 0.25;
				}
				const candidate = base + stepScore + boundaryBonus + posPenalty;
				if (candidate < minScore) {
					minScore = candidate;
					bestP = p;
					bestRun = nextRun;
				}
			}

			if (bestP !== -1) {
				matchedRow = true;
				curRow[t] = minScore;
				curPrev[t] = bestP;
				curRun[t] = bestRun;
			}
		}
		if (!matchedRow) return null;
	}

	const lastRow = best[qLen - 1]!;
	let endIdx = -1;
	let endScore = INF;
	for (let t = qLen - 1; t < tLen; t++) {
		const value = lastRow[t]!;
		if (value < endScore) {
			endScore = value;
			endIdx = t;
		}
	}
	if (endIdx === -1) return null;

	const positions = new Array<number>(qLen);
	let cur = endIdx;
	for (let q = qLen - 1; q >= 0; q--) {
		positions[q] = cur;
		cur = prev[q]![cur]!;
	}
	return { score: endScore, positions };
}

function isContiguous(positions: readonly number[]): boolean {
	for (let i = 1; i < positions.length; i++) {
		if (positions[i]! !== positions[i - 1]! + 1) return false;
	}
	return positions.length > 0;
}

/**
 * Match a query against a command/skill name (case-insensitive) and classify into Tiers 0-3.
 */
export function matchCommandName(query: string, name: string): RankedTextMatch | null {
	const needle = query.toLowerCase();
	const haystack = name.toLowerCase();
	if (needle.length === 0) return { tier: 0, score: 0, positions: [] };
	if (needle.length > haystack.length) return null;

	if (needle === haystack) {
		const positions = Array.from({ length: needle.length }, (_, i) => i);
		return { tier: 0, score: -1000, positions };
	}

	if (haystack.startsWith(needle)) {
		const positions = Array.from({ length: needle.length }, (_, i) => i);
		return {
			tier: 1,
			score: scorePositions(haystack, positions) + (haystack.length - needle.length) * 0.05,
			positions,
		};
	}

	const contiguous = bestContiguousMatch(needle, haystack);
	const optimal = optimalSubsequenceMatch(needle, haystack);
	if (!optimal && !contiguous) return null;

	// Single-character hits only qualify for Tier 2 when they land on a word boundary.
	if (needle.length === 1) {
		const hit = optimal ?? contiguous!;
		const atBoundary = hit.positions.every((idx) => isWordBoundary(haystack, idx));
		return { tier: atBoundary ? 2 : 3, score: hit.score, positions: hit.positions };
	}

	// Prefer contiguous match if it is at least as good, or if optimal is scattered without being an all-boundary acronym.
	const optimalAllBoundary = optimal?.positions.every((idx) => isWordBoundary(haystack, idx)) ?? false;
	if (contiguous && (!optimal || contiguous.score <= optimal.score || !optimalAllBoundary)) {
		return { tier: 2, score: contiguous.score, positions: contiguous.positions };
	}

	if (!optimal) return null;
	if (optimalAllBoundary || isContiguous(optimal.positions)) {
		return { tier: 2, score: optimal.score, positions: optimal.positions };
	}
	return { tier: 3, score: optimal.score, positions: optimal.positions };
}

/**
 * Guarded description matching: only contiguous substring(s) per whitespace token.
 * Requires >= 2 ASCII characters or >= 1 non-ASCII (e.g. CJK) character to avoid single-letter noise.
 */
export function matchDescription(query: string, description: string): TextMatch | null {
	const trimmed = query.trim();
	if (!trimmed) return null;
	const tokens = trimmed.toLowerCase().split(/\s+/).filter(Boolean);
	if (tokens.length === 0) return null;
	if (tokens.length === 1 && !hasNonAscii(trimmed) && trimmed.length < 2) return null;

	const descLower = description.toLowerCase();
	const matched = new Set<number>();
	let score = 0;

	for (const token of tokens) {
		if (!hasNonAscii(token) && token.length < 2 && tokens.length === 1) return null;
		const idx = descLower.indexOf(token);
		if (idx === -1) return null;
		score += idx * 0.1;
		for (let i = idx; i < idx + token.length; i++) matched.add(i);
	}

	return {
		score,
		positions: [...matched].sort((a, b) => a - b),
	};
}

/** Offset matched character positions when matching against a suffix slice of a full label. */
export function offsetPositions(positions: readonly number[], offset: number): readonly number[] {
	if (offset === 0 || positions.length === 0) return positions;
	return positions.map((index) => index + offset);
}
