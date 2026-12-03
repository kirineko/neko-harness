import { writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import {
	computeFileSha512,
	type DesktopPlatformKey,
	isDesktopPlatformKey,
	signUpdatePayload,
	verifyUpdatePayload,
} from "../apps/desktop/src/updater-crypto.ts";

export async function signDesktopArtifact(input: {
	readonly filePath: string;
	readonly version: string;
	readonly platform: DesktopPlatformKey;
	readonly privateKeyBase64: string;
	readonly outPath?: string;
	readonly verifyPublicKeyBase64?: string;
}): Promise<{
	readonly signature: string;
	readonly sha512Hex: string;
	readonly size: number;
	readonly sigPath: string;
}> {
	const { sha512Hex, size } = await computeFileSha512(input.filePath);
	const signature = signUpdatePayload({
		version: input.version,
		platform: input.platform,
		sha512Hex,
		privateKeyBase64: input.privateKeyBase64,
	});
	if (input.verifyPublicKeyBase64 !== undefined) {
		const ok = verifyUpdatePayload({
			version: input.version,
			platform: input.platform,
			sha512Hex,
			signatureBase64: signature,
			publicKeyBase64: input.verifyPublicKeyBase64,
		});
		if (!ok) {
			throw new Error("Self-verification failed: generated signature does not match expected public key");
		}
	}
	const sigPath = input.outPath ?? `${input.filePath}.sig`;
	await writeFile(sigPath, `${signature}\n`, "utf8");
	return { signature, sha512Hex, size, sigPath };
}

function argValue(argv: readonly string[], flag: string): string | undefined {
	const idx = argv.indexOf(flag);
	return idx >= 0 ? argv[idx + 1] : undefined;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
	const argv = process.argv.slice(2);
	const file = argValue(argv, "--file");
	const version = argValue(argv, "--version");
	const platform = argValue(argv, "--platform");
	const out = argValue(argv, "--out");
	const verifyPub = argValue(argv, "--verify-public-key");
	const privateKey = process.env.NEKO_UPDATER_PRIVATE_KEY ?? "";
	if (!file || !version || !platform || !isDesktopPlatformKey(platform)) {
		throw new Error(
			"Usage: node scripts/sign-desktop-artifact.ts --file <path> --version <X.Y.Z> --platform <darwin-arm64|win32-x64|win32-arm64> [--out <sig>] [--verify-public-key <base64>]",
		);
	}
	if (privateKey.trim() === "") {
		throw new Error("NEKO_UPDATER_PRIVATE_KEY is required");
	}
	const result = await signDesktopArtifact({
		filePath: resolve(file),
		version,
		platform,
		privateKeyBase64: privateKey,
		...(out ? { outPath: resolve(out) } : {}),
		...(verifyPub ? { verifyPublicKeyBase64: verifyPub } : {}),
	});
	console.log(`Signed ${result.sigPath} (${result.size} bytes, sha512=${result.sha512Hex.slice(0, 16)}…)`);
}
