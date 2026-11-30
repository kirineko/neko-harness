import { pathToFileURL } from "node:url";
import { deriveOssBaseUrl } from "./generate-desktop-latest.ts";

/**
 * 桌面端构建按 deriveOssBaseUrl 把 OSS 地址写进应用，github-release 只在凭据齐全时上传。
 * 两者不一致时应用会去读旧的或不存在的 OSS latest.json，看不到新版本，所以发版前直接失败。
 */
export function desktopOssConfigProblem(env: Readonly<Record<string, string | undefined>>): string | null {
	if (deriveOssBaseUrl(env) === null) return null;
	const uploads =
		env.HAS_OSS_CREDENTIALS === "true" && Boolean(env.OSS_BUCKET?.trim()) && Boolean(env.OSS_REGION?.trim());
	if (uploads) return null;
	return "OSS distribution is partially configured: the app would read OSS, but assets would not be uploaded. Set ALIYUN_ACCESS_KEY_ID, ALIYUN_ACCESS_KEY_SECRET, OSS_BUCKET and OSS_REGION together, or none of them (and no NEKO_OSS_BASE_URL).";
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
	const problem = desktopOssConfigProblem(process.env);
	if (problem !== null) {
		console.log(`::error::${problem}`);
		process.exit(1);
	}
	console.log(`OSS distribution: ${deriveOssBaseUrl(process.env) === null ? "disabled" : "enabled"}`);
}
