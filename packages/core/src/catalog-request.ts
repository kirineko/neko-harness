import { PI_AI_VERSION } from "@earendil-works/pi-ai";
import { readBoundedText } from "./custom-provider-discovery.ts";

export const catalogLimit = 8 * 1024 * 1024;

export async function requestCatalog(id: string, signal: AbortSignal, etag?: string, transport = globalThis.fetch) {
	if (!PI_AI_VERSION || !/^[a-z0-9-]+$/.test(id)) throw new Error("catalog");
	const url = new URL(`https://pi.dev/api/models/providers/${id}`);
	url.searchParams.set("types", "chat");
	url.searchParams.set("pi-version", PI_AI_VERSION);
	// Global fetch follows the gateway's routing dispatcher, including proxy failures.
	const response = await transport(url, {
		method: "GET",
		redirect: "error",
		credentials: "omit",
		headers: { accept: "application/json", ...(etag ? { "if-none-match": etag } : {}) },
		signal: AbortSignal.any([signal, AbortSignal.timeout(4000)]),
	});
	if (response.status !== 200) {
		await response.body?.cancel();
		if (response.status === 304 && etag) return undefined;
		throw new Error("catalog");
	}
	return {
		models: JSON.parse(await readBoundedText(response, catalogLimit)) as unknown,
		etag: response.headers.get("etag") ?? undefined,
		lastModified: Date.parse(response.headers.get("last-modified") ?? ""),
	};
}
