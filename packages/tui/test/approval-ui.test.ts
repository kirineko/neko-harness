import "./support/lang-en.ts";
import { expect, it } from "vitest";
import { approvalText } from "../src/approval-ui.ts";

it("escapes terminal control and bidirectional characters but keeps tabs and newlines", () => {
	expect(approvalText("echo\x1b[31m\rnext")).toBe("echo\\u001b[31m\\u000dnext");
	expect(approvalText("a\tb\nc")).toBe("a\tb\nc");
	expect(approvalText("x\u202ey\u2066z")).toBe("x\\u202ey\\u2066z");
});
