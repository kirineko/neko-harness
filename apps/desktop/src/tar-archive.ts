import { createReadStream, createWriteStream } from "node:fs";
import { lstat, mkdir, readdir, stat } from "node:fs/promises";
import { dirname, join, resolve, sep } from "node:path";
import { PassThrough, type Writable } from "node:stream";
import { createGunzip, createGzip } from "node:zlib";
import { DesktopUpdateError } from "./updater-errors.ts";

/**
 * 零外部依赖的纯 Node USTAR/PAX `.tar.gz` 流式打包与安全解压模块：
 * - 打包：支持任意长路径与非 ASCII 文件名（自动写 PAX 扩展头），流式写入不把大文件读入内存
 * - 解压：支持 USTAR prefix、PAX `path`/`size` 与 GNU `LongName`，严格拒绝路径穿越、绝对路径、盘符前缀与链接条目，
 *         按压缩文件读取字节实时汇报解压百分比
 */

const BLOCK_SIZE = 512;
const ZERO_BLOCK = Buffer.alloc(BLOCK_SIZE);

function writeOctal(target: Buffer, offset: number, length: number, value: number): void {
	const digits = Math.max(0, Math.floor(value)).toString(8);
	const padded = digits.padStart(length - 1, "0").slice(-(length - 1));
	target.write(`${padded}\0`, offset, length, "ascii");
}

function computeHeaderChecksum(header: Buffer): number {
	let sum = 0;
	for (let i = 0; i < BLOCK_SIZE; i++) {
		sum += i >= 148 && i < 156 ? 0x20 : header[i]!;
	}
	return sum;
}

function buildUstarHeader(input: {
	readonly name: string;
	readonly mode: number;
	readonly size: number;
	readonly mtimeSec: number;
	readonly typeflag: string;
}): Buffer {
	const header = Buffer.alloc(BLOCK_SIZE);
	header.write(input.name, 0, 100, "utf8");
	writeOctal(header, 100, 8, input.mode & 0o7777);
	writeOctal(header, 108, 8, 0);
	writeOctal(header, 116, 8, 0);
	writeOctal(header, 124, 12, input.size);
	writeOctal(header, 136, 12, input.mtimeSec);
	header.fill(0x20, 148, 156);
	header.write(input.typeflag, 156, 1, "ascii");
	header.write("ustar\0", 257, 6, "ascii");
	header.write("00", 263, 2, "ascii");
	const checksum = computeHeaderChecksum(header);
	const chksumStr = checksum.toString(8).padStart(6, "0");
	header.write(`${chksumStr}\0 `, 148, 8, "ascii");
	return header;
}

function encodePaxRecord(key: string, value: string): Buffer {
	const body = ` ${key}=${value}\n`;
	const bodyBytes = Buffer.byteLength(body, "utf8");
	let totalLen = bodyBytes + 1;
	while (true) {
		const candidate = Buffer.byteLength(String(totalLen), "ascii") + bodyBytes;
		if (candidate === totalLen) break;
		totalLen = candidate;
	}
	return Buffer.from(`${totalLen}${body}`, "utf8");
}

async function writeStreamChunk(stream: Writable, chunk: Buffer): Promise<void> {
	if (stream.write(chunk)) return;
	await new Promise<void>((resolveWrite, rejectWrite) => {
		const onDrain = (): void => {
			cleanup();
			resolveWrite();
		};
		const onError = (err: Error): void => {
			cleanup();
			rejectWrite(err);
		};
		const onClose = (): void => {
			cleanup();
			rejectWrite(new Error("Write stream closed unexpectedly"));
		};
		const cleanup = (): void => {
			stream.off("drain", onDrain);
			stream.off("error", onError);
			stream.off("close", onClose);
		};
		stream.once("drain", onDrain);
		stream.once("error", onError);
		stream.once("close", onClose);
	});
}

function asciiFallbackName(relPath: string): string {
	const ascii = relPath.replace(/[^\x20-\x7e]/g, "_");
	return ascii.length <= 100 ? ascii : ascii.slice(ascii.length - 100);
}

function needsPaxHeader(relPath: string, size: number): boolean {
	return Buffer.byteLength(relPath, "utf8") > 100 || /[^\x20-\x7e]/.test(relPath) || size > 0o77777777777;
}

