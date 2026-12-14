import { chmod, mkdir, open, readFile, stat, unlink } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import type { Credential, CredentialStore, OAuthCredential } from "@earendil-works/pi-ai";
import { type ModelLoginId, supportsModelLogin } from "./credential-providers.ts";
import { type RenameWithRetryDeps, renameWithRetry } from "./rename-with-retry.ts";

const STALE_LOCK_MS = 30_000;

// Pi may hold the write lock for a bounded 15 s token refresh.
const LOCK_ATTEMPTS = 720;
const LOCK_RETRY_MS = 25;

/** Lock-wait overrides; production uses the defaults, tests shrink them to avoid real waiting. */
export type CredentialLockOptions = { lockAttempts?: number; lockRetryMs?: number };

export {
	CREDENTIAL_PROVIDERS,
	type CredentialProviderId,
	type CredentialProviderSpec,
	credentialProvider,
	DEFAULT_ENABLED_PROVIDERS,
	isCredentialProvider,
	isModelProvider,
	LOCKED_PROVIDERS,
	MODEL_PROVIDERS,
	type ModelProviderId,
	normalizeEnabledProviders,
	providerEnvVars,
	SEARCH_CREDENTIAL_PROVIDERS,
} from "./credential-providers.ts";

export type CredentialStatus = {
	savedConfigured: boolean;
	environmentConfigured: boolean;
	mode?: "key" | "oauth";
	oauthConfigured?: boolean;
	loginPending?: boolean;
	source: "oauth" | "saved" | "environment" | "runtime" | "keyless" | "none";
};

export const DEFAULT_CREDENTIALS_PATH = join(homedir(), ".neko", "credentials.json");

export type LoginRecord = {
	type: "model_login";
	mode: "key" | "oauth";
	deviceId: string;
	revision: number;
	credential?: OAuthCredential;
};

type LoginUpdate = (record: LoginRecord) => Promise<LoginRecord>;

export interface LoginStore {
	readLogin(id: ModelLoginId): Promise<LoginRecord | undefined>;
	updateLogin(id: ModelLoginId, update: LoginUpdate, signal?: AbortSignal): Promise<LoginRecord>;
}

function initial(): LoginRecord {
	return { type: "model_login", mode: "key", deviceId: crypto.randomUUID(), revision: 0 };
}

const prefix = "neko:login:";

type Data = Record<string, Credential | LoginRecord>;

function loginEntry(data: Data, id: ModelLoginId) {
	const v = data[prefix + id];
	return v?.type === "model_login" ? v : undefined;
}

function entry(data: Data, id: string) {
	const v = Object.hasOwn(data, id) ? data[id] : undefined;
	return v?.type === "model_login" ? undefined : v;
}

function validLogin(r: LoginRecord) {
	const c = r.credential;
	return (
		r.type === "model_login" &&
		(r.mode === "key" || r.mode === "oauth") &&
		typeof r.deviceId === "string" &&
		Number.isSafeInteger(r.revision) &&
		r.revision >= 0 &&
		(c === undefined ||
			(c?.type === "oauth" &&
				typeof c.access === "string" &&
				c.access.length > 0 &&
				typeof c.refresh === "string" &&
				Number.isFinite(c.expires)))
	);
}

class MemoryLogins implements LoginStore {
	#records = new Map<ModelLoginId, LoginRecord>();
	#tail = Promise.resolve();

	async readLogin(id: ModelLoginId) {
		return structuredClone(this.#records.get(id));
	}

	updateLogin(id: ModelLoginId, update: LoginUpdate, signal?: AbortSignal) {
		const result = this.#tail.then(async () => {
			const next = await update((await this.readLogin(id)) ?? initial());
			if (!validLogin(next)) throw new Error("Invalid login record");
			signal?.throwIfAborted();
			this.#records.set(id, structuredClone(next));
			return next;
		});
		this.#tail = result.then(
			() => {},
			() => {},
		);
		return result;
	}
}

const memory = new WeakMap<CredentialStore, LoginStore>();

export function loginStore(store: CredentialStore): LoginStore {
	if (store instanceof FileCredentialStore) return store;
	let logins = memory.get(store);
	if (!logins) {
		logins = new MemoryLogins();
		memory.set(store, logins);
	}
	return logins;
}

/** Atomic file replacement plus an exclusive lock shared by all processes. */
export class FileCredentialStore implements CredentialStore {
	readonly path: string;
	readonly #renameDeps: RenameWithRetryDeps;
	readonly #lockAttempts: number;
	readonly #lockRetryMs: number;

