import { JSDOM } from "jsdom";
import * as React from "react";
import { expect, it, vi } from "vitest";
import type { NekoRoles } from "../src/client/lib/contract.ts";

const dom = new JSDOM("<!doctype html><html><body></body></html>", { url: "http://localhost" });

Object.assign(globalThis, {
	window: dom.window,
	document: dom.window.document,
	navigator: dom.window.navigator,
	localStorage: dom.window.localStorage,
	FormData: dom.window.FormData,
	IS_REACT_ACT_ENVIRONMENT: true,
});

const { createRoot } = await import("react-dom/client");
const { act } = React;
const { storeActions } = await import("../src/client/lib/store.ts");
const { appActions } = await import("../src/client/lib/bootstrap.ts");
const { RoleSettings } = await import("../src/client/pages/settings-roles-page.tsx");

async function chooseProject(host: HTMLElement) {
	await act(async () => {
		host.querySelector<HTMLInputElement>("input[name=roles-scope][value=project]")!.click();
	});
}

it("switches scope, saves copies to the selected project and retains a conflicting draft", async () => {
	const change = vi.fn().mockRejectedValueOnce(Error("conflict")).mockResolvedValue(null);
	const policy = vi.fn();
	const read = vi.fn(async () => ({
		policy: { limit: 4, mode: "background", revision: 1, enabled: true },
		entries: [
			{
				id: "coder",
				trusted: true,
				version: "v",
				profile: {
					base: "coder",
					enabled: true,
					description: "Code",
					prompt: "Verify",
					model: { provider: "offline", modelId: "custom" },
				},
			},
		],
	}));
	const api = {
		change,
		policy,
		read,
		snapshot: { value: { revision: 1 }, watch: () => Promise.reject(new Error("offline")) },
	};
	const roles = vi.spyOn(appActions, "roles").mockReturnValue(api as unknown as NekoRoles);
	storeActions.setPhase("ready");
	storeActions.setWorkspaces([
		{ path: "/test", createdAt: 1 } as Parameters<typeof storeActions.setWorkspaces>[0][number],
	]);
	const host = document.createElement("div");
	document.body.append(host);
	const root = createRoot(host);
	const click = async (text: string) =>
		act(async () => {
			[...host.querySelectorAll("button")].find((b) => b.textContent === text)!.click();
		});
	try {
		await act(async () => root.render(React.createElement(RoleSettings)));
		expect(host.textContent).toContain("内置角色");
		expect(host.querySelector<HTMLInputElement>("[name=limit]")?.value).toBe("4");
		await click("保存");
		expect(policy).toHaveBeenCalledWith({ enabled: true, limit: 4, mode: "background", revision: 1 });
		expect(host.querySelector("select:not([name])")).toBeNull();
		await chooseProject(host);
		expect(read).toHaveBeenCalledWith({ workspace: "/test" });
		expect(host.querySelector<HTMLSelectElement>("select:not([name])")!.value).toBe("/test");
		await click("复制");
		const input = host.querySelector<HTMLInputElement>("[name=name]")!;
		input.value = "tester";
		await act(async () => {
			input.form!.requestSubmit();
		});
		expect(change).toHaveBeenCalledWith(
			expect.objectContaining({
				id: "project:tester",
				workspace: "/test",
				version: "",
				profile: expect.objectContaining({ model: { provider: "offline", modelId: "custom" } }),
			}),
		);
		expect(host.querySelector("[role=alert]")).toBeTruthy();
		expect(input.value).toBe("tester");
		expect(host.querySelector<HTMLTextAreaElement>("textarea")!.value).toBe("Verify");
		await act(async () => {
			input.form!.requestSubmit();
		});
		expect(host.querySelector("textarea")).toBeNull();
	} finally {
		await act(async () => root.unmount());
		roles.mockRestore();
	}
});

function projectRole(version: string, trusted: boolean) {
	return {
		id: "project:audit",
		trusted,
		version,
		profile: { base: "coder", enabled: true, description: "Audit", prompt: "Review" },
	};
}

