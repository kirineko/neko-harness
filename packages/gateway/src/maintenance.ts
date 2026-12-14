import { invalid } from "@earendil-works/chord";

/** One gate per generation. A retired generation can never admit another call. */
export class MaintenanceGate {
	readonly #onFatal: (cause: unknown) => void;

	constructor(onFatal: (cause: unknown) => void) {
		this.#onFatal = onFatal;
	}

	#calls = new Set<Promise<unknown>>();
	#locked = false;
	#retired = false;
	#operation: Promise<unknown> | undefined;

	get busy() {
		return this.#locked;
	}

	async drain() {
		await this.#operation?.catch(() => {});
	}

	run<T>(action: () => Promise<T>): Promise<T> {
		if (this.#locked) return Promise.reject(invalid("args", "STORAGE_BUSY"));
		const result = Promise.resolve().then(action);
		this.#calls.add(result);
		const release = () => this.#calls.delete(result);
		void result.then(release, release);
		return result;
	}

	// Chord factories are synchronous. Leave state members untouched and count method calls.
	guard<T extends object>(host: T): T {
		return new Proxy(host, {
			get: (target, key) => {
				if (key !== "serve") return Reflect.get(target, key, target);
				return (contract: unknown, factory: (...args: unknown[]) => object, ...rest: unknown[]) => {
					const wrapped = (...args: unknown[]) => {
						const members = factory(...args);
						return new Proxy(members, {
							get: (object, name) => {
								const member = Reflect.get(object, name);
								return typeof member === "function"
									? (...input: unknown[]) => this.run(async () => Reflect.apply(member, object, input))
									: member;
							},
						});
					};
					return Reflect.apply(Reflect.get(target as object, key), target, [contract, wrapped, ...rest]);
				};
			},
		});
	}

	async maintain<T>(
		check: () => Promise<void>,
		close: () => Promise<void>,
		work: () => T,
		reopen: () => Promise<void>,
	): Promise<T> {
		if (this.#locked) throw Error("STORAGE_BUSY");
		this.#locked = true;
		const perform = async () => {
			try {
				await Promise.allSettled([...this.#calls]);
				await check();
				this.#retired = true;
				try {
					await close();
				} catch (cause) {
					this.#onFatal(cause);
					throw Error("STORAGE_CLOSE_FAILED", { cause });
				}
				let result: { ok: true; value: T } | { ok: false; error: unknown };
				try {
					result = { ok: true, value: work() };
				} catch (error) {
					result = { ok: false, error };
				}
				try {
					await reopen();
				} catch (cause) {
					this.#onFatal(cause);
					throw Error(result.ok ? "STORAGE_COMMITTED_REOPEN_FAILED" : "STORAGE_REOPEN_FAILED", { cause });
				}
				if (!result.ok) throw result.error;
				return result.value;
			} finally {
				this.#locked = this.#retired;
			}
		};
		const operation = perform();
		this.#operation = operation;
		return operation;
	}
}
