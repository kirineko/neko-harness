const hour = 3600000;

type Status = {
	provider: string;
	checkedAt: number;
	state: "refreshing" | "updated" | "unchanged" | "failed" | "cached";
};

export type CatalogSnapshot = { revision: number; offline: boolean; items: Status[] };

type Job = { controller: AbortController; running: boolean; updated: boolean };

export class ModelCatalog {
	readonly #listeners = new Set<() => void>();
	readonly #statuses = new Map<string, Status>();
	readonly #jobs = new Map<string, Job>();
	readonly #timers = new Map<string, NodeJS.Timeout>();
	readonly #eligible = new Set<string>();
	readonly #checking = new Map<string, symbol>();
	readonly #offline: boolean;
	readonly #refresh: (id: string, signal: AbortSignal) => Promise<void>;
	#revision = 0;
	#closed = false;

	constructor(offline: boolean, refresh: (id: string, signal: AbortSignal) => Promise<void>) {
		this.#offline = offline;
		this.#refresh = refresh;
	}

	snapshot(): CatalogSnapshot {
		return { revision: this.#revision, offline: this.#offline, items: [...this.#statuses.values()] };
	}

	subscribe(fn: () => void) {
		this.#listeners.add(fn);
		return () => {
			this.#listeners.delete(fn);
		};
	}

	#notify() {
		for (const fn of this.#listeners) fn();
	}

	changed(id: string) {
		const job = this.#jobs.get(id);
		if (job) job.updated = true;
		this.#revision++;
		this.#notify();
	}

	restore(id: string, checkedAt: number, state: "cached" | "unchanged" = "cached") {
		this.#statuses.set(id, { provider: id, state, checkedAt });
	}

	async configure(id: string, enabled: boolean, configured: () => Promise<boolean>) {
		if (this.#closed || this.#offline) return;
		const token = Symbol();
		this.#checking.set(id, token);
		const active = enabled && (await configured().catch(() => false));
		if (this.#closed || this.#checking.get(id) !== token) return;
		if (!active) {
			this.#eligible.delete(id);
			clearTimeout(this.#timers.get(id));
			const job = this.#jobs.get(id);
			this.#jobs.delete(id);
			job?.controller.abort();
			if (job) {
				this.#statuses.delete(id);
				this.#notify();
				this.#pump();
			}
			return;
		}
		this.#eligible.add(id);
		if (!this.#jobs.has(id)) this.#schedule(id);
	}

	#schedule(id: string) {
		const last = this.#statuses.get(id);
		const wait = last ? last.checkedAt + (last.state === "failed" ? 5 * 60000 : 4 * hour) - Date.now() : 0;
		clearTimeout(this.#timers.get(id));
		if (wait <= 0) this.request(id);
		else this.#timers.set(id, setTimeout(() => this.request(id), Math.min(wait, 4 * hour)).unref());
	}

	request(id: string) {
		if (this.#closed || !this.#eligible.has(id)) return false;
		if (this.#jobs.has(id)) return true;
		clearTimeout(this.#timers.get(id));
		this.#jobs.set(id, { running: false, updated: false, controller: new AbortController() });
		this.#statuses.set(id, { provider: id, state: "refreshing", checkedAt: this.#statuses.get(id)?.checkedAt ?? 0 });
		this.#notify();
		this.#pump();
		return true;
	}

	#pump() {
		let capacity = 4 - [...this.#jobs.values()].filter((j) => j.running).length;
		for (const [id, job] of this.#jobs) {
			if (job.running) continue;
			if (capacity-- <= 0) break;
			job.running = true;
			void this.#run(id, job);
		}
	}

	async #run(id: string, job: Job) {
		const timeout = setTimeout(() => job.controller.abort(), 15000);
		let state: Status["state"] = "failed";
		try {
			await this.#refresh(id, job.controller.signal);
			job.controller.signal.throwIfAborted();
			state = job.updated ? "updated" : "unchanged";
		} catch {
			/* Never expose transport errors or credentials to clients. */
		} finally {
			clearTimeout(timeout);
		}
		if (this.#jobs.get(id) !== job) return;
		this.#jobs.delete(id);
		this.#statuses.set(id, { provider: id, state, checkedAt: Date.now() });
		this.#schedule(id);
		this.#notify();
		this.#pump();
	}

	close() {
		this.#closed = true;
		for (const job of this.#jobs.values()) job.controller.abort();
		this.#jobs.clear();
		for (const timer of this.#timers.values()) clearTimeout(timer);
		this.#listeners.clear();
	}
}