async function openProjectRole(read: ReturnType<typeof vi.fn>, change: ReturnType<typeof vi.fn>) {
	const api = {
		change,
		policy: vi.fn(),
		read,
		snapshot: { value: { revision: 1 }, watch: () => Promise.reject(new Error("offline")) },
	};
	const roles = vi.spyOn(appActions, "roles").mockReturnValue(api as unknown as NekoRoles);
	storeActions.setPhase("ready");
	storeActions.setWorkspaces([
		{ path: "/test", createdAt: 1 } as Parameters<typeof storeActions.setWorkspaces>[0][number],
	]);
	const host = document.createElement("div");
	document.body.append(host);
	const root = createRoot(host);
	await act(async () => root.render(React.createElement(RoleSettings)));
	await chooseProject(host);
	await act(async () => {
		host.querySelector<HTMLElement>("[data-role='project:audit'] button")!.click();
	});
	return {
		host,
		close: async () => {
			await act(async () => root.unmount());
			roles.mockRestore();
			host.remove();
		},
	};
}

const policy = { limit: 4, mode: "background", revision: 1, enabled: true };

it("reads the roles once on mount and keeps the draft while trust changes", async () => {
	let current = projectRole("v1", false);
	const read = vi.fn(async () => ({ policy, entries: [current] }));
	const change = vi.fn(async () => {
		current = { ...current, trusted: true };
		return null;
	});
	const { host, close } = await openProjectRole(read, change);
	try {
		// One read for the user scope on mount and one after switching to the project scope.
		expect(read.mock.calls).toEqual([[{}], [{ workspace: "/test" }]]);
		const description = host.querySelector<HTMLInputElement>("[name=description]")!;
		description.value = "draft text";
		await act(async () => {
			[...host.querySelectorAll("button")].find((b) => b.textContent === "信任此版本")!.click();
		});
		expect(change).toHaveBeenCalledWith(
			expect.objectContaining({ id: "project:audit", version: "v1", workspace: "/test", action: "trust" }),
		);
		expect(host.querySelector("[name=description]")).toBe(description);
		expect(description.value).toBe("draft text");
		expect(host.textContent).toContain("撤销信任");
		expect(host.querySelector("[role=alert]")).toBeNull();
	} finally {
		await close();
	}
});

it("retries a conflicting save against the version the file has now", async () => {
	let current = projectRole("v1", true);
	const read = vi.fn(async () => ({ policy, entries: [current] }));
	const change = vi.fn().mockImplementationOnce(async () => {
		current = { ...current, version: "v2" };
		throw new Error("conflict");
	});
	change.mockResolvedValue(null);
	const { host, close } = await openProjectRole(read, change);
	try {
		const description = host.querySelector<HTMLInputElement>("[name=description]")!;
		description.value = "my edit";
		await act(async () => {
			description.form!.requestSubmit();
		});
		expect(change).toHaveBeenLastCalledWith(expect.objectContaining({ version: "v1", action: "save" }));
		expect(host.querySelectorAll("[role=alert]")).toHaveLength(1);
		expect(description.value).toBe("my edit");
		await act(async () => {
			description.form!.requestSubmit();
		});
		expect(change).toHaveBeenLastCalledWith(
			expect.objectContaining({
				version: "v2",
				action: "save",
				profile: expect.objectContaining({ description: "my edit" }),
			}),
		);
		expect(host.querySelector("[name=description]")).toBeNull();
		expect(host.querySelector("[role=alert]")).toBeNull();
	} finally {
		await close();
	}
});

it("does not let trust follow a file that changed after the form was opened", async () => {
	let current = projectRole("v1", false);
	const read = vi.fn(async () => ({ policy, entries: [current] }));
	const change = vi.fn().mockImplementationOnce(async () => {
		current = { ...current, version: "v2", profile: { ...current.profile, prompt: "changed elsewhere" } };
		throw new Error("conflict");
	});
	change.mockResolvedValue(null);
	const { host, close } = await openProjectRole(read, change);
	try {
		const description = host.querySelector<HTMLInputElement>("[name=description]")!;
		description.value = "my edit";
		await act(async () => {
			description.form!.requestSubmit();
		});
		expect(change).toHaveBeenCalledTimes(1);
		const trust = [...host.querySelectorAll("button")].find((b) => b.textContent === "信任此版本")!;
		expect(trust.disabled).toBe(true);
		expect(host.textContent).toContain("重新打开");
		// The draft still shows what the user reviewed, not the new file.
		expect(host.querySelector<HTMLTextAreaElement>("textarea")!.value).toBe("Review");
		await act(async () => trust.click());
		expect(change).toHaveBeenCalledTimes(1);
		// A save still retries against the version the file has now.
		await act(async () => {
			description.form!.requestSubmit();
		});
		expect(change).toHaveBeenLastCalledWith(expect.objectContaining({ version: "v2", action: "save" }));
	} finally {
		await close();
	}
});