	constructor(path = DEFAULT_CREDENTIALS_PATH, renameDeps: RenameWithRetryDeps = {}, lock: CredentialLockOptions = {}) {
		this.path = path;
		this.#renameDeps = renameDeps;
		this.#lockAttempts = lock.lockAttempts ?? LOCK_ATTEMPTS;
		this.#lockRetryMs = lock.lockRetryMs ?? LOCK_RETRY_MS;
	}

	async #read(): Promise<Data> {
		try {
			const data: unknown = JSON.parse(await readFile(this.path, "utf8"));
			if (!data || typeof data !== "object" || Array.isArray(data)) throw new Error();
			for (const [id, item] of Object.entries(data)) {
				if (id.startsWith(prefix)) {
					if (!supportsModelLogin(id.slice(prefix.length)) || !item || !validLogin(item)) throw new Error();
					continue;
				}
				if (!item || typeof item !== "object" || !["api_key", "oauth"].includes(item.type)) throw new Error();
			}
			await chmod(this.path, 0o600);
			return data as Data;
		} catch (error) {
			if ((error as NodeJS.ErrnoException).code === "ENOENT") return {};
			throw new Error("Cannot read credential storage.");
		}
	}

	async read(id: string) {
		const data = await this.#read();
		return entry(data, id);
	}

	async readLogin(id: ModelLoginId) {
		return loginEntry(await this.#read(), id);
	}

	updateLogin(id: ModelLoginId, update: LoginUpdate, signal?: AbortSignal) {
		return this.#write(async (data) => {
			const next = await update(loginEntry(data, id) ?? initial());
			if (!validLogin(next)) throw new Error("Invalid login record");
			data[prefix + id] = next;
			return next;
		}, signal);
	}

	async list() {
		return Object.entries(await this.#read()).flatMap(([providerId, value]) =>
			value.type === "model_login" ? [] : [{ providerId, type: value.type }],
		);
	}

	async #write<T>(operation: (data: Data) => Promise<T>, signal?: AbortSignal): Promise<T> {
		await mkdir(dirname(this.path), { recursive: true, mode: 0o700 });
		const lockPath = `${this.path}.lock`;
		let lock: Awaited<ReturnType<typeof open>>;
		let reclaimed = false;
		for (let attempt = 0; ; attempt++) {
			signal?.throwIfAborted();
			try {
				lock = await open(lockPath, "wx", 0o600);
				break;
			} catch (error) {
				if ((error as NodeJS.ErrnoException).code !== "EEXIST" || attempt >= this.#lockAttempts)
					throw new Error("Credential storage is busy or unavailable.");
				// A holder that died mid-write leaves the lock behind; a refresh is bounded below the stale threshold.
				if (!reclaimed) {
					const info = await stat(lockPath).catch(() => undefined);
					if (info && Date.now() - info.mtimeMs > STALE_LOCK_MS) {
						reclaimed = true;
						await unlink(lockPath).catch(() => {});
						continue;
					}
				}
				await new Promise((resolve) => setTimeout(resolve, this.#lockRetryMs));
			}
		}
		const temporary = `${this.path}.${crypto.randomUUID()}.tmp`;
		let callbackFailed = false;
		try {
			const data = await this.#read();
			let result: T;
			try {
				result = await operation(data);
			} catch (error) {
				callbackFailed = true;
				throw error;
			}
			const file = await open(temporary, "wx", 0o600);
			try {
				await file.writeFile(JSON.stringify(data));
				await file.sync();
			} finally {
				await file.close();
			}
			// An abort during the rename retries must also stop the replacement, not only one before the first attempt.
			signal?.throwIfAborted();
			await renameWithRetry(temporary, this.path, signal ? { ...this.#renameDeps, signal } : this.#renameDeps);
			return result;
		} catch (error) {
			if (callbackFailed) throw error;
			throw new Error("Cannot update credential storage.");
		} finally {
			await unlink(temporary).catch(() => {});
			await lock.close();
			await unlink(lockPath);
		}
	}

	modify(id: string, fn: (value: Credential | undefined) => Promise<Credential | undefined>) {
		return this.#write(async (data) => {
			if (id.startsWith(prefix)) throw new Error("Reserved credential ID");
			const next = await fn(entry(data, id));
			if (next !== undefined)
				Object.defineProperty(data, id, { value: next, enumerable: true, configurable: true, writable: true });
			return entry(data, id);
		});
	}

	delete(id: string) {
		return this.#write(async (data) => {
			if (!id.startsWith(prefix)) delete data[id];
		});
	}
}

export { InMemoryCredentialStore } from "@earendil-works/pi-ai";
