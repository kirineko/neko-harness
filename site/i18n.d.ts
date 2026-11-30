export type SiteLang = "zh" | "en";

export declare const SITE_I18N: Readonly<Record<SiteLang, Readonly<Record<string, string>>>>;

export declare function normalizeSiteLang(lang: string | null | undefined): SiteLang;

export interface SiteI18nElement {
	textContent: string | null;
	getAttribute(name: string): string | null;
	setAttribute(name: string, value: string): void;
}

export interface SiteI18nDocument {
	documentElement: {
		dataset: { lang?: string; channel?: string };
		lang: string;
	};
	title: string;
	querySelectorAll(selector: string): Iterable<SiteI18nElement>;
	getElementById(id: string): SiteI18nElement | null;
}

export declare function applySiteLanguage(doc: SiteI18nDocument, lang: string | null | undefined): SiteLang;