it("saves a draft to the project it was opened in when the project list changes", async () => {
	const current = projectRole("v1", true);
	const read = vi.fn(async () => ({ policy, entries: [current] }));
	const change = vi.fn(async () => null);
	const { host, close } = await openProjectRole(read, change);
	try {
		const project = (path: string) =>
			({ path, createdAt: 1 }) as Parameters<typeof storeActions.setWorkspaces>[0][number];
		await act(async () => storeActions.setWorkspaces([project("/other"), project("/test")]));
		const description = host.querySelector<HTMLInputElement>("[name=description]")!;
		description.value = "my edit";
		await act(async () => {
			description.form!.requestSubmit();
		});
		expect(change).toHaveBeenCalledWith(expect.objectContaining({ workspace: "/test", action: "save" }));
	} finally {
		await close();
	}
});

it("asks for a project before listing project roles when none is available", async () => {
	const read = vi.fn(async () => ({ policy, entries: [] }));
	const roles = vi.spyOn(appActions, "roles").mockReturnValue({
		read,
		change: vi.fn(),
		policy: vi.fn(),
		snapshot: { value: { revision: 1 }, watch: () => Promise.reject(new Error("offline")) },
	} as unknown as NekoRoles);
	storeActions.setPhase("ready");
	storeActions.setWorkspaces([]);
	const host = document.createElement("div");
	document.body.append(host);
	const root = createRoot(host);
	try {
		await act(async () => root.render(React.createElement(RoleSettings)));
		await chooseProject(host);
		expect(host.querySelector("select:not([name])")).toBeNull();
		expect(host.textContent).toContain("还没有可用的项目");
		expect(host.textContent).not.toContain("内置角色");
		expect([...host.querySelectorAll("button")].find((b) => b.textContent === "新建角色")!.disabled).toBe(true);
		expect(read).not.toHaveBeenCalledWith({ workspace: expect.anything() });
	} finally {
		await act(async () => root.unmount());
		roles.mockRestore();
		host.remove();
	}
});

it("preselects the base role's tools and saves only a narrowed selection", async () => {
	const change = vi.fn().mockResolvedValue(null);
	const read = vi.fn(async () => ({ policy, entries: [] }));
	const roles = vi.spyOn(appActions, "roles").mockReturnValue({
		read,
		change,
		policy: vi.fn(),
		snapshot: { value: { revision: 1 }, watch: () => Promise.reject(new Error("offline")) },
	} as unknown as NekoRoles);
	storeActions.setPhase("ready");
	const host = document.createElement("div");
	document.body.append(host);
	const root = createRoot(host);
	const boxes = () => [...host.querySelectorAll<HTMLInputElement>("input[type=checkbox]:not([name])")];
	const checked = () =>
		boxes()
			.filter((b) => b.checked)
			.map((b) => b.parentElement!.textContent);
	const submit = async (name: string) => {
		const input = host.querySelector<HTMLInputElement>("[name=name]")!;
		input.value = name;
		await act(async () => {
			input.form!.requestSubmit();
		});
		return change.mock.lastCall![0].profile;
	};
	const open = async () => {
		await act(async () => {
			[...host.querySelectorAll("button")].find((b) => b.textContent === "新建角色")!.click();
		});
	};
	try {
		await act(async () => root.render(React.createElement(RoleSettings)));
		await open();
		expect(checked()).toEqual([
			"read",
			"find_files",
			"search_text",
			"search_history",
			"read_history",
			"web_search",
			"web_extract",
			"codemode",
			"bash",
			"edit",
			"write",
			"job",
		]);
		expect(await submit("everything")).not.toHaveProperty("tools");

		await open();
		const base = host.querySelector<HTMLSelectElement>("select:not([name])")!;
		await act(async () => {
			base.value = "plan";
			base.dispatchEvent(new dom.window.Event("change", { bubbles: true }));
		});
		expect(checked()).toEqual([
			"read",
			"find_files",
			"search_text",
			"search_history",
			"read_history",
			"web_search",
			"web_extract",
			"codemode",
		]);
		expect(boxes().map((b) => b.parentElement!.textContent)).not.toContain("edit");
		await act(async () => {
			boxes()
				.find((b) => b.parentElement!.textContent === "codemode")!
				.click();
		});
		expect(await submit("reader")).toMatchObject({
			base: "plan",
			tools: ["read", "find_files", "search_text", "search_history", "read_history", "web_search", "web_extract"],
		});

		await open();
		for (const box of boxes().filter((b) => b.checked))
			await act(async () => {
				box.click();
			});
		expect(host.textContent).toContain("未选择任何工具");
		expect(await submit("silent")).toMatchObject({ tools: [] });
	} finally {
		await act(async () => root.unmount());
		roles.mockRestore();
		host.remove();
	}
});