export async function createTarGzFromDirectory(sourceDir: string, outFile: string): Promise<void> {
	const rootDir = resolve(sourceDir);
	await mkdir(dirname(resolve(outFile)), { recursive: true });
	const gzip = createGzip({ level: 6 });
	const output = createWriteStream(outFile);
	const finished = new Promise<void>((resolveDone, rejectDone) => {
		output.once("error", rejectDone);
		gzip.once("error", rejectDone);
		output.once("finish", resolveDone);
	});
	gzip.pipe(output);

	const writeEntry = async (
		relPath: string,
		fullPath: string,
		isDir: boolean,
		mode: number,
		size: number,
		mtimeSec: number,
	) => {
		const normalized = isDir && !relPath.endsWith("/") ? `${relPath}/` : relPath;
		if (needsPaxHeader(normalized, size)) {
			const paxParts = [encodePaxRecord("path", normalized)];
			if (size > 0o77777777777) paxParts.push(encodePaxRecord("size", String(size)));
			const paxPayload = Buffer.concat(paxParts);
			const paxHeader = buildUstarHeader({
				name: `PaxHeaders/${asciiFallbackName(normalized).slice(0, 88)}`,
				mode: 0o644,
				size: paxPayload.byteLength,
				mtimeSec,
				typeflag: "x",
			});
			await writeStreamChunk(gzip, paxHeader);
			await writeStreamChunk(gzip, paxPayload);
			const rem = paxPayload.byteLength % BLOCK_SIZE;
			if (rem !== 0) await writeStreamChunk(gzip, ZERO_BLOCK.subarray(0, BLOCK_SIZE - rem));
		}

		const header = buildUstarHeader({
			name: needsPaxHeader(normalized, size) ? asciiFallbackName(normalized) : normalized,
			mode,
			size: isDir ? 0 : size,
			mtimeSec,
			typeflag: isDir ? "5" : "0",
		});
		await writeStreamChunk(gzip, header);

		if (!isDir && size > 0) {
			let written = 0;
			for await (const chunk of createReadStream(fullPath)) {
				const buf = typeof chunk === "string" ? Buffer.from(chunk) : chunk;
				written += buf.byteLength;
				await writeStreamChunk(gzip, buf);
			}
			if (written !== size) {
				throw new Error(`File size changed while archiving ${relPath}: expected ${size}, wrote ${written}`);
			}
			const rem = size % BLOCK_SIZE;
			if (rem !== 0) await writeStreamChunk(gzip, ZERO_BLOCK.subarray(0, BLOCK_SIZE - rem));
		}
	};

	const walk = async (dir: string, relPrefix: string): Promise<void> => {
		const entries = (await readdir(dir)).sort();
		for (const name of entries) {
			const full = join(dir, name);
			const rel = relPrefix === "" ? name : `${relPrefix}/${name}`;
			const info = await lstat(full);
			if (info.isSymbolicLink()) {
				throw new Error(`Refusing to pack symlink into Windows update archive: ${rel}`);
			}
			const mtimeSec = Math.floor(info.mtimeMs / 1000);
			if (info.isDirectory()) {
				await writeEntry(rel, full, true, info.mode || 0o755, 0, mtimeSec);
				await walk(full, rel);
			} else if (info.isFile()) {
				await writeEntry(rel, full, false, info.mode || 0o644, info.size, mtimeSec);
			}
		}
	};

	try {
		await walk(rootDir, "");
		await writeStreamChunk(gzip, ZERO_BLOCK);
		await writeStreamChunk(gzip, ZERO_BLOCK);
		gzip.end();
		await finished;
	} catch (error) {
		gzip.destroy();
		output.destroy();
		throw error;
	}
}

function isZeroBlock(block: Buffer): boolean {
	for (let i = 0; i < BLOCK_SIZE; i++) {
		if (block[i] !== 0) return false;
	}
	return true;
}

function readTarString(buf: Buffer, offset: number, length: number): string {
	let end = offset;
	const limit = offset + length;
	while (end < limit && buf[end] !== 0) end++;
	return buf.subarray(offset, end).toString("utf8");
}

function readTarNumber(buf: Buffer, offset: number, length: number): number {
	const first = buf[offset]!;
	if ((first & 0x80) !== 0) {
		// GNU base-256 big-endian integer encoding
		let value = first & 0x7f;
		for (let i = 1; i < length; i++) {
			value = value * 256 + buf[offset + i]!;
		}
		return value;
	}
	const raw = readTarString(buf, offset, length).trim();
	if (raw === "") return 0;
	const parsed = Number.parseInt(raw, 8);
	if (!Number.isFinite(parsed) || parsed < 0) {
		throw new DesktopUpdateError("archive-invalid", `Invalid octal field in tar header: ${raw}`);
	}
	return parsed;
}

