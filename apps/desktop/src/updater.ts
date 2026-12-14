import { createHash, randomUUID } from "node:crypto";
import { createWriteStream, existsSync } from "node:fs";
import { mkdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { Readable, Transform } from "node:stream";
import { pipeline } from "node:stream/promises";
import type { ReadableStream as WebReadableStream } from "node:stream/web";
import { type DesktopUpdateState, newer, stableVersion } from "@neko-harness/core/application-version";
import {
	assertMacAppWritable,
	checkWindowsInstallWritable,
	extractAndStageWindowsArchive,
	extractAndVerifyMacAppArchive,
	launchMacReplaceScript,
	launchWindowsDirectNsisUpdate,
	launchWindowsSwapHelper,
	resolveMacAppBundlePath,
	WINDOWS_UPDATER_HELPER_REL,
} from "./updater-apply.ts";
import {
	currentDesktopPlatformKey,
	DESKTOP_PLATFORM_KEYS,
	type DesktopPlatformKey,
	type LatestManifest,
	type LatestManifestAsset,
	type LatestManifestPlatform,
	verifyUpdatePayload,
} from "./updater-crypto.ts";
import { DesktopUpdateError } from "./updater-errors.ts";
import { DEFAULT_GITHUB_REPO, getUpdaterOssBaseUrl, getUpdaterPublicKey } from "./updater-key.ts";

/**
 * 桌面端推送更新器核心：
 * - 启动延迟检查 + 2 小时定时轮询 + 窗口聚焦节流（>= 30 分钟）
 * - OSS 主渠道 -> GitHub Release 备渠道自动回退（清单拉取与包体下载双阶段）
 * - 流式写盘同时算 sha512，再做 Ed25519 公钥验签
 * - 验签通过后启动等待本进程退出的平台替换脚本，再优雅关闭自管网关并退出
 */

export const UPDATER_STARTUP_DELAY_MS = 3_000;
export const UPDATER_POLL_INTERVAL_MS = 2 * 60 * 60 * 1000;
export const UPDATER_FOCUS_THROTTLE_MS = 30 * 60 * 1000;
export const UPDATER_FETCH_TIMEOUT_MS = 10_000;
export const UPDATER_DOWNLOAD_IDLE_TIMEOUT_MS = 60_000;

export type DesktopUpdateSnapshot = DesktopUpdateState;

export type DesktopUpdaterOptions = {
	readonly currentVersion: string;
	readonly enabled: boolean;
	readonly platformKey?: DesktopPlatformKey | null;
	readonly publicKeyBase64?: string;
	readonly manifestEndpoints?: readonly string[];
	readonly tempDir?: string;
	readonly execPath?: string;
	readonly fetchImpl?: typeof fetch;
	readonly fetchTimeoutMs?: number;
	readonly downloadIdleTimeoutMs?: number;
	readonly now?: () => number;
	readonly stopOwnedGateway: () => Promise<void>;
	/** 可选的自管网关恢复钩子：在 win-nsis 提前停网关后拉起安装器失败时恢复网关，避免窗口失联。 */
	readonly restartOwnedGateway?: () => Promise<void>;
	readonly quitApp: () => void;
	/** 测试可注入的平台安装器钩子；缺省使用真实 macOS/Windows 替换流程。 */
	readonly applyPlatformUpdate?: (context: {
		readonly platform: DesktopPlatformKey;
		readonly version: string;
		readonly downloadedPath: string;
		readonly workDir: string;
		readonly mode: "mac-archive" | "win-archive" | "win-nsis";
		readonly stagingDir?: string;
	}) => Promise<void>;
	/** 测试可注入的 macOS 路径可写性预检；缺省使用 assertMacAppWritable。 */
	readonly preflightPlatform?: (platform: DesktopPlatformKey) => Promise<void>;
	/** 测试可注入的 Windows 安装目录可写性探测；缺省使用 checkWindowsInstallWritable。 */
	readonly checkWindowsWritable?: (installDir: string) => Promise<boolean>;
	/** 测试可注入的 Windows 替换器路径；缺省使用 <installDir>/resources/updater/neko-updater.exe。 */
	readonly windowsHelperSourcePath?: string;
};

export function defaultManifestEndpoints(
	ossBaseUrl: string | null,
	githubRepo: string = DEFAULT_GITHUB_REPO,
): string[] {
	const repo = githubRepo.replace(/^\/+|\/+$/g, "");
	const ghEndpoint = `https://github.com/${repo}/releases/latest/download/latest.json`;
	if (ossBaseUrl && ossBaseUrl.trim() !== "") {
		return [`${ossBaseUrl.trim().replace(/\/+$/, "")}/latest.json`, ghEndpoint];
	}
	return [ghEndpoint];
}

function parseAssetEntry(value: unknown): LatestManifestAsset | null {
	if (typeof value !== "object" || value === null) return null;
	const obj = value as Record<string, unknown>;
	if (typeof obj.url !== "string" || obj.url.length === 0) return null;
	if (typeof obj.signature !== "string" || obj.signature.length === 0) return null;
	if (obj.fallbackUrl !== undefined && typeof obj.fallbackUrl !== "string") return null;
	if (obj.size !== undefined && (typeof obj.size !== "number" || !Number.isFinite(obj.size) || obj.size < 0)) {
		return null;
	}
	return {
		url: obj.url,
		fallbackUrl: obj.fallbackUrl ?? "",
		signature: obj.signature,
		size: obj.size ?? 0,
	};
}

function parsePlatformEntry(value: unknown): LatestManifestPlatform | null {
	const base = parseAssetEntry(value);
	if (base === null) return null;
	const obj = value as Record<string, unknown>;
	// 若可选 archive 字段格式异常，仅忽略 archive 并回退顶层 setup.exe，避免丢弃整个平台条目导致误报「已是最新」。
	const archive = parseAssetEntry(obj.archive);
	return archive !== null ? { ...base, archive } : base;
}

function isWindowsPlatform(platform: DesktopPlatformKey): boolean {
	return platform === "win32-x64" || platform === "win32-arm64";
}

function updateArtifactFilename(platform: DesktopPlatformKey, version: string, useWinArchive: boolean): string {
	if (platform === "win32-x64") {
		return useWinArchive ? `neko-harness_${version}_x64.win.tar.gz` : `neko-harness_${version}_x64-setup.exe`;
	}
	if (platform === "win32-arm64") {
		return useWinArchive ? `neko-harness_${version}_arm64.win.tar.gz` : `neko-harness_${version}_arm64-setup.exe`;
	}
	return `neko-harness_${version}_arm64.app.tar.gz`;
}

function parseLatestManifest(raw: unknown): LatestManifest | null {
	if (typeof raw !== "object" || raw === null) return null;
	const obj = raw as Record<string, unknown>;
	if (typeof obj.version !== "string" || !stableVersion(obj.version)) return null;
	if (typeof obj.platforms !== "object" || obj.platforms === null) return null;
	const platforms = obj.platforms as Record<string, unknown>;
	const parsedPlatforms: Partial<Record<DesktopPlatformKey, LatestManifestPlatform>> = {};
	for (const key of DESKTOP_PLATFORM_KEYS) {
		const entry = parsePlatformEntry(platforms[key]);
		if (entry !== null) {
			parsedPlatforms[key] = entry;
		}
	}
	return {
		version: obj.version,
		notes: typeof obj.notes === "string" ? obj.notes : "",
		pub_date: typeof obj.pub_date === "string" ? obj.pub_date : "",
		platforms: parsedPlatforms,
	};
}

export class DesktopUpdater {
	readonly #options: DesktopUpdaterOptions;
	readonly #platformKey: DesktopPlatformKey | null;
	readonly #publicKey: string;
	readonly #endpoints: readonly string[];
	readonly #fetch: typeof fetch;
	readonly #now: () => number;
	readonly #listeners = new Set<(snapshot: DesktopUpdateSnapshot) => void>();

	#snapshot: DesktopUpdateSnapshot;

	#availableEntry: {
		readonly version: string;
		readonly platform: DesktopPlatformKey;
		readonly entry: LatestManifestPlatform;
	} | null = null;

	#checking: Promise<DesktopUpdateSnapshot> | null = null;
	#updating = false;
	#lastCheckedAt = 0;
	#startupTimer: ReturnType<typeof setTimeout> | null = null;
	#pollTimer: ReturnType<typeof setInterval> | null = null;

	constructor(options: DesktopUpdaterOptions) {
		this.#options = options;
		this.#platformKey = options.platformKey !== undefined ? options.platformKey : currentDesktopPlatformKey();
		this.#publicKey = options.publicKeyBase64 ?? getUpdaterPublicKey();
		this.#endpoints = options.manifestEndpoints ?? defaultManifestEndpoints(getUpdaterOssBaseUrl());
		this.#fetch = options.fetchImpl ?? fetch;
		this.#now = options.now ?? (() => Date.now());
		this.#snapshot = {
			checkState: "idle",
			currentVersion: options.currentVersion,
			latestVersion: null,
			notes: null,
			phase: "idle",
			downloadedBytes: 0,
			totalBytes: null,
			extractPercent: null,
			error: null,
			errorCode: null,
		};
	}

	getState(): DesktopUpdateSnapshot {
		return this.#snapshot;
	}

	subscribe(listener: (snapshot: DesktopUpdateSnapshot) => void): () => void {
		this.#listeners.add(listener);
		return () => {
			this.#listeners.delete(listener);
		};
	}

	#setState(patch: Partial<DesktopUpdateSnapshot>): DesktopUpdateSnapshot {
		this.#snapshot = { ...this.#snapshot, ...patch };
		for (const listener of this.#listeners) {
			try {
				listener(this.#snapshot);
			} catch {
				// 单个订阅者异常不影响其他监听器。
			}
		}
		return this.#snapshot;
	}

	startPolling(): void {
		if (!this.#options.enabled) return;
		this.stopPolling();
		this.#startupTimer = setTimeout(() => {
			this.#startupTimer = null;
			void this.checkForUpdates();
		}, UPDATER_STARTUP_DELAY_MS);
		this.#startupTimer.unref?.();
		this.#pollTimer = setInterval(() => {
			void this.checkForUpdates();
		}, UPDATER_POLL_INTERVAL_MS);
		this.#pollTimer.unref?.();
	}

	stopPolling(): void {
		if (this.#startupTimer !== null) {
			clearTimeout(this.#startupTimer);
			this.#startupTimer = null;
		}
		if (this.#pollTimer !== null) {
			clearInterval(this.#pollTimer);
			this.#pollTimer = null;
		}
	}

	onWindowFocus(): void {
		if (!this.#options.enabled) return;
		if (this.#updating || this.#checking !== null) return;
		if (this.#now() - this.#lastCheckedAt < UPDATER_FOCUS_THROTTLE_MS) return;
		void this.checkForUpdates();
	}

	async checkForUpdates(): Promise<DesktopUpdateSnapshot> {
		if (this.#checking !== null) return this.#checking;
		if (this.#updating) return this.#snapshot;
		this.#checking = this.#runCheck().finally(() => {
			this.#checking = null;
		});
		return this.#checking;
	}

	async #runCheck(): Promise<DesktopUpdateSnapshot> {
		this.#lastCheckedAt = this.#now();
		if (this.#platformKey === null || !stableVersion(this.#options.currentVersion)) {
			this.#availableEntry = null;
			return this.#setState({
				checkState: "up-to-date",
				latestVersion: null,
				notes: null,
				error: null,
				errorCode: null,
			});
		}

		this.#setState({ checkState: "checking", error: null, errorCode: null });
		const timeoutMs = this.#options.fetchTimeoutMs ?? UPDATER_FETCH_TIMEOUT_MS;
		let manifest: LatestManifest | null = null;
		let lastError: string | null = null;

		for (const endpoint of this.#endpoints) {
			try {
				const response = await this.#fetch(endpoint, {
					cache: "no-store",
					headers: { "cache-control": "no-cache" },
					signal: AbortSignal.timeout(timeoutMs),
				} as RequestInit);
				if (!response.ok) {
					await response.body?.cancel().catch(() => {});
					lastError = `HTTP ${response.status}`;
					continue;
				}
				const parsed = parseLatestManifest(await response.json());
				if (parsed === null) {
					lastError = "Invalid latest.json manifest";
					continue;
				}
				manifest = parsed;
				break;
			} catch (error) {
				lastError = error instanceof Error ? error.message : String(error);
			}
		}

		if (manifest === null) {
			return this.#setState({
				checkState: "error",
				error: lastError ?? "Failed to fetch update manifest",
				errorCode: "manifest-unavailable",
			});
		}

		const platformEntry = manifest.platforms[this.#platformKey];
		if (!platformEntry || !newer(manifest.version, this.#options.currentVersion)) {
			this.#availableEntry = null;
			return this.#setState({
				checkState: "up-to-date",
				latestVersion: null,
				notes: null,
				error: null,
				errorCode: null,
			});
		}

		this.#availableEntry = {
			version: manifest.version,
			platform: this.#platformKey,
			entry: platformEntry,
		};
		return this.#setState({
			checkState: "available",
			latestVersion: manifest.version,
			notes: manifest.notes || null,
			error: null,
			errorCode: null,
		});
	}

	async startUpdate(): Promise<void> {
		if (this.#updating) return;
		if (this.#availableEntry === null) {
			await this.checkForUpdates();
			if (this.#updating) return;
		}
		const target = this.#availableEntry;
		if (target === null) {
			const error =
				this.#snapshot.checkState === "error"
					? new DesktopUpdateError(
							this.#snapshot.errorCode ?? "manifest-unavailable",
							this.#snapshot.error ?? "Failed to fetch update manifest",
						)
					: new DesktopUpdateError("no-update", "No desktop update is available");
			this.#setState({ phase: "error", error: error.message, errorCode: error.code });
			throw error;
		}
		this.#updating = true;
		const baseTemp = this.#options.tempDir ?? tmpdir();
		const workDir = join(baseTemp, `neko-harness-${target.version}-updater-${randomUUID().slice(0, 8)}`);
		const exePath = this.#options.execPath ?? process.execPath;
		const installDir = dirname(exePath);
		let useWinArchive = false;
		let downloadPath = "";
		let stagingDir: string | null = null;
		let gatewayStopped = false;
		const stopGateway = async (): Promise<void> => {
			if (gatewayStopped) return;
			gatewayStopped = true;
			try {
				await this.#options.stopOwnedGateway();
			} catch (error) {
				console.error("[updater] failed to stop owned gateway before update", error);
			}
		};

		try {
			// 前置平台检查：macOS 拦截只读挂载卷；Windows 判定是否满足应用内预解压 + 原子切换条件。
			if (this.#options.preflightPlatform) {
				await this.#options.preflightPlatform(target.platform);
			} else if (target.platform === "darwin-arm64") {
				await assertMacAppWritable(this.#macAppPath());
			}
			if (isWindowsPlatform(target.platform) && target.entry.archive !== undefined) {
				const helperPath = this.#options.windowsHelperSourcePath ?? join(installDir, WINDOWS_UPDATER_HELPER_REL);
				const hasHelper = this.#options.applyPlatformUpdate !== undefined || existsSync(helperPath);
				if (hasHelper) {
					const checkWritable = this.#options.checkWindowsWritable ?? checkWindowsInstallWritable;
					useWinArchive = await checkWritable(installDir);
				}
			}

			const selectedAsset: LatestManifestAsset = useWinArchive ? target.entry.archive! : target.entry;
			downloadPath = isWindowsPlatform(target.platform)
				? join(baseTemp, updateArtifactFilename(target.platform, target.version, useWinArchive))
				: join(workDir, updateArtifactFilename(target.platform, target.version, false));

			await mkdir(workDir, { recursive: true });
			const fallbackTotal =
				typeof selectedAsset.size === "number" && selectedAsset.size > 0 ? selectedAsset.size : null;
			this.#setState({
				phase: "downloading",
				downloadedBytes: 0,
				totalBytes: fallbackTotal,
				extractPercent: null,
				error: null,
				errorCode: null,
			});

			const candidateUrls = [selectedAsset.url];
			if (selectedAsset.fallbackUrl && selectedAsset.fallbackUrl !== selectedAsset.url) {
				candidateUrls.push(selectedAsset.fallbackUrl);
			}
			const { sha512Hex } = await this.#downloadWithFallback(candidateUrls, downloadPath, fallbackTotal);

			// 完整 Ed25519 验签（绑定版本号、平台键与 sha512）
			const valid = verifyUpdatePayload({
				version: target.version,
				platform: target.platform,
				sha512Hex,
				signatureBase64: selectedAsset.signature,
				publicKeyBase64: this.#publicKey,
			});
			if (!valid) {
				throw new DesktopUpdateError("signature-invalid", "Update package failed Ed25519 signature verification");
			}

			if (useWinArchive) {
				this.#setState({ phase: "extracting", extractPercent: 0, error: null, errorCode: null });
				const staged = await extractAndStageWindowsArchive({
					archivePath: downloadPath,
					installDir,
					version: target.version,
					onProgress: (extractPercent) => {
						this.#setState({ phase: "extracting", extractPercent });
					},
				});
				stagingDir = staged.stagingDir;
				// 归档已完整解压到旁路暂存目录，立即删除临时 .win.tar.gz 释放空间。
				await rm(downloadPath, { force: true }).catch(() => {});
			}

			this.#setState({ phase: "installing", extractPercent: null, error: null, errorCode: null });

			const mode = target.platform === "darwin-arm64" ? "mac-archive" : useWinArchive ? "win-archive" : "win-nsis";

			// NSIS --updated 只给约 1.3 秒宽限期就会强杀同名进程（含 ELECTRON_RUN_AS_NODE 网关），
			// 因此直启 NSIS 回退路径需先停网关再拉起安装器；
			// macOS 替换脚本与 Windows 原生替换器都会等待本进程退出，先启动它们、后停网关，
			// 启动失败时网关原样保留，不会让窗口失去网关。
			if (mode === "win-nsis") {
				await stopGateway();
			}

			if (this.#options.applyPlatformUpdate) {
				await this.#options.applyPlatformUpdate({
					platform: target.platform,
					version: target.version,
					downloadedPath: downloadPath,
					workDir,
					mode,
					...(stagingDir !== null ? { stagingDir } : {}),
				});
			} else if (target.platform === "darwin-arm64") {
				const extractDir = join(workDir, "extracted");
				await mkdir(extractDir, { recursive: true });
				const extractedAppPath = await extractAndVerifyMacAppArchive(downloadPath, extractDir);
				await launchMacReplaceScript({
					pid: process.pid,
					appPath: this.#macAppPath(),
					extractedAppPath,
					tempDir: workDir,
				});
			} else if (useWinArchive && stagingDir !== null) {
				await launchWindowsSwapHelper({
					version: target.version,
					pid: process.pid,
					installDir,
					stagingDir,
					exePath,
					...(this.#options.windowsHelperSourcePath !== undefined
						? { helperSourcePath: this.#options.windowsHelperSourcePath }
						: {}),
					tempDir: baseTemp,
				});
				await rm(workDir, { recursive: true, force: true }).catch(() => {});
			} else {
				await launchWindowsDirectNsisUpdate({
					installerPath: downloadPath,
					exePath,
					tempDir: baseTemp,
				});
				await rm(workDir, { recursive: true, force: true }).catch(() => {});
			}
		} catch (error) {
			const code = error instanceof DesktopUpdateError ? error.code : "install-failed";
			this.#setState({
				phase: "error",
				extractPercent: null,
				error: error instanceof Error ? error.message : String(error),
				errorCode: code,
			});
			this.#updating = false;
			await rm(workDir, { recursive: true, force: true }).catch(() => {});
			if (stagingDir !== null) {
				await rm(stagingDir, { recursive: true, force: true }).catch(() => {});
			}
			if (downloadPath !== "" && isWindowsPlatform(target.platform)) {
				await rm(downloadPath, { force: true }).catch(() => {});
			}
			if (gatewayStopped && this.#options.restartOwnedGateway) {
				try {
					await this.#options.restartOwnedGateway();
				} catch (restartError) {
					console.error("[updater] failed to restart owned gateway after update error", restartError);
				}
			}
			throw error;
		}

		// 脚本或替换器已在等待本进程退出：停网关失败也必须退出，否则更新永远不会执行。
		await stopGateway();
		this.#options.quitApp();
	}

	#macAppPath(): string {
		const appPath = resolveMacAppBundlePath(this.#options.execPath ?? process.execPath);
		if (appPath === null) {
			throw new DesktopUpdateError("mac-app-path", "Cannot locate the running .app bundle");
		}
		return appPath;
	}

	async #downloadWithFallback(
		urls: readonly string[],
		destinationPath: string,
		fallbackTotalBytes: number | null,
	): Promise<{ readonly sha512Hex: string; readonly bytes: number }> {
		let lastError: unknown = null;
		for (const url of urls) {
			try {
				return await this.#streamDownload(url, destinationPath, fallbackTotalBytes);
			} catch (error) {
				lastError = error;
				await rm(destinationPath, { force: true }).catch(() => {});
			}
		}
		const detail = lastError instanceof Error ? lastError.message : String(lastError ?? "no download URL");
		throw new DesktopUpdateError("download-failed", `Failed to download update package: ${detail}`, {
			cause: lastError,
		});
	}

	async #streamDownload(
		url: string,
		destinationPath: string,
		fallbackTotalBytes: number | null,
	): Promise<{ readonly sha512Hex: string; readonly bytes: number }> {
		// 空闲超时而非总时长：慢网络下只要数据仍在流动就不中断。
		const idleMs = this.#options.downloadIdleTimeoutMs ?? UPDATER_DOWNLOAD_IDLE_TIMEOUT_MS;
		const controller = new AbortController();
		let idleTimer: ReturnType<typeof setTimeout> | undefined;
		const armIdle = (): void => {
			if (idleTimer !== undefined) clearTimeout(idleTimer);
			idleTimer = setTimeout(
				() => controller.abort(new Error(`No download progress for ${Math.round(idleMs / 1000)}s`)),
				idleMs,
			);
		};
		armIdle();
		try {
			const response = await this.#fetch(url, {
				cache: "no-store",
				headers: { "cache-control": "no-cache" },
				signal: controller.signal,
			} as RequestInit);
			if (!response.ok || !response.body) {
				await response.body?.cancel().catch(() => {});
				throw new Error(`HTTP ${response.status}`);
			}
			const contentLengthHeader = response.headers.get("content-length");
			const parsedLength = contentLengthHeader ? Number.parseInt(contentLengthHeader, 10) : Number.NaN;
			const totalBytes = Number.isFinite(parsedLength) && parsedLength > 0 ? parsedLength : fallbackTotalBytes;

			const hash = createHash("sha512");
			let downloadedBytes = 0;
			let lastEmitAt = 0;
			const emitProgress = (force: boolean): void => {
				const now = this.#now();
				if (!force && now - lastEmitAt < 80) return;
				lastEmitAt = now;
				this.#setState({ phase: "downloading", downloadedBytes, totalBytes });
			};
			emitProgress(true);

			const meter = new Transform({
				transform(chunk: Buffer, _encoding, callback) {
					hash.update(chunk);
					downloadedBytes += chunk.byteLength;
					armIdle();
					emitProgress(false);
					callback(null, chunk);
				},
			});
			await pipeline(
				Readable.fromWeb(response.body as WebReadableStream<Uint8Array>),
				meter,
				createWriteStream(destinationPath),
				{ signal: controller.signal },
			);
			emitProgress(true);
			return { sha512Hex: hash.digest("hex"), bytes: downloadedBytes };
		} catch (error) {
			throw controller.signal.aborted && controller.signal.reason instanceof Error ? controller.signal.reason : error;
		} finally {
			if (idleTimer !== undefined) clearTimeout(idleTimer);
		}
	}
}
