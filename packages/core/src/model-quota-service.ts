import { type ModelLoginId, supportsModelLogin } from "./credential-providers.ts";
import type { ModelAuth } from "./model-auth.ts";
import { createQuotaReader, type ModelQuota, type Parser, type QuotaResult, verified } from "./model-quota.ts";
import { QUOTA_LIMITS, type QuotaFailure } from "./model-quota-limits.ts";

export type QuotaEntry = {
	quota?: ModelQuota;
	updatedAt?: number;
	refreshing?: boolean;
	failed?: boolean;
	/** Set with `failed`: what went wrong with the newest query, never the upstream text. */
	reason?: QuotaFailure;
	busy?: boolean;
};

export type QuotaState = { revision: number; items: Record<string, QuotaEntry> };
export type ModelQuotaService = ReturnType<typeof createModelQuota>;

// "skipped": no request was made, so there is no service failure to back off from.
type Outcome = QuotaResult | { status: "skipped" };

type Slot = {
	start: number;
	failures: number;
	retry: number;
	server: number;
	active?: AbortController;
};

// A runtime owns one instance. All limits use monotonic time; only display timestamps use wall time.
export function createModelQuota(
	auth: ModelAuth,
	parsers: Partial<Record<ModelLoginId, Parser>> = verified,
	clock = () => performance.now(),
) {
	const read = createQuotaReader(parsers);
	const slots = new Map<ModelLoginId, Slot>();
	const listeners = new Set<(state: QuotaState) => void>();
	let state: QuotaState = { revision: 1, items: {} };
	let closed = false;
	let active = 0;

	function publish(id: ModelLoginId, entry?: QuotaEntry) {
		const items = { ...state.items };
		if (entry) items[id] = entry;
		else delete items[id];
		state = { revision: state.revision + 1, items };
		for (const fn of listeners) {
			try {
				fn(state);
			} catch {
				// An optional subscriber must not fail a committed login or another client.
			}
		}
	}
	function clear(id: ModelLoginId) {
		const slot = slots.get(id);
		slots.delete(id);
		slot?.active?.abort();
		if (state.items[id]) publish(id);
	}

	async function query(id: ModelLoginId, signal: AbortSignal): Promise<Outcome> {
		const authorization = await auth.quotaAuthorization(id);
		if (signal.aborted) return { status: "unavailable", reason: "timeout" };
		if (!authorization) return { status: "skipped" };
		return read(authorization, signal);
	}

	async function run(id: ModelLoginId, slot: Slot, controller: AbortController) {
		const { signal } = controller;
		const timer = setTimeout(() => controller.abort(), QUOTA_LIMITS.requestTimeoutMs);
		let result: Outcome;
		try {
			// Even a stalled store or a transport ignoring abort must not pin a slot.
			result = await Promise.race([
				new Promise<Outcome>((resolve) =>
					signal.addEventListener("abort", () => resolve({ status: "unavailable", reason: "timeout" }), { once: true }),
				),
				query(id, signal),
			]);
		} catch {
			result = { status: "unavailable", reason: "network" };
		} finally {
			clearTimeout(timer);
			active--;
			slot.active = undefined;
		}
		if (slots.get(id) !== slot) return;
		if (result.status === "obsolete" || result.status === "disabled") return clear(id);
		if (result.status === "skipped") {
			publish(id, { ...state.items[id], failed: true, reason: "expired", refreshing: false });
			return;
		}
		if (result.status === "ok") {
			slot.failures = 0;
			slot.retry = 0;
			publish(id, { quota: result.quota, updatedAt: Date.now() });
			return;
		}
		if (result.status === "unavailable" && result.reason === "unsupported") {
			publish(id, { failed: true, reason: "unsupported", refreshing: false });
			return;
		}
		const now = clock();
		slot.retry = now + Math.min(30, 5 * 2 ** slot.failures) * 60000;
		slot.failures = Math.min(slot.failures + 1, 3);
		if (result.status === "limited") slot.server = now + (result.retryAfterMs ?? 0);
		const reason = result.status === "unavailable" ? result.reason : result.status === "limited" ? "limited" : "format";
		publish(id, { ...state.items[id], failed: true, reason, refreshing: false });
	}
	function request(id: string, manual = false) {
		if (closed || !supportsModelLogin(id) || !parsers[id]) return;
		const slot = slots.get(id) ?? { start: -Infinity, failures: 0, retry: 0, server: 0 };
		const now = clock();
		if (
			slot.active ||
			now < slot.server ||
			now - slot.start < (manual ? QUOTA_LIMITS.manualIntervalMs : QUOTA_LIMITS.autoIntervalMs) ||
			(!manual && now < slot.retry)
		)
			return;
		if (active >= 2) {
			if (manual) publish(id, { ...state.items[id], busy: true });
			return;
		}
		slots.set(id, slot);
		slot.start = now;
		active++;
		const controller = new AbortController();
		slot.active = controller;
		void run(id, slot, controller);
		publish(id, { ...state.items[id], refreshing: true, busy: false });
	}
	return {
		request,
		authorizationChanged(id: ModelLoginId, oauth: boolean) {
			clear(id);
			if (oauth) request(id);
		},
		snapshot: () => state,
		subscribe(fn: (state: QuotaState) => void) {
			listeners.add(fn);
			return () => {
				listeners.delete(fn);
			};
		},
		close() {
			closed = true;
			listeners.clear();
			for (const id of slots.keys()) clear(id);
		},
	};
}
