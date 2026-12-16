import { resolve } from "node:path";
import { expect, it } from "vitest";
import {
	byteLength,
	compileJobPattern,
	filterJobLines,
	JOB_LIMITS,
	OutputBuffer,
	resolveJobCwd,
	tailOf,
	testJobPattern,
} from "../src/jobs.ts";

it("keeps appended output within the byte and line caps and reports truncation", () => {
	const buffer = new OutputBuffer();
	const line = `${"x".repeat(99)}\n`;
	for (let i = 0; i < 5000; i++) buffer.append(line);
	const tail = buffer.tail();
	expect(byteLength(tail)).toBeLessThanOrEqual(JOB_LIMITS.tailBytes);
	expect(tail.split("\n").length - 1).toBeLessThanOrEqual(JOB_LIMITS.tailLines);
	expect(buffer.totalBytes).toBe(5000 * 100);
	const read = buffer.read();
	expect(read.truncated).toBe(true);
	expect(read.dropped).toBe(buffer.totalBytes - byteLength(read.text));
	expect(read.offset).toBe(buffer.totalBytes);
});

it("resumes from an offset without gaps or repeats", () => {
	const buffer = new OutputBuffer();
	buffer.append("one\ntwo\n");
	const first = buffer.read();
	expect(first).toEqual({ text: "one\ntwo\n", offset: 8, truncated: false, dropped: 0 });
	expect(buffer.read(first.offset).text).toBe("");
	buffer.append("three\n");
	expect(buffer.read(first.offset)).toEqual({ text: "three\n", offset: 14, truncated: false, dropped: 0 });
	expect(buffer.read(100).text).toBe("");
});

it("marks a resume point that fell off the tail as truncated", () => {
	const buffer = new OutputBuffer(100, 1000);
	buffer.append("a".repeat(50));
	const seen = buffer.read().offset;
	buffer.append("b".repeat(500));
	const read = buffer.read(seen);
	expect(read.truncated).toBe(true);
	expect(read.dropped).toBeGreaterThan(0);
	expect(byteLength(read.text)).toBeLessThanOrEqual(100);
	expect(read.offset).toBe(550);
});

it("never splits a multibyte character when trimming or resuming", () => {
	const buffer = new OutputBuffer(10, 1000);
	buffer.append("你好世界你好世界");
	const read = buffer.read();
	expect(read.text).not.toContain("\uFFFD");
	expect(byteLength(read.text)).toBeLessThanOrEqual(10);
	expect(buffer.read(1).text).not.toContain("\uFFFD");
	expect(tailOf("日本語", 4, 10)).toBe("語");
});

it("reads a persisted final tail with the original offsets", () => {
	const buffer = OutputBuffer.fromTail("tail\n", 1000);
	expect(buffer.read()).toEqual({ text: "tail\n", offset: 1000, truncated: true, dropped: 995 });
	expect(buffer.read(996)).toEqual({ text: "ail\n", offset: 1000, truncated: false, dropped: 0 });
	expect(buffer.read(10)).toEqual({ text: "tail\n", offset: 1000, truncated: true, dropped: 985 });
});

it("resolves optional job cwd relative to base cwd and rejects blank values", () => {
	expect(resolveJobCwd(undefined, "/repo")).toBe("/repo");
	expect(resolveJobCwd("packages/web", "/repo")).toBe(resolve("/repo", "packages/web"));
	expect(resolveJobCwd("/tmp/work", "/repo")).toBe(resolve("/tmp/work"));
	expect(() => resolveJobCwd("", "/repo")).toThrow(/cwd/);
	expect(() => resolveJobCwd("   ", "/repo")).toThrow(/cwd/);
	expect(() => resolveJobCwd(123, "/repo")).toThrow(/cwd/);
});

it("compiles regex patterns and filters lines with pattern and tailLines", () => {
	const pat = compileJobPattern("ERR|WARN", "pattern");
	const sample = "INFO start\nWARN low mem\nINFO ok\nERR crash 1\nERR crash 2\n";
	expect(filterJobLines(sample, { pattern: pat })).toBe("WARN low mem\nERR crash 1\nERR crash 2\n");
	expect(filterJobLines(sample, { pattern: pat, tailLines: 2 })).toBe("ERR crash 1\nERR crash 2\n");
	expect(filterJobLines(sample, { tailLines: 1 })).toBe("ERR crash 2\n");
	expect(filterJobLines(sample, { pattern: compileJobPattern("NOPE", "pattern") })).toBe("");
	expect(() => compileJobPattern("[unclosed", "pattern")).toThrow(/regular expression/);
	expect(() => compileJobPattern("", "waitFor")).toThrow(/nonempty/);
});

it("aborts catastrophic regex backtracking within the execution timeout", () => {
	const evil = compileJobPattern("(a+)+$", "pattern");
	const input = `${"a".repeat(32)}!`;
	const started = Date.now();
	expect(() => testJobPattern(evil, input, 50)).toThrow(/timed out/i);
	expect(() => filterJobLines(input, { pattern: evil, timeoutMs: 50 })).toThrow(/timed out/i);
	expect(Date.now() - started).toBeLessThan(1000);
});
