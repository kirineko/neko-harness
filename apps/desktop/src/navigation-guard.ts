import { DESKTOP_APP_ORIGIN } from "@neko-harness/web";

/**
 * 窗口导航与外链安全边界：阻止一切非 neko-app://app 导航，仅将合法 http:/https: 外链交由系统浏览器打开。
 */

export type NavigationDecision =
	| { readonly action: "allow" }
	| { readonly action: "open-external"; readonly url: string }
	| { readonly action: "deny" };

export function urlOriginKey(parsed: URL): string {
	// Node WHATWG URL 对非特殊协议（如 neko-app:）返回 origin === "null"，需用 protocol + host 比较。
	return parsed.host !== "" ? `${parsed.protocol}//${parsed.host}` : parsed.origin;
}

export function classifyNavigation(rawUrl: string, appOrigin: string = DESKTOP_APP_ORIGIN): NavigationDecision {
	let parsed: URL;
	try {
		parsed = new URL(rawUrl);
	} catch {
		return { action: "deny" };
	}
	if (urlOriginKey(parsed) === appOrigin) {
		return { action: "allow" };
	}
	if (parsed.protocol === "http:" || parsed.protocol === "https:") {
		return { action: "open-external", url: parsed.href };
	}
	return { action: "deny" };
}

export type GuardableWebContents = {
	on(event: "will-navigate", listener: (event: { preventDefault(): void }, url: string) => void): void;
	setWindowOpenHandler(handler: (details: { url: string }) => { action: "deny" | "allow" }): void;
};

export function installNavigationGuard(
	webContents: GuardableWebContents,
	openExternal: (url: string) => void | Promise<void>,
	appOrigin: string = DESKTOP_APP_ORIGIN,
): void {
	webContents.on("will-navigate", (event, url) => {
		const decision = classifyNavigation(url, appOrigin);
		if (decision.action === "allow") return;
		event.preventDefault();
		if (decision.action === "open-external") {
			void Promise.resolve(openExternal(decision.url)).catch(() => {});
		}
	});
	webContents.setWindowOpenHandler(({ url }) => {
		const decision = classifyNavigation(url, appOrigin);
		if (decision.action === "open-external") {
			void Promise.resolve(openExternal(decision.url)).catch(() => {});
		}
		return { action: "deny" };
	});
}