function parsePaxRecords(payload: Buffer): Record<string, string> {
	const result: Record<string, string> = {};
	let offset = 0;
	while (offset < payload.byteLength) {
		const spaceIdx = payload.indexOf(0x20, offset);
		if (spaceIdx <= offset) break;
		const recordLen = Number.parseInt(payload.subarray(offset, spaceIdx).toString("ascii"), 10);
		if (!Number.isFinite(recordLen) || recordLen <= 0 || offset + recordLen > payload.byteLength) break;
		const line = payload.subarray(spaceIdx + 1, offset + recordLen).toString("utf8");
		const trimmed = line.endsWith("\n") ? line.slice(0, -1) : line;
		const eqIdx = trimmed.indexOf("=");
		if (eqIdx > 0) {
			result[trimmed.slice(0, eqIdx)] = trimmed.slice(eqIdx + 1);
		}
		offset += recordLen;
	}
	return result;
}

export function validateArchiveEntryPath(rawPath: string, destRoot: string): string {
	if (rawPath.includes("\0")) {
		throw new DesktopUpdateError("archive-invalid", "Archive entry contains NUL byte");
	}
	const normalized = rawPath.replace(/\\/g, "/");
	if (normalized.startsWith("/") || /^[A-Za-z]:/.test(normalized)) {
		throw new DesktopUpdateError("archive-invalid", `Archive entry uses absolute or drive-qualified path: ${rawPath}`);
	}
	const parts = normalized.split("/").filter((part) => part !== "" && part !== ".");
	for (const part of parts) {
		if (part === "..") {
			throw new DesktopUpdateError("archive-invalid", `Archive entry attempts path traversal: ${rawPath}`);
		}
	}
	const resolvedRoot = resolve(destRoot);
	if (parts.length === 0) return resolvedRoot;
	const target = resolve(resolvedRoot, ...parts);
	if (target !== resolvedRoot && !target.startsWith(`${resolvedRoot}${sep}`)) {
		throw new DesktopUpdateError("archive-invalid", `Archive entry escapes destination directory: ${rawPath}`);
	}
	return target;
}

class ChunkQueue {
	readonly #chunks: Buffer[] = [];
	#headOffset = 0;
	#totalBytes = 0;

	push(chunk: Buffer): void {
		if (chunk.byteLength === 0) return;
		this.#chunks.push(chunk);
		this.#totalBytes += chunk.byteLength;
	}

	get length(): number {
		return this.#totalBytes;
	}

