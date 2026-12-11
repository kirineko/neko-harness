import { expect, it } from "vitest";
import { DEFAULT_IMAGE_PROMPT } from "../src/image-prompt.ts";
import type { InputData } from "../src/input.ts";
import { userInputDraft } from "../src/queued.ts";

const image = { type: "image", data: "AAAA", mimeType: "image/png" } as const;
const info = { name: "a.png", mimeType: "image/png", width: 1, height: 1, bytes: 4, contentIndex: 0 };
const data = (extra: Partial<InputData> = {}): InputData => ({ at: 1, prompt: "", images: [], ...extra });

it("returns plain text from string or block content", () => {
	expect(userInputDraft("hello", data())).toEqual({ text: "hello", images: 0 });
	expect(
		userInputDraft(
			[
				{ type: "text", text: "a" },
				{ type: "text", text: "b" },
			],
			data(),
		),
	).toEqual({
		text: "ab",
		images: 0,
	});
});

it("restores a skill call as /skill:<name> <args> instead of the expanded body", () => {
	const skill = { name: "pdf", location: "/x/SKILL.md", body: "PDF body", args: "report.pdf" };
	expect(userInputDraft([{ type: "text", text: "<skill>PDF body</skill>" }], data({ skill }))).toEqual({
		text: "/skill:pdf report.pdf",
		images: 0,
		skill: { name: "pdf", args: "report.pdf" },
	});
	expect(userInputDraft("x", data({ skill: { ...skill, args: "" } })).text).toBe("/skill:pdf");
});

it("drops the saved default image prompt and only counts images", () => {
	const content = [{ type: "text", text: DEFAULT_IMAGE_PROMPT.text }, image] as never;
	expect(userInputDraft(content, data({ images: [info], defaultImagePrompt: { ...DEFAULT_IMAGE_PROMPT } }))).toEqual({
		text: "",
		images: 1,
	});
	// Text the user typed next to an image is kept.
	expect(userInputDraft([{ type: "text", text: "look" }, image] as never, data({ images: [info] }))).toEqual({
		text: "look",
		images: 1,
	});
});

it("keeps the default prompt text when it was not saved as provenance", () => {
	const content = [{ type: "text", text: DEFAULT_IMAGE_PROMPT.text }, image] as never;
	expect(userInputDraft(content, data({ images: [info] })).text).toBe(DEFAULT_IMAGE_PROMPT.text);
});
