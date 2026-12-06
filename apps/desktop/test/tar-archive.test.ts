import { chmod, mkdir, mkdtemp, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { gzipSync } from "node:zlib";
import { afterEach, describe, expect, it } from "vitest";
import { createTarGzFromDirectory, extractTarGzToDirectory, validateArchiveEntryPath } from "../src/tar-archive.ts";
import { DesktopUpdateError } from "../src/updater-errors.ts";

function rawTarEntry(name: string, body: Buffer, typeflag = "0"): Buffer {
	const header = Buffer.alloc(512);
	header.write(name, 0, 100, "utf8");
	header.write("0000644\0", 100, 8, "ascii");
	header.write("0000000\0", 108, 8, "ascii");
	header.write("0000000\0", 116, 8, "ascii");
	header.write(`${body.byteLength.toString(8).padStart(11, "0")}\0`, 124, 12, "ascii");
	header.write("00000000000\0", 136, 12, "ascii");
	header.fill(0x20, 148, 156);
	header.write(typeflag, 156, 1, "ascii");
	header.write("ustar\0", 257, 6, "ascii");
	header.write("00", 263, 2, "ascii");
	let sum = 0;
	for (let i = 0; i < 512; i++) sum += header[i]!;
	header.write(`${sum.toString(8).padStart(6, "0")}\0 `, 148, 8, "ascii");
	const pad = (512 - (body.byteLength % 512)) % 512;
	return Buffer.concat([header, body, Buffer.alloc(pad)]);
}

describe("pure-Node tar.gz packing and secure streaming extraction", () => {
	const tempDirs: string[] = [];

	afterEach(async () => {
		while (tempDirs.length > 0) {
			const dir = tempDirs.pop();
			if (dir) await rm(dir, { recursive: true, force: true }).catch(() => {});
		}
	});

	it("round-trips nested directories, binary payloads, Unicode names, and >100-byte PAX paths with progress callbacks", async () => {
		const root = await mkdtemp(join(tmpdir(), "neko-tar-roundtrip-"));
		tempDirs.push(root);
		const srcDir = join(root, "src");
		const archivePath = join(root, "update.win.tar.gz");
		const destDir = join(root, "dest");

		const longSubPath = join(
			"resources",
			"runtime",
			"node_modules",
			"@earendil-works",
			"very-long-package-directory-segment-for-pax-testing",
			"nested-subdir-segment-two",
			"deep-entry-中文.js",
		);
		await mkdir(join(srcDir, longSubPath, ".."), { recursive: true });
		await mkdir(join(srcDir, "empty-dir"), { recursive: true });
		const bigPayload = Buffer.alloc(256 * 1024);
		for (let i = 0; i < bigPayload.byteLength; i++) bigPayload[i] = i & 0xff;
		await writeFile(join(srcDir, "neko harness.exe"), bigPayload);
		await writeFile(join(srcDir, longSubPath), "export const ok = true;\n", "utf8");

		await createTarGzFromDirectory(srcDir, archivePath);

		const progress: number[] = [];
		const result = await extractTarGzToDirectory(archivePath, destDir, {
			throttleMs: 0,
			onProgress: (percent) => progress.push(percent),
		});

		expect(result.filesExtracted).toBe(2);
		expect(progress.length).toBeGreaterThan(0);
		expect(progress.at(-1)).toBe(100);
		expect(Buffer.compare(await readFile(join(destDir, "neko harness.exe")), bigPayload)).toBe(0);
		expect(await readFile(join(destDir, longSubPath), "utf8")).toBe("export const ok = true;\n");
	});

	it("refuses to pack symlinks into Windows update archives", async () => {
		const root = await mkdtemp(join(tmpdir(), "neko-tar-symlink-pack-"));
		tempDirs.push(root);
		const srcDir = join(root, "src");
		await mkdir(srcDir, { recursive: true });
		await writeFile(join(srcDir, "real.txt"), "hi");
		await symlink(join(srcDir, "real.txt"), join(srcDir, "link.txt"));

		await expect(createTarGzFromDirectory(srcDir, join(root, "out.tar.gz"))).rejects.toThrow(/symlink/i);
	});

	it("rejects path traversal, absolute paths, Windows drive paths, symlinks, hardlinks, and corrupt headers", async () => {
		const root = await mkdtemp(join(tmpdir(), "neko-tar-malicious-"));
		tempDirs.push(root);

		expect(() => validateArchiveEntryPath("../escape.txt", root)).toThrow(DesktopUpdateError);
		expect(() => validateArchiveEntryPath("a/../../escape.txt", root)).toThrow(DesktopUpdateError);
		expect(() => validateArchiveEntryPath("/etc/passwd", root)).toThrow(DesktopUpdateError);
		expect(() => validateArchiveEntryPath("C:/Windows/win.ini", root)).toThrow(DesktopUpdateError);
		expect(() => validateArchiveEntryPath("C:\\Windows\\win.ini", root)).toThrow(DesktopUpdateError);

		const badCases: [string, Buffer][] = [
			["traversal", rawTarEntry("../evil.txt", Buffer.from("x"))],
			["symlink", rawTarEntry("good/link", Buffer.alloc(0), "2")],
			["hardlink", rawTarEntry("good/hard", Buffer.alloc(0), "1")],
			["drive", rawTarEntry("C:/evil.txt", Buffer.from("x"))],
		];
		for (const [label, entry] of badCases) {
			const tar = Buffer.concat([entry, Buffer.alloc(1024)]);
			const gzPath = join(root, `${label}.tar.gz`);
			await writeFile(gzPath, gzipSync(tar));
			await expect(extractTarGzToDirectory(gzPath, join(root, `out-${label}`))).rejects.toThrow(DesktopUpdateError);
		}

		// Corrupt checksum
		const corrupt = rawTarEntry("ok.txt", Buffer.from("hello"));
		corrupt[0] = 0x58; // mutate name without updating checksum
		const corruptPath = join(root, "corrupt.tar.gz");
		await writeFile(corruptPath, gzipSync(Buffer.concat([corrupt, Buffer.alloc(1024)])));
		await expect(extractTarGzToDirectory(corruptPath, join(root, "out-corrupt"))).rejects.toThrow(/checksum/i);
	});

	it("settles cleanly without hanging or leaking handles on read errors, progress errors, write errors, and truncation", async () => {
		const root = await mkdtemp(join(tmpdir(), "neko-tar-errors-"));
		tempDirs.push(root);
		const srcDir = join(root, "src");
		await mkdir(srcDir, { recursive: true });
		await writeFile(join(srcDir, "payload.bin"), Buffer.alloc(128 * 1024, 0x41));
		const archivePath = join(root, "ok.tar.gz");
		await createTarGzFromDirectory(srcDir, archivePath);

		// 1. Throwing onProgress callback settles cleanly (no uncaught exception / hang)
		await expect(
			extractTarGzToDirectory(archivePath, join(root, "out-progress"), {
				throttleMs: 0,
				onProgress: () => {
					throw new Error("progress boom");
				},
			}),
		).rejects.toThrow(/progress boom/);

		// 2. Destination write failure (existing directory at file target -> EISDIR) rejects cleanly
		const conflictDest = join(root, "out-eisdir");
		await mkdir(join(conflictDest, "payload.bin"), { recursive: true });
		await expect(extractTarGzToDirectory(archivePath, conflictDest)).rejects.toThrow(DesktopUpdateError);

		// 3. Unreadable archive (EACCES on POSIX) rejects cleanly instead of hanging
		if (process.platform !== "win32") {
			const lockedArchive = join(root, "locked.tar.gz");
			await writeFile(lockedArchive, await readFile(archivePath));
			await chmod(lockedArchive, 0o000);
			try {
				await expect(extractTarGzToDirectory(lockedArchive, join(root, "out-eacces"))).rejects.toThrow(
					DesktopUpdateError,
				);
			} finally {
				await chmod(lockedArchive, 0o600).catch(() => {});
			}
		}

		// 4. Truncated archive mid-file closes open file stream so output dir can be removed cleanly
		const truncatedTar = rawTarEntry("half.bin", Buffer.alloc(64 * 1024, 0x42)).subarray(0, 512 + 1024);
		const truncatedPath = join(root, "truncated.tar.gz");
		await writeFile(truncatedPath, gzipSync(truncatedTar));
		const truncDest = join(root, "out-trunc");
		await expect(extractTarGzToDirectory(truncatedPath, truncDest)).rejects.toThrow(/Truncated tar archive/);
		await expect(rm(truncDest, { recursive: true, force: true })).resolves.toBeUndefined();
	});
});
