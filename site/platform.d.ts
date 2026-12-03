import type { SiteI18nDocument } from "./i18n.js";

export type SitePlatform = "win" | "mac" | null;
export type SiteWindowsArch = "x64" | "arm64";

export interface SiteNavigatorLike {
	readonly userAgent?: string;
	readonly platform?: string;
	readonly userAgentData?: {
		readonly platform?: string;
		getHighEntropyValues?(hints: readonly string[]): Promise<{
			readonly architecture?: string;
			readonly bitness?: string;
		}>;
	};
}

export declare function detectPlatform(nav: SiteNavigatorLike | null | undefined): SitePlatform;
export declare function detectWindowsArch(nav: SiteNavigatorLike | null | undefined): Promise<SiteWindowsArch>;
export declare function applyWindowsArch(doc: Pick<SiteI18nDocument, "getElementById">, arch: SiteWindowsArch): SiteWindowsArch;
