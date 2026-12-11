import "./support/lang-en.ts";
import { type FauxResponseFactory, fauxAssistantMessage, fauxText } from "@earendil-works/pi-ai";
import { expect, it } from "vitest";
import { cleanup, connectTestClient, makeGateway, waitFor } from "../../gateway/test/helpers.ts";
import { fileCompletion } from "../src/file-completion.ts";
import { commands } from "../src/labels.ts";
import { renameSession } from "../src/rename-ui.ts";
import { sessionPickerItems } from "../src/workspace.ts";

it("lists /rewind and /rename next to /fork, with a description each", () => {
	const names = commands().map((command) => command.name);
	expect(names.indexOf("rewind")).toBe(names.indexOf("fork") + 1);
	expect(names.indexOf("rename")).toBe(names.indexOf("rewind") + 1);
	for (const name of ["rewind", "rename"])
		expect(commands().find((command) => command.name === name)?.description).toBeTruthy();
});

it("offers /rewind and /rename when completing `/re` and `/ren`", async () => {
	const provider = fileCompletion(
		commands(),
		process.cwd(),
		() => {},
		async () => ({ entries: [], incomplete: false, limited: false }),
	);
	const options = { signal: new AbortController().signal };
	const values = async (query: string) =>
		((await provider.getSuggestions([query], 0, query.length, options))?.items ?? []).map((item) => item.value);
	expect(await values("/re")).toEqual(expect.arrayContaining(["rewind", "rename"]));
	// Completion is fuzzy, so "/ren" may also reach "rewind"; the exact name ranks first.
	expect((await values("/ren"))[0]).toBe("rename");
});

it("renames through the real gateway: usage first, then the title, the refusals and a running session", async () => {
	const target = await makeGateway();
	let release: () => void = () => {};
	const held = new Promise<void>((resolve) => {
		release = resolve;
	});
	let slow = false;
	const respond: FauxResponseFactory = async () => {
		if (slow) await held;
		return fauxAssistantMessage([fauxText("pong")]);
	};
	target.faux.setResponses(Array.from({ length: 10 }, () => respond));
	const client = await connectTestClient(target);
	try {
		const id = String(target.gateway.runtime.root.id);
		const chat = await client.attach(id);
		await chat.submit({ content: "first question" });
		await waitFor(() => chat.view.value.busy === false && chat.view.value.items.length >= 2, "the first answer");
		const forked = await client.management.fork(id);
		await waitFor(
			() => client.directory.snapshot.value.sessions.some((s) => s.id === forked.id),
			"the fork in the directory",
		);
		const sessions = () => client.directory.snapshot.value.sessions;
		const root = () => sessions().find((s) => s.id === id)!;
		const order = () => sessionPickerItems(sessions(), root().workspaceRoot, id).map((item) => item.value);
		const itemsBefore = chat.view.value.items.length;
		const orderBefore = order();
		const messageTime = root().lastMessageAt;

		// No title: the usage and the name the session has now.
		const usage = await renameSession(client, id, "");
		expect(usage.level).toBe("info");
		expect(usage.text).toContain("/rename <title>");
		expect(usage.text).toContain("first question");

		const done = await renameSession(client, id, "Login rework");
		expect(done).toMatchObject({ level: "info" });
		expect(done.text).toContain("Login rework");
		await waitFor(() => root().title === "Login rework", "the new title in the directory");
		expect((await renameSession(client, id, "")).text).toContain("Login rework");
		// Only the title moved: no transcript entry, same message time and list order.
		expect(chat.view.value.items).toHaveLength(itemsBefore);
		expect(root().lastMessageAt).toBe(messageTime);
		expect(order()).toEqual(orderBefore);

		// Too long, or only blanks: refused in the interface language and the title stays.
		const tooLong = await renameSession(client, id, "x".repeat(81));
		expect(tooLong.level).toBe("warning");
		expect(tooLong.wrap).toBe(true);
		expect(tooLong.text).toContain("1 to 80 characters");
		expect(root().title).toBe("Login rework");

		// A running session can be renamed; the run neither stops nor loses its answer.
		slow = true;
		await chat.submit({ content: "second question" });
		await waitFor(() => chat.view.value.busy === true, "the session to be running");
		const running = await renameSession(client, id, "Renamed while running");
		expect(running.level).toBe("info");
		await waitFor(() => root().title === "Renamed while running", "the title while running");
		expect(chat.view.value.busy).toBe(true);
		release();
		await waitFor(
			() => chat.view.value.busy === false && chat.view.value.items.filter((i) => i.type === "assistant").length === 2,
			"the second answer",
		);
		expect(root().title).toBe("Renamed while running");

		// An unknown session surfaces as a warning, not an exception.
		const missing = await renameSession(client, "999", "Anything");
		expect(missing.level).toBe("warning");
	} finally {
		release();
		await client.close();
		await cleanup(target);
	}
}, 60_000);
