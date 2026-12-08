import { isModelProvider } from "@neko-harness/core";

/** 1234 -> "1.2k", 3456000 -> "3.5M"。 */
export function formatTokens(tokens: number): string {
	if (tokens >= 1_000_000) return `${(tokens / 1_000_000).toFixed(1)}M`;
	if (tokens >= 1_000) return `${(tokens / 1_000).toFixed(1)}k`;
	return String(tokens);
}

/** Drops built-in provider prefixes while keeping vendor or custom provider prefixes. */
export function modelDisplayName(model: string): string {
	const slash = model.indexOf("/");
	if (slash < 0 || slash === model.length - 1) return model;
	const provider = model.slice(0, slash);
	return isModelProvider(provider) ? model.slice(slash + 1) : model;
}
