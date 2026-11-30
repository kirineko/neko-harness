import { mkdir, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import sharp from "sharp";
import { WHALE_GRID, WHALE_PALETTE, WHALE_SPRITE, type WhalePixelCode } from "../packages/core/src/whale-art.ts";

const REPO_ROOT = fileURLToPath(new URL("..", import.meta.url));

export const ICO_SIZES = [16, 24, 32, 48, 64, 128, 256] as const;

export const ICNS_SLOTS = [
	{ type: "icp4", size: 16, compact: true },
	{ type: "icp5", size: 32, compact: false },
	{ type: "icp6", size: 64, compact: false },
	{ type: "ic07", size: 128, compact: false },
	{ type: "ic08", size: 256, compact: false },
	{ type: "ic09", size: 512, compact: false },
	{ type: "ic10", size: 1024, compact: false },
	{ type: "ic11", size: 32, compact: false },
	{ type: "ic12", size: 64, compact: false },
	{ type: "ic13", size: 256, compact: false },
	{ type: "ic14", size: 512, compact: false },
] as const;

function parseHexRgba(hex: string): readonly [number, number, number, number] {
	const value = hex.startsWith("#") ? hex.slice(1) : hex;
	return [
		Number.parseInt(value.slice(0, 2), 16),
		Number.parseInt(value.slice(2, 4), 16),
		Number.parseInt(value.slice(4, 6), 16),
		255,
	];
}

const PALETTE_RGBA: Readonly<Record<WhalePixelCode, readonly [number, number, number, number]>> = {
	K: parseHexRgba(WHALE_PALETTE.K),
	E: parseHexRgba(WHALE_PALETTE.E),
	B: parseHexRgba(WHALE_PALETTE.B),
	H: parseHexRgba(WHALE_PALETTE.H),
	M: parseHexRgba(WHALE_PALETTE.M),
	W: parseHexRgba(WHALE_PALETTE.W),
	S: parseHexRgba(WHALE_PALETTE.S),
	P: parseHexRgba(WHALE_PALETTE.P),
};

export function renderPixelGridRaw(
	grid: readonly string[],
	scale: number,
): { data: Buffer; width: number; height: number } {
	const cols = grid[0]?.length ?? 0;
	const rows = grid.length;
	const width = cols * scale;
	const height = rows * scale;
	const data = Buffer.alloc(width * height * 4, 0);
	for (let y = 0; y < rows; y++) {
		const row = grid[y] ?? "";
		for (let x = 0; x < cols; x++) {
			const code = row[x] as WhalePixelCode | undefined;
			const rgba = code ? PALETTE_RGBA[code] : undefined;
			if (!rgba) continue;
			for (let sy = 0; sy < scale; sy++) {
				const py = y * scale + sy;
				for (let sx = 0; sx < scale; sx++) {
					const px = x * scale + sx;
					const offset = (py * width + px) * 4;
					data[offset] = rgba[0];
					data[offset + 1] = rgba[1];
					data[offset + 2] = rgba[2];
					data[offset + 3] = rgba[3];
				}
			}
		}
	}
	return { data, width, height };
}

function renderPlateSvg(size: number): Buffer {
	const inset = size <= 32 ? 1 : Math.round((size * 100) / 1024);
	const plateSize = size - inset * 2;
	const radius = Math.max(4, Math.round(plateSize * 0.225));
	const strokeWidth = Math.max(1, Number(((size * 8) / 1024).toFixed(2)));
	const strokeInset = inset + strokeWidth / 2;
	const strokeSize = plateSize - strokeWidth;
	const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}" viewBox="0 0 ${size} ${size}">
	<defs>
		<linearGradient id="bg" x1="0" y1="0" x2="1" y2="1">
			<stop offset="0%" stop-color="#f4f9ff"/>
			<stop offset="100%" stop-color="#fff5f8"/>
		</linearGradient>
	</defs>
	<rect x="${strokeInset}" y="${strokeInset}" width="${strokeSize}" height="${strokeSize}" rx="${radius}" ry="${radius}" fill="url(#bg)" stroke="#d6e4f8" stroke-width="${strokeWidth}"/>
</svg>`;
	return Buffer.from(svg, "utf8");
}

export async function renderIconPng(size: number, options: { compact?: boolean } = {}): Promise<Buffer> {
	const compact = options.compact ?? size <= 24;
	if (compact) {
		const raw = renderPixelGridRaw(WHALE_SPRITE, 1);
		let sprite = sharp(raw.data, { raw: { width: raw.width, height: raw.height, channels: 4 } });
		let targetW = raw.width;
		let targetH = raw.height;
		if (size < raw.width) {
			targetW = size;
			targetH = Math.max(1, Math.round((raw.height * size) / raw.width));
			sprite = sprite.resize(targetW, targetH, { kernel: "nearest" });
		}
		const spritePng = await sprite.png().toBuffer();
		const left = Math.floor((size - targetW) / 2);
		const top = Math.floor((size - targetH) / 2);
		return sharp({
			create: { width: size, height: size, channels: 4, background: { r: 0, g: 0, b: 0, alpha: 0 } },
		})
			.composite([{ input: spritePng, left, top }])
			.png()
			.toBuffer();
	}

	const inset = size <= 32 ? 1 : Math.round((size * 100) / 1024);
	const plateSize = size - inset * 2;
	const gridCols = WHALE_GRID[0].length;
	const usableWidth = size <= 32 ? plateSize - 2 : Math.floor(plateSize * 0.88);
	const scale = Math.max(1, Math.floor(usableWidth / gridCols));
	const raw = renderPixelGridRaw(WHALE_GRID, scale);
	const whalePng = await sharp(raw.data, { raw: { width: raw.width, height: raw.height, channels: 4 } })
		.png()
		.toBuffer();
	const left = Math.floor((size - raw.width) / 2);
	const top = Math.floor((size - raw.height) / 2);
	return sharp(renderPlateSvg(size))
		.composite([{ input: whalePng, left, top }])
		.png()
		.toBuffer();
}

export function encodeIcns(entries: readonly { type: string; png: Buffer }[]): Buffer {
	let totalSize = 8;
	for (const entry of entries) {
		if (entry.type.length !== 4) {
			throw new Error(`Invalid ICNS chunk type: ${entry.type}`);
		}
		totalSize += 8 + entry.png.length;
	}
	const out = Buffer.alloc(totalSize);
	out.write("icns", 0, 4, "ascii");
	out.writeUInt32BE(totalSize, 4);
	let offset = 8;
	for (const entry of entries) {
		const chunkSize = 8 + entry.png.length;
		out.write(entry.type, offset, 4, "ascii");
		out.writeUInt32BE(chunkSize, offset + 4);
		entry.png.copy(out, offset + 8);
		offset += chunkSize;
	}
	return out;
}

export function encodeIco(frames: readonly { size: number; png: Buffer }[]): Buffer {
	const headerSize = 6;
	const dirSize = frames.length * 16;
	let totalSize = headerSize + dirSize;
	for (const frame of frames) {
		totalSize += frame.png.length;
	}
	const out = Buffer.alloc(totalSize);
	out.writeUInt16LE(0, 0);
	out.writeUInt16LE(1, 2);
	out.writeUInt16LE(frames.length, 4);

	let dataOffset = headerSize + dirSize;
	frames.forEach((frame, index) => {
		const entryOffset = headerSize + index * 16;
		const dim = frame.size >= 256 ? 0 : frame.size;
		out.writeUInt8(dim, entryOffset);
		out.writeUInt8(dim, entryOffset + 1);
		out.writeUInt8(0, entryOffset + 2);
		out.writeUInt8(0, entryOffset + 3);
		out.writeUInt16LE(1, entryOffset + 4);
		out.writeUInt16LE(32, entryOffset + 6);
		out.writeUInt32LE(frame.png.length, entryOffset + 8);
		out.writeUInt32LE(dataOffset, entryOffset + 12);
		frame.png.copy(out, dataOffset);
		dataOffset += frame.png.length;
	});
	return out;
}

export async function generateDesktopIcons(
	outDir = resolve(REPO_ROOT, "apps/desktop/build/icons"),
): Promise<{ icnsPath: string; icoPath: string; pngPath: string }> {
	await mkdir(outDir, { recursive: true });
	const cache = new Map<string, Buffer>();
	async function pngFor(size: number, compact: boolean): Promise<Buffer> {
		const key = `${size}:${compact ? "c" : "m"}`;
		const existing = cache.get(key);
		if (existing) return existing;
		const created = await renderIconPng(size, { compact });
		cache.set(key, created);
		return created;
	}

	const icnsEntries: { type: string; png: Buffer }[] = [];
	for (const slot of ICNS_SLOTS) {
		icnsEntries.push({ type: slot.type, png: await pngFor(slot.size, slot.compact) });
	}
	const icoFrames: { size: number; png: Buffer }[] = [];
	for (const size of ICO_SIZES) {
		icoFrames.push({ size, png: await pngFor(size, size <= 24) });
	}

	const icnsPath = join(outDir, "icon.icns");
	const icoPath = join(outDir, "icon.ico");
	const pngPath = join(outDir, "icon.png");
	await Promise.all([
		writeFile(icnsPath, encodeIcns(icnsEntries)),
		writeFile(icoPath, encodeIco(icoFrames)),
		writeFile(pngPath, await pngFor(512, false)),
	]);
	return { icnsPath, icoPath, pngPath };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
	const outIndex = process.argv.indexOf("--out");
	const outDir = outIndex >= 0 && process.argv[outIndex + 1] ? resolve(process.argv[outIndex + 1]!) : undefined;
	const result = await generateDesktopIcons(outDir);
	console.log(`Generated desktop icons: ${result.icnsPath}, ${result.icoPath}, ${result.pngPath}`);
}
