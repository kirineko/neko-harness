import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { WHALE_GRID, WHALE_PALETTE, WHALE_SPRITE } from "@neko-harness/core/whale-art";
import { afterEach, describe, expect, it } from "vitest";
import { generateDesktopIcons, ICNS_SLOTS, ICO_SIZES } from "../../../scripts/generate-desktop-icons.ts";

const PNG_MAGIC = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

function readPngDimensions(png: Buffer): { width: number; height: number } {
	expect(png.subarray(0, 8).equals(PNG_MAGIC)).toBe(true);
	expect(png.subarray(12, 16).toString("ascii")).toBe("IHDR");
	return {
		width: png.readUInt32BE(16),
		height: png.readUInt32BE(20),
	};
}

describe("pixel whale shared art and desktop icon pipeline", () => {
	const tempDirs: string[] = [];

	afterEach(async () => {
		while (tempDirs.length > 0) {
			const dir = tempDirs.pop();
			if (dir) await rm(dir, { recursive: true, force: true });
		}
	});

	it("exports consistent 28x21 and 24x16 pixel whale matrices and standard palette", () => {
		expect(WHALE_GRID).toHaveLength(21);
		for (const row of WHALE_GRID) expect(row).toHaveLength(28);
		expect(WHALE_SPRITE).toHaveLength(16);
		for (const row of WHALE_SPRITE) expect(row).toHaveLength(24);
		expect(WHALE_PALETTE.K).toBe("#12265e");
		expect(WHALE_PALETTE.B).toBe("#356bf6");
		expect(WHALE_PALETTE.P).toBe("#ff9bb3");
	});

	it("generates valid .icns, multi-size .ico, and 512px window PNG icons", async () => {
		const outDir = await mkdtemp(join(tmpdir(), "neko-icons-"));
		tempDirs.push(outDir);
		const { icnsPath, icoPath, pngPath } = await generateDesktopIcons(outDir);

		const [icns, ico, png] = await Promise.all([readFile(icnsPath), readFile(icoPath), readFile(pngPath)]);

		// Verify window PNG (512x512)
		expect(readPngDimensions(png)).toEqual({ width: 512, height: 512 });

		// Verify ICNS container header and every PNG slot
		expect(icns.subarray(0, 4).toString("ascii")).toBe("icns");
		expect(icns.readUInt32BE(4)).toBe(icns.length);
		const seenSlots: { type: string; width: number; height: number }[] = [];
		let offset = 8;
		while (offset < icns.length) {
			const type = icns.subarray(offset, offset + 4).toString("ascii");
			const size = icns.readUInt32BE(offset + 4);
			const payload = icns.subarray(offset + 8, offset + size);
			const dims = readPngDimensions(payload);
			seenSlots.push({ type, ...dims });
			offset += size;
		}
		expect(offset).toBe(icns.length);
		expect(seenSlots).toEqual(ICNS_SLOTS.map((slot) => ({ type: slot.type, width: slot.size, height: slot.size })));

		// Verify ICO container header and every PNG frame
		expect(ico.readUInt16LE(0)).toBe(0);
		expect(ico.readUInt16LE(2)).toBe(1);
		expect(ico.readUInt16LE(4)).toBe(ICO_SIZES.length);
		const seenIcoSizes: number[] = [];
		for (let i = 0; i < ICO_SIZES.length; i++) {
			const entryOffset = 6 + i * 16;
			const rawW = ico.readUInt8(entryOffset);
			const rawH = ico.readUInt8(entryOffset + 1);
			const expectedDim = ICO_SIZES[i]!;
			expect(rawW === 0 ? 256 : rawW).toBe(expectedDim);
			expect(rawH === 0 ? 256 : rawH).toBe(expectedDim);
			const bytesInRes = ico.readUInt32LE(entryOffset + 8);
			const dataOffset = ico.readUInt32LE(entryOffset + 12);
			const frame = ico.subarray(dataOffset, dataOffset + bytesInRes);
			expect(readPngDimensions(frame)).toEqual({ width: expectedDim, height: expectedDim });
			seenIcoSizes.push(expectedDim);
		}
		expect(seenIcoSizes).toEqual([...ICO_SIZES]);
	});
});