it("configures worktree isolation for coder roles, badges them, and disables/resets on non-coder bases", async () => {
	const change = vi.fn().mockResolvedValue(null);
	const read = vi.fn(async () => ({
		policy,
		entries: [
			{
				id: "coder",
				trusted: true,
				version: "v1",
				profile: {
					base: "coder",
					enabled: true,
					description: "Code",
					prompt: "Edit",
					isolation: "worktree",
				},
			},
		],
	}));
	const roles = vi.spyOn(appActions, "roles").mockReturnValue({
		read,
		change,
		policy: vi.fn(),
		snapshot: { value: { revision: 1 }, watch: () => Promise.reject(new Error("offline")) },
	} as unknown as NekoRoles);
	storeActions.setPhase("ready");
	const host = document.createElement("div");
	document.body.append(host);
	const root = createRoot(host);
	try {
		await act(async () => root.render(React.createElement(RoleSettings)));
		expect(host.querySelector("[data-role='coder']")?.textContent).toContain("独立副本");

		// Open new role form (defaults to base: coder, isolation: shared)
		await act(async () => {
			[...host.querySelectorAll("button")].find((b) => b.textContent === "新建角色")!.click();
		});
		const isolationSelect = host.querySelector<HTMLSelectElement>("select[name=isolation]")!;
		expect(isolationSelect.disabled).toBe(false);
		expect(isolationSelect.value).toBe("shared");

		// Select worktree and submit
		await act(async () => {
			isolationSelect.value = "worktree";
			isolationSelect.dispatchEvent(new dom.window.Event("change", { bubbles: true }));
		});
		const nameInput = host.querySelector<HTMLInputElement>("[name=name]")!;
		nameInput.value = "isolated-coder";
		await act(async () => {
			nameInput.form!.requestSubmit();
		});
		expect(change).toHaveBeenLastCalledWith(
			expect.objectContaining({
				id: "user:isolated-coder",
				action: "save",
				profile: expect.objectContaining({ base: "coder", isolation: "worktree" }),
			}),
		);

		// Open new role again, choose worktree, then switch base to explore -> disabled & reset to shared
		await act(async () => {
			[...host.querySelectorAll("button")].find((b) => b.textContent === "新建角色")!.click();
		});
		const iso2 = host.querySelector<HTMLSelectElement>("select[name=isolation]")!;
		await act(async () => {
			iso2.value = "worktree";
			iso2.dispatchEvent(new dom.window.Event("change", { bubbles: true }));
		});
		expect(iso2.value).toBe("worktree");
		const baseSelect = host.querySelector<HTMLSelectElement>("select:not([name])")!;
		await act(async () => {
			baseSelect.value = "explore";
			baseSelect.dispatchEvent(new dom.window.Event("change", { bubbles: true }));
		});
		expect(iso2.disabled).toBe(true);
		expect(iso2.value).toBe("shared");
		const name2 = host.querySelector<HTMLInputElement>("[name=name]")!;
		name2.value = "scout";
		await act(async () => {
			name2.form!.requestSubmit();
		});
		const savedProfile = change.mock.lastCall![0].profile;
		expect(savedProfile.base).toBe("explore");
		expect(savedProfile).not.toHaveProperty("isolation");
	} finally {
		await act(async () => root.unmount());
		roles.mockRestore();
		host.remove();
	}
});
