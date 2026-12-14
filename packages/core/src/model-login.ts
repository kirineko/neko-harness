import {
	type AuthInteraction,
	type Credential,
	createModels,
	InMemoryCredentialStore,
	type LoginOptions,
} from "@earendil-works/pi-ai";
import { builtinProviders } from "@earendil-works/pi-ai/providers/all";
import { type ModelLoginId, supportsModelLogin } from "./credential-providers.ts";
import type { ModelAuth } from "./model-auth.ts";

export type LoginView = {
	flowId: string;
	phase: "waiting" | "done" | "failed" | "expired" | "port";
	url?: string;
	code?: string;
	manual?: boolean;
};

type Flow = {
	owner: string;
	view: LoginView;
	controller: AbortController;
	timer: NodeJS.Timeout;
	answer?: (value: string) => void;
};

type Login = (id: ModelLoginId, interaction: AuthInteraction, options: LoginOptions) => Promise<Credential>;

const piLogin: Login = async (id, interaction, options) => {
	const models = createModels({ credentials: new InMemoryCredentialStore() });
	models.setProvider(builtinProviders().find((p) => p.id === id)!);
	return models.login(id, "oauth", interaction, options);
};

function check(id: string): asserts id is ModelLoginId {
	if (!supportsModelLogin(id)) throw new Error("Unsupported login provider");
}

/** Only the originating connection can read or answer an interactive prompt. */
export class ModelLogin {
	#flows = new Map<ModelLoginId, Flow>();
	#listeners = new Set<() => void>();
	#auth: ModelAuth;
	#login: Login;
	#committed?: (id: ModelLoginId, oauth: boolean) => void;

	constructor(auth: ModelAuth, login: Login = piLogin, committed?: (id: ModelLoginId, oauth: boolean) => void) {
		this.#committed = committed;
		this.#auth = auth;
		this.#login = login;
	}

	/** Login flow transitions. Explicit method selections are published by the caller after commit. */
	onFlowChange(listener: () => void) {
		this.#listeners.add(listener);
		return () => this.#listeners.delete(listener);
	}

	#changed() {
		for (const listener of this.#listeners) listener();
	}

	busy(id: ModelLoginId) {
		return this.#flows.get(id)?.view.phase === "waiting";
	}

	#clear(id: ModelLoginId, notify = true) {
		const f = this.#flows.get(id);
		if (!f) return;
		this.#flows.delete(id);
		clearTimeout(f.timer);
		f.controller.abort();
		if (notify && f.view.phase === "waiting") this.#changed();
	}

	disconnect(owner: string) {
		for (const [id, f] of this.#flows) if (f.owner === owner) this.#clear(id);
	}

	close() {
		this.#listeners.clear();
		for (const id of this.#flows.keys()) this.#clear(id);
	}

	async change(provider: string, action: "logout" | "key" | "oauth") {
		check(provider);
		const cancelled = this.busy(provider);
		this.#clear(provider, false);
		try {
			if (action === "logout") await this.#auth.logout(provider);
			else await this.#auth.select(provider, action);
			this.#committed?.(provider, action === "oauth");
		} catch (error) {
			// Even a rejected selection invalidates an in-flight login.
			if (cancelled) this.#changed();
			throw error;
		}
	}

	interact(
		owner: string,
		provider: string,
		action: "start" | "poll" | "answer" | "cancel",
		flowId?: string,
		value?: string,
	): LoginView {
		check(provider);
		const id = provider;
		if (action === "start") {
			if (this.busy(id)) throw new Error("Login already in progress");
			this.#clear(id);
			const controller = new AbortController();
			const f: Flow = {
				owner,
				controller,
				view: { flowId: crypto.randomUUID(), phase: "waiting" },
				timer: setTimeout(() => this.#finish(id, f, "expired"), 600000).unref(),
			};
			this.#flows.set(id, f);
			this.#changed();
			void this.#run(id, f).then(
				() => this.#finish(id, f, "done"),
				(e) =>
					this.#finish(
						id,
						f,
						e instanceof Error && e.message.includes("Port 1455 is in use")
							? "port"
							: e instanceof Error && e.message.includes("sign-in timed out")
								? "expired"
								: "failed",
					),
			);
			return { ...f.view };
		}
		const f = this.#flows.get(id);
		if (!f || f.owner !== owner || flowId !== f.view.flowId) throw new Error("Login unavailable");
		if (action === "cancel") {
			this.#clear(id);
			return { flowId, phase: "done" };
		}
		if (action === "answer") {
			if (!f.answer || !value?.trim()) throw new Error("No pending input");
			f.answer(value.trim());
			f.answer = undefined;
			f.view.manual = false;
		}
		return { ...f.view };
	}

	#finish(id: ModelLoginId, f: Flow, phase: LoginView["phase"]) {
		if (this.#flows.get(id) !== f || f.view.phase !== "waiting") return;
		clearTimeout(f.timer);
		f.view = { flowId: f.view.flowId, phase };
		f.answer = undefined;
		f.controller.abort();
		f.timer = setTimeout(() => this.#clear(id), 60000).unref();
		this.#changed();
	}

	async #run(id: ModelLoginId, f: Flow) {
		const signal = f.controller.signal;
		const record = await this.#auth.records.updateLogin(id, async (r) => r, signal);
		signal.throwIfAborted();
		const credential = await this.#login(
			id,
			{
				signal,
				notify: (event) => {
					if (signal.aborted) return;
					if (event.type === "auth_url") f.view.url = event.url;
					if (event.type === "device_code") {
						f.view.url = event.verificationUri;
						f.view.code = event.userCode;
						if (event.expiresInSeconds !== undefined && event.expiresInSeconds < 600) {
							clearTimeout(f.timer);
							f.timer = setTimeout(() => this.#finish(id, f, "expired"), event.expiresInSeconds * 1000).unref();
						}
					}
				},
				prompt: async (prompt) => {
					if (prompt.type !== "manual_code") throw new Error("Unexpected login prompt");
					const stop = prompt.signal ? AbortSignal.any([signal, prompt.signal]) : signal;
					stop.throwIfAborted();
					f.view.manual = true;
					return new Promise<string>((resolve, reject) => {
						f.answer = resolve;
						stop.addEventListener(
							"abort",
							() => {
								f.answer = undefined;
								delete f.view.manual;
								reject(new Error("Cancelled"));
							},
							{ once: true },
						);
					});
				},
			},
			{ agentName: "Neko", getDeviceId: () => record.deviceId },
		);
		signal.throwIfAborted();
		if (credential.type !== "oauth") throw new Error("Unexpected login credential");
		await this.#auth.records.updateLogin(
			id,
			async (current) => {
				signal.throwIfAborted();
				if (current.revision !== record.revision) throw new Error("Login superseded");
				return { ...current, revision: current.revision + 1, mode: "oauth", credential };
			},
			signal,
		);
		this.#committed?.(id, true);
	}
}
