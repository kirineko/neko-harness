import { createRootRoute, createRoute, createRouter, Outlet, RouterProvider } from "@tanstack/react-router";
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { seedComposerDraft } from "./components/composer";
import { UpdateProgressOverlay } from "./components/update-progress-overlay";
import { appearanceStore } from "./lib/appearance";
import { startNekoApp } from "./lib/bootstrap";
import { startDesktopChrome } from "./lib/desktop-chrome.ts";
import { languageStore } from "./lib/language.ts";
import { AboutPage } from "./pages/about-page";
import { ChatPage } from "./pages/chat-page";
import { SettingsAppearancePage } from "./pages/settings-appearance-page";
import { SettingsCodemodePage } from "./pages/settings-codemode-page";
import { SettingsComputerUsePage } from "./pages/settings-computer-use-page";
import { SettingsContextPage } from "./pages/settings-context-page";
import { SettingsLanguagePage } from "./pages/settings-language-page";
import { SettingsMcpPage } from "./pages/settings-mcp-page";
import { SettingsMobilePage } from "./pages/settings-mobile-page";
import { SettingsNetworkPage } from "./pages/settings-network-page";
import { SettingsPage } from "./pages/settings-page";
import { SettingsPermissionsPage } from "./pages/settings-permissions-page";
import { SettingsRolesPage } from "./pages/settings-roles-page";
import { SettingsSearchPage } from "./pages/settings-search-page";
import { SettingsStoragePage } from "./pages/settings-storage-page";
import { SkillsPage } from "./pages/skills-page";
import "./styles.css";

const rootRoute = createRootRoute({
	component: () => (
		<>
			<Outlet />
			<UpdateProgressOverlay />
		</>
	),
});

const chatRoute = createRoute({ getParentRoute: () => rootRoute, path: "/", component: ChatPage });
const settingsRoute = createRoute({ getParentRoute: () => rootRoute, path: "/settings", component: SettingsPage });

const settingsSearchRoute = createRoute({
	getParentRoute: () => rootRoute,
	path: "/settings/search",
	component: SettingsSearchPage,
});

const settingsRolesRoute = createRoute({
	getParentRoute: () => rootRoute,
	path: "/settings/subagents",
	component: SettingsRolesPage,
});

const settingsCodemodeRoute = createRoute({
	getParentRoute: () => rootRoute,
	path: "/settings/codemode",
	component: SettingsCodemodePage,
});

const settingsMcpRoute = createRoute({
	getParentRoute: () => rootRoute,
	path: "/settings/mcp",
	component: SettingsMcpPage,
});

const settingsPermissionsRoute = createRoute({
	getParentRoute: () => rootRoute,
	path: "/settings/permissions",
	component: SettingsPermissionsPage,
});

const settingsComputerUseRoute = createRoute({
	getParentRoute: () => rootRoute,
	path: "/settings/computer-use",
	component: SettingsComputerUsePage,
});

const settingsNetworkRoute = createRoute({
	getParentRoute: () => rootRoute,
	path: "/settings/network",
	component: SettingsNetworkPage,
});

const settingsContextRoute = createRoute({
	getParentRoute: () => rootRoute,
	path: "/settings/context",
	component: SettingsContextPage,
});

const settingsAppearanceRoute = createRoute({
	getParentRoute: () => rootRoute,
	path: "/settings/appearance",
	component: SettingsAppearancePage,
});

const settingsLanguageRoute = createRoute({
	getParentRoute: () => rootRoute,
	path: "/settings/language",
	component: SettingsLanguagePage,
});

const settingsMobileRoute = createRoute({
	getParentRoute: () => rootRoute,
	path: "/settings/mobile",
	component: SettingsMobilePage,
});

const skillsRoute = createRoute({ getParentRoute: () => rootRoute, path: "/skills", component: SkillsPage });
const aboutRoute = createRoute({ getParentRoute: () => rootRoute, path: "/about", component: AboutPage });

const routeTree = rootRoute.addChildren([
	chatRoute,
	settingsRoute,
	settingsSearchRoute,
	settingsContextRoute,
	settingsRolesRoute,
	settingsCodemodeRoute,
	settingsMcpRoute,
	settingsPermissionsRoute,
	settingsComputerUseRoute,
	settingsNetworkRoute,
	settingsAppearanceRoute,
	createRoute({ getParentRoute: () => rootRoute, path: "/settings/storage", component: SettingsStoragePage }),
	settingsLanguageRoute,
	settingsMobileRoute,
	skillsRoute,
	aboutRoute,
]);

const router = createRouter({ routeTree });

declare module "@tanstack/react-router" {
	interface Register {
		router: typeof router;
	}
}

appearanceStore().start();

startDesktopChrome();

languageStore().start();

startNekoApp({ seedDraft: seedComposerDraft });

const container = document.getElementById("root");

if (container !== null) {
	createRoot(container).render(
		<StrictMode>
			<RouterProvider router={router} />
		</StrictMode>,
	);
}
