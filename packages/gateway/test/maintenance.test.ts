import { expect, it } from "vitest";
import { MaintenanceGate } from "../src/maintenance.ts";

it("drains input, rejects races and retires old handles", async () => {
	const gate = new MaintenanceGate(() => {});
	const input = Promise.withResolvers<void>();
	const task = gate.run(() => input.promise);
	let closed = false;
	const args = [
		async () => {},
		async () => {
			closed = true;
		},
		() => 1,
		async () => {},
	] as const;
	const job = gate.maintain(...args);
	await expect(gate.run(async () => 0)).rejects.toThrow("STORAGE_BUSY");
	await expect(gate.maintain(...args)).rejects.toThrow("STORAGE_BUSY");
	expect(closed).toBe(false);
	input.resolve();
	await task;
	expect(await job).toBe(1);
	await expect(gate.run(async () => 0)).rejects.toThrow("STORAGE_BUSY");
});

it("keeps unrelated work running and distinguishes postcommit failures", async () => {
	const gate = new MaintenanceGate(() => {});
	let closed = false;
	const close = async () => {
		closed = true;
	};
	await expect(
		gate.maintain(
			async () => {
				throw Error("STORAGE_BUSY");
			},
			close,
			() => 1,
			async () => {},
		),
	).rejects.toThrow("STORAGE_BUSY");
	expect(closed).toBe(false);
	expect(await gate.run(async () => 42)).toBe(42);
	await expect(
		gate.maintain(
			async () => {},
			close,
			() => 1,
			async () => {
				throw Error();
			},
		),
	).rejects.toThrow("STORAGE_COMMITTED_REOPEN_FAILED");
});
