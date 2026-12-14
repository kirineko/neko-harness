import {
	createHash,
	createPrivateKey,
	createPublicKey,
	generateKeyPairSync,
	type KeyObject,
	sign,
	verify,
} from "node:crypto";
import { createReadStream } from "node:fs";

/**
 * 桌面更新包应用层 Ed25519 签名与验签模块：
 * 将签名绑定到规范化载荷 "neko-harness-update-v1\n<version>\n<platform>\n<sha512Hex>"，
 * 防止包体篡改与跨版本/跨平台重放攻击。
 */

export const UPDATE_SIGNATURE_PREFIX = "neko-harness-update-v1";

export const DESKTOP_PLATFORM_KEYS = ["darwin-arm64", "win32-x64", "win32-arm64"] as const;

export type DesktopPlatformKey = (typeof DESKTOP_PLATFORM_KEYS)[number];

export type LatestManifestAsset = {
	readonly url: string;
	readonly fallbackUrl: string;
	readonly signature: string;
	readonly size: number;
};

export type LatestManifestPlatform = LatestManifestAsset & {
	/** Windows 端优先使用的应用内解压更新归档（.win.tar.gz）；保留顶层安装包字段以向后兼容旧版客户端。 */
	readonly archive?: LatestManifestAsset;
};

export type LatestManifest = {
	readonly version: string;
	readonly notes: string;
	readonly pub_date: string;
	readonly platforms: Partial<Record<DesktopPlatformKey, LatestManifestPlatform>>;
};

export function isDesktopPlatformKey(value: string): value is DesktopPlatformKey {
	return (DESKTOP_PLATFORM_KEYS as readonly string[]).includes(value);
}

export function currentDesktopPlatformKey(
	platform: NodeJS.Platform = process.platform,
	arch: string = process.arch,
): DesktopPlatformKey | null {
	const candidate = `${platform}-${arch}`;
	return isDesktopPlatformKey(candidate) ? candidate : null;
}

export function canonicalUpdatePayload(version: string, platform: DesktopPlatformKey, sha512Hex: string): Buffer {
	return Buffer.from(`${UPDATE_SIGNATURE_PREFIX}\n${version}\n${platform}\n${sha512Hex.toLowerCase()}`, "utf8");
}

export function generateEd25519KeyPair(): { readonly publicKeyBase64: string; readonly privateKeyBase64: string } {
	const { publicKey, privateKey } = generateKeyPairSync("ed25519");
	return {
		publicKeyBase64: publicKey.export({ format: "der", type: "spki" }).toString("base64"),
		privateKeyBase64: privateKey.export({ format: "der", type: "pkcs8" }).toString("base64"),
	};
}

function parsePrivateKey(raw: string): KeyObject {
	const trimmed = raw.trim();
	if (trimmed.includes("-----BEGIN")) {
		return createPrivateKey(trimmed);
	}
	return createPrivateKey({ key: Buffer.from(trimmed, "base64"), format: "der", type: "pkcs8" });
}

function parsePublicKey(raw: string): KeyObject {
	const trimmed = raw.trim();
	if (trimmed.includes("-----BEGIN")) {
		return createPublicKey(trimmed);
	}
	return createPublicKey({ key: Buffer.from(trimmed, "base64"), format: "der", type: "spki" });
}

export function isValidEd25519PublicKey(raw: string): boolean {
	try {
		return parsePublicKey(raw).asymmetricKeyType === "ed25519";
	} catch {
		return false;
	}
}

export function signUpdatePayload(input: {
	readonly version: string;
	readonly platform: DesktopPlatformKey;
	readonly sha512Hex: string;
	readonly privateKeyBase64: string;
}): string {
	const key = parsePrivateKey(input.privateKeyBase64);
	if (key.asymmetricKeyType !== "ed25519") {
		throw new Error(`Expected Ed25519 private key, got ${key.asymmetricKeyType ?? "unknown"}`);
	}
	const payload = canonicalUpdatePayload(input.version, input.platform, input.sha512Hex);
	return sign(null, payload, key).toString("base64");
}

export function verifyUpdatePayload(input: {
	readonly version: string;
	readonly platform: DesktopPlatformKey;
	readonly sha512Hex: string;
	readonly signatureBase64: string;
	readonly publicKeyBase64: string;
}): boolean {
	if (input.signatureBase64.trim() === "" || input.publicKeyBase64.trim() === "") return false;
	try {
		const key = parsePublicKey(input.publicKeyBase64);
		if (key.asymmetricKeyType !== "ed25519") return false;
		const signature = Buffer.from(input.signatureBase64.trim(), "base64");
		if (signature.length !== 64) return false;
		const payload = canonicalUpdatePayload(input.version, input.platform, input.sha512Hex);
		return verify(null, payload, key, signature);
	} catch {
		return false;
	}
}

export async function computeFileSha512(
	filePath: string,
): Promise<{ readonly sha512Hex: string; readonly size: number }> {
	return new Promise((resolve, reject) => {
		const hash = createHash("sha512");
		let size = 0;
		const stream = createReadStream(filePath);
		stream.on("data", (chunk: Buffer | string) => {
			const buf = typeof chunk === "string" ? Buffer.from(chunk) : chunk;
			size += buf.length;
			hash.update(buf);
		});
		stream.once("error", reject);
		stream.once("end", () => resolve({ sha512Hex: hash.digest("hex"), size }));
	});
}

export async function verifyUpdateFile(input: {
	readonly filePath: string;
	readonly version: string;
	readonly platform: DesktopPlatformKey;
	readonly signatureBase64: string;
	readonly publicKeyBase64: string;
}): Promise<{ readonly valid: boolean; readonly sha512Hex: string; readonly size: number }> {
	const { sha512Hex, size } = await computeFileSha512(input.filePath);
	const valid = verifyUpdatePayload({
		version: input.version,
		platform: input.platform,
		sha512Hex,
		signatureBase64: input.signatureBase64,
		publicKeyBase64: input.publicKeyBase64,
	});
	return { valid, sha512Hex, size };
}
