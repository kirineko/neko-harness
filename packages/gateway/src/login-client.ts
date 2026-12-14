import type { NekoCredentials } from "./contract.ts";

export type LoginClient = Pick<NekoCredentials, "login" | "selectAuth">;
export type LoginStep = Awaited<ReturnType<LoginClient["login"]>>;

/** One connection-scoped interactive flow. Late start replies must still be cancelled on unmount. */
export function startModelLogin(client: LoginClient, provider: string, notify: (step: LoginStep) => void) {
	let stopped = false;
	let flowId: string | undefined;
	let timer: ReturnType<typeof setTimeout> | undefined;
	let serial = 0;
	let answered = false;
	function cancel() {
		stopped = true;
		clearTimeout(timer);
		if (flowId) void client.login({ action: "cancel", provider, flowId }).catch(() => {});
	}
	async function request(action: "start" | "poll" | "answer", value?: string) {
		const ticket = ++serial;
		clearTimeout(timer);
		try {
			const step = await client.login({ action, provider, flowId, value });
			if (ticket !== serial) return;
			flowId = step.flowId;
			if (stopped) {
				if (action === "start") cancel();
				return;
			}
			if (step.phase === "waiting") timer = setTimeout(() => void request("poll"), 500);
			else stopped = true;
			notify(step);
		} catch {
			if (!stopped && ticket === serial) {
				cancel();
				notify({ flowId: "", phase: "failed" });
			}
		}
	}
	void request("start");
	return {
		cancel,
		answer: (value: string) => {
			if (!stopped && flowId && !answered) {
				answered = true;
				void request("answer", value);
			}
		},
	};
}