	consume(count: number): Buffer {
		const out = Buffer.allocUnsafe(count);
		let written = 0;
		while (written < count) {
			const head = this.#chunks[0]!;
			const available = head.byteLength - this.#headOffset;
			const take = Math.min(available, count - written);
			head.copy(out, written, this.#headOffset, this.#headOffset + take);
			written += take;
			this.#headOffset += take;
			this.#totalBytes -= take;
			if (this.#headOffset === head.byteLength) {
				this.#chunks.shift();
				this.#headOffset = 0;
			}
		}
		return out;
	}
}

export async function extractTarGzToDirectory(
	archivePath: string,
	destDir: string,
	options: {
		readonly onProgress?: (percent: number) => void;
		readonly throttleMs?: number;
		readonly now?: () => number;
	} = {},
): Promise<{ readonly filesExtracted: number }> {
	const resolvedDest = resolve(destDir);
	await mkdir(resolvedDest, { recursive: true });
	const archiveStat = await stat(archivePath);
	const totalCompressedBytes = archiveStat.size;
	const throttleMs = options.throttleMs ?? 80;
	const now = options.now ?? (() => Date.now());
	let bytesRead = 0;
	let lastEmitAt = 0;
	let lastPercent = -1;

	const emitProgress = (force: boolean): void => {
		if (!options.onProgress || totalCompressedBytes <= 0) return;
		const percent = Math.min(100, Math.max(0, Math.round((bytesRead / totalCompressedBytes) * 100)));
		const t = now();
		if (!force && (percent === lastPercent || t - lastEmitAt < throttleMs)) return;
		lastPercent = percent;
		lastEmitAt = t;
		options.onProgress(percent);
	};

	const rawStream = createReadStream(archivePath);
	const meter = new PassThrough();
	const gunzip = createGunzip();
	const abortReadPipeline = (err: unknown): void => {
		const error = err instanceof Error ? err : new Error(String(err));
		if (!gunzip.destroyed) gunzip.destroy(error);
	};
	rawStream.once("error", abortReadPipeline);
	meter.once("error", abortReadPipeline);
	rawStream.on("data", (chunk: Buffer | string) => {
		bytesRead += typeof chunk === "string" ? Buffer.byteLength(chunk) : chunk.byteLength;
		try {
			emitProgress(false);
		} catch (error) {
			abortReadPipeline(error);
		}
	});
	rawStream.pipe(meter).pipe(gunzip);

	const queue = new ChunkQueue();
	const createdDirs = new Set<string>([resolvedDest]);
	const ensureDir = async (dirPath: string): Promise<void> => {
		if (createdDirs.has(dirPath)) return;
		await mkdir(dirPath, { recursive: true });
		createdDirs.add(dirPath);
	};

	type ActiveFile = {
		readonly stream: ReturnType<typeof createWriteStream>;
		readonly finished: Promise<void>;
		readonly closed: Promise<void>;
		readonly error: Error | null;
	};

	type State =
		| { readonly kind: "header" }
		| {
				readonly kind: "meta";
				readonly metaType: "x" | "g" | "L" | "K";
				remaining: number;
				readonly padding: number;
				readonly chunks: Buffer[];
		  }
		| {
				readonly kind: "file";
				readonly file: ActiveFile;
				remaining: number;
				readonly padding: number;
		  }
		| { readonly kind: "skip"; remaining: number }
		| { readonly kind: "done" };

	let state: State = { kind: "header" };
	let activeFile: ActiveFile | null = null;
	let pendingPax: Record<string, string> | null = null;
	let pendingLongName: string | null = null;
	let filesExtracted = 0;

	const MAX_META_ENTRY_BYTES = 1024 * 1024;

	const openWriteStream = (targetPath: string, mode: number): ActiveFile => {
		const stream = createWriteStream(targetPath, { mode: mode & 0o777 || 0o644 });
		let streamError: Error | null = null;
		let resolveClosed!: () => void;
		const closed = new Promise<void>((resolveDone) => {
			resolveClosed = resolveDone;
		});
		stream.once("close", resolveClosed);

		const finished = new Promise<void>((resolveDone, rejectDone) => {
			stream.once("error", (err: Error) => {
				streamError = err;
				resolveClosed();
				rejectDone(err);
			});
			stream.once("finish", resolveDone);
		});
		// 预先消费潜在的异步拒绝，避免在 await finished 之前触发 unhandledRejection。
		finished.catch(() => {});
		return {
			stream,
			finished,
			closed,
			get error() {
				return streamError;
			},
		};
	};

	const closeActiveFile = async (): Promise<void> => {
		if (activeFile === null) return;
		const current = activeFile;
		activeFile = null;
		if (!current.stream.closed && !current.stream.destroyed) {
			current.stream.destroy();
		}
		await current.closed;
	};

	try {
		for await (const rawChunk of gunzip) {
			const buf = typeof rawChunk === "string" ? Buffer.from(rawChunk) : rawChunk;
			queue.push(buf);

			while (state.kind !== "done") {
				if (state.kind === "header") {
					if (queue.length < BLOCK_SIZE) break;
					const header = queue.consume(BLOCK_SIZE);
					if (isZeroBlock(header)) {
						state = { kind: "done" };
						break;
					}
					const storedChksum = readTarNumber(header, 148, 8);
					const computedChksum = computeHeaderChecksum(header);
					if (storedChksum !== computedChksum) {
						throw new DesktopUpdateError("archive-invalid", "Corrupt tar header checksum");
					}

					const typeByte = header[156]!;
					const typeflag = typeByte === 0 ? "0" : String.fromCharCode(typeByte);
					const headerSize = readTarNumber(header, 124, 12);
					const mode = readTarNumber(header, 100, 8);
					const padding = (BLOCK_SIZE - (headerSize % BLOCK_SIZE)) % BLOCK_SIZE;

					if (typeflag === "x" || typeflag === "g" || typeflag === "L" || typeflag === "K") {
						if (headerSize > MAX_META_ENTRY_BYTES) {
							throw new DesktopUpdateError("archive-invalid", `Archive metadata entry exceeds limit: ${headerSize}`);
						}
						state = {
							kind: "meta",
							metaType: typeflag,
							remaining: headerSize,
							padding,
							chunks: [],
						};
						continue;
					}

					const pax = pendingPax;
					const longName = pendingLongName;
					pendingPax = null;
					pendingLongName = null;

					if (typeflag === "1" || typeflag === "2") {
						throw new DesktopUpdateError("archive-invalid", "Archive contains disallowed symlink or hardlink entry");
					}
					if (typeflag !== "0" && typeflag !== "5") {
						throw new DesktopUpdateError("archive-invalid", `Archive contains unsupported entry type: ${typeflag}`);
					}

					const rawPrefix = readTarString(header, 345, 155);
					const rawName = readTarString(header, 0, 100);
					const combinedName = rawPrefix !== "" ? `${rawPrefix}/${rawName}` : rawName;
					const entryPath = pax?.path ?? longName ?? combinedName;
					const paxSize = pax?.size !== undefined ? Number.parseInt(pax.size, 10) : Number.NaN;
					const entrySize = Number.isFinite(paxSize) && paxSize >= 0 ? paxSize : headerSize;
					const entryPadding = (BLOCK_SIZE - (entrySize % BLOCK_SIZE)) % BLOCK_SIZE;

					const targetPath = validateArchiveEntryPath(entryPath, resolvedDest);
					if (typeflag === "5") {
						await ensureDir(targetPath);
						if (entrySize > 0) {
							state = { kind: "skip", remaining: entrySize + entryPadding };
						}
						continue;
					}

					if (targetPath === resolvedDest) {
						throw new DesktopUpdateError("archive-invalid", `Invalid file entry path: ${entryPath}`);
					}
					await ensureDir(dirname(targetPath));
					const file = openWriteStream(targetPath, mode);
					activeFile = file;
					if (entrySize === 0) {
						file.stream.end();
						await file.finished;
						await file.closed;
						activeFile = null;
						filesExtracted++;
					} else {
						state = {
							kind: "file",
							file,
							remaining: entrySize,
							padding: entryPadding,
						};
					}
				} else if (state.kind === "meta") {
					if (state.remaining > 0) {
						if (queue.length === 0) break;
						const take = Math.min(state.remaining, queue.length);
						state.chunks.push(queue.consume(take));
						state.remaining -= take;
					}
					if (state.remaining === 0) {
						if (queue.length < state.padding) break;
						if (state.padding > 0) queue.consume(state.padding);
						const payload = Buffer.concat(state.chunks);
						if (state.metaType === "x") {
							pendingPax = { ...(pendingPax ?? {}), ...parsePaxRecords(payload) };
						} else if (state.metaType === "L") {
							pendingLongName = readTarString(payload, 0, payload.byteLength);
						}
						state = { kind: "header" };
					}
				} else if (state.kind === "file") {
					if (state.file.error !== null) throw state.file.error;
					if (state.remaining > 0) {
						if (queue.length === 0) break;
						const take = Math.min(state.remaining, queue.length);
						await writeStreamChunk(state.file.stream, queue.consume(take));
						if (state.file.error !== null) throw state.file.error;
						state.remaining -= take;
					}
					if (state.remaining === 0) {
						if (queue.length < state.padding) break;
						if (state.padding > 0) queue.consume(state.padding);
						state.file.stream.end();
						await state.file.finished;
						await state.file.closed;
						activeFile = null;
						filesExtracted++;
						state = { kind: "header" };
					}
				} else if (state.kind === "skip") {
					if (queue.length === 0) break;
					const take = Math.min(state.remaining, queue.length);
					queue.consume(take);
					state.remaining -= take;
					if (state.remaining === 0) {
						state = { kind: "header" };
					}
				}
			}
		}

		const finalState = state as State;
		if (finalState.kind === "file") {
			await closeActiveFile();
			throw new DesktopUpdateError("archive-invalid", "Truncated tar archive inside file entry");
		}
		if (finalState.kind !== "done" && (finalState.kind !== "header" || queue.length > 0)) {
			throw new DesktopUpdateError("archive-invalid", "Truncated tar archive");
		}
		emitProgress(true);
		return { filesExtracted };
	} catch (error) {
		rawStream.destroy();
		meter.destroy();
		gunzip.destroy();
		await closeActiveFile();
		if (error instanceof DesktopUpdateError) throw error;
		throw new DesktopUpdateError(
			"archive-invalid",
			`Failed to extract update archive: ${error instanceof Error ? error.message : String(error)}`,
			{ cause: error },
		);
	}
}
