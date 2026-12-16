import { Link } from "@tanstack/react-router";
import type { ReactNode } from "react";
import { type PlainKey, useT } from "../lib/i18n/index.ts";
import { Icon } from "./primitives";

export type SettingsSection =
	| "credentials"
	| "search"
	| "context"
	| "roles"
	| "codemode"
	| "mcp"
	| "permissions"
	| "computer-use"
	| "network"
	| "storage"
	| "appearance"
	| "language"
	| "mobile"
	| "about";

const MENU: readonly {
	key: SettingsSection;
	label: PlainKey;
	badge?: PlainKey;
	icon:
		| "key"
		| "layers"
		| "code"
		| "plug"
		| "shield"
		| "monitor"
		| "network"
		| "phone"
		| "info"
		| "search"
		| "palette"
		| "globe";
	to: string;
}[] = [
	{ key: "credentials", label: "settings.menu.credentials", icon: "key", to: "/settings" },
	{ key: "search", label: "settings.menu.search", icon: "search", to: "/settings/search" },
	{ key: "context", label: "settings.menu.context", icon: "layers", to: "/settings/context" },
	{ key: "roles", label: "settings.menu.roles", icon: "layers", to: "/settings/subagents" },
	{ key: "codemode", label: "settings.menu.codemode", icon: "code", to: "/settings/codemode" },
	{ key: "mcp", label: "settings.menu.mcp", icon: "plug", to: "/settings/mcp" },
	{ key: "permissions", label: "settings.menu.permissions", icon: "shield", to: "/settings/permissions" },
	{
		key: "computer-use",
		label: "settings.menu.computerUse",
		badge: "settings.menu.experimental",
		icon: "monitor",
		to: "/settings/computer-use",
	},
	{ key: "network", label: "settings.menu.network", icon: "network", to: "/settings/network" },
	{ key: "appearance", label: "settings.menu.appearance", icon: "palette", to: "/settings/appearance" },
	{ key: "language", label: "settings.menu.language", icon: "globe", to: "/settings/language" },
	{ key: "mobile", label: "settings.menu.mobile", icon: "phone", to: "/settings/mobile" },
	{ key: "storage", label: "settings.menu.storage", icon: "layers", to: "/settings/storage" },
	{ key: "about", label: "settings.menu.about", icon: "info", to: "/about" },
];

/**
 * 设置区统一外壳：与技能市场共用的顶部导航栏（返回聊天 / 设置）+ 左侧栏菜单 + 右侧内容。
 * 移动端侧栏转为顶部横排，菜单项保持可点。
 */
export function SettingsShell({ active, children }: { active: SettingsSection; children: ReactNode }) {
	const t = useT();
	return (
		<div className="flex min-h-dvh flex-col bg-base">
			<header
				className="subpage-header settings-header sticky top-0 z-10 flex min-h-13 items-center border-b border-sakura-100 bg-surface/90 px-4 py-2 backdrop-blur-md"
				data-settings-drag-bar
			>
				<div className="flex w-full flex-wrap items-center gap-3">
					<Link
						to="/"
						data-back-to-chat
						className="focus-neko inline-flex shrink-0 items-center gap-1 rounded-lg px-2 py-1 text-sm font-medium text-sakura-700 hover:bg-sakura-50"
					>
						{t("settings.backToChat")}
					</Link>
					<span className="text-ink-300">/</span>
					<span className="text-base font-bold text-ink-900 sm:text-lg">{t("settings.title")}</span>
				</div>
			</header>
			<div className="flex min-h-0 flex-1 flex-col sm:flex-row">
				<nav
					aria-label={t("settings.menuLabel")}
					className="settings-nav flex shrink-0 items-center gap-1 overflow-x-auto border-b border-sakura-100 px-4 py-2.5 sm:w-48 sm:flex-col sm:items-stretch sm:gap-1 sm:border-r sm:border-b-0 sm:px-3 sm:py-4"
				>
					{MENU.map((item) => (
						<Link
							key={item.key}
							to={item.to}
							activeOptions={{ exact: true }}
							aria-current={active === item.key ? "page" : undefined}
							className={`focus-neko inline-flex shrink-0 items-center gap-2 rounded-xl px-3 py-2 text-sm ${
								active === item.key ? "bg-sakura-100 font-semibold text-sakura-800" : "text-ink-600 hover:bg-ink-100"
							}`}
						>
							<Icon name={item.icon} size={15} />
							<span className="truncate">{t(item.label)}</span>
							{item.badge && (
								<span className="ml-auto shrink-0 rounded-full border border-sakura-200 bg-sakura-50 px-1.5 py-0.5 text-[10px] font-semibold text-sakura-800">
									{t(item.badge)}
								</span>
							)}
						</Link>
					))}
				</nav>
				<div className="min-w-0 flex-1">{children}</div>
			</div>
		</div>
	);
}
