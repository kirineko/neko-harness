/**
 * 桌面更新器构建期配置常量：
 * - DEFAULT_UPDATER_PUBLIC_KEY：正式发版客户端内置的 Ed25519 SPKI Base64 公钥。
 *   在首次正式发版前运行 `node scripts/desktop-updater-keygen.ts` 生成密钥对，
 *   将公钥替换到下方常量并将私钥存入 GitHub Secret `NEKO_UPDATER_PRIVATE_KEY`。
 * - 构建期通过 rolldown define 注入 __NEKO_UPDATER_PUBLIC_KEY__（仅 workflow_dispatch 演练允许覆盖）
 *   与 __NEKO_OSS_BASE_URL__（主分发渠道根地址，缺省时退回 GitHub Releases）。
 */

export const DEFAULT_UPDATER_PUBLIC_KEY = "MCowBQYDK2VwAyEAVvysaG26syPM3BDP43VP2FGw0UEH1Vlqg+na5GJeaNc=";

export const DEFAULT_GITHUB_REPO = "kirineko/neko-harness";

declare const __NEKO_UPDATER_PUBLIC_KEY__: string | undefined;
declare const __NEKO_OSS_BASE_URL__: string | undefined;

export function getUpdaterPublicKey(): string {
	return typeof __NEKO_UPDATER_PUBLIC_KEY__ === "string" && __NEKO_UPDATER_PUBLIC_KEY__.trim() !== ""
		? __NEKO_UPDATER_PUBLIC_KEY__.trim()
		: DEFAULT_UPDATER_PUBLIC_KEY;
}

export function getUpdaterOssBaseUrl(): string | null {
	if (typeof __NEKO_OSS_BASE_URL__ === "string" && __NEKO_OSS_BASE_URL__.trim() !== "") {
		return __NEKO_OSS_BASE_URL__.trim().replace(/\/+$/, "");
	}
	return null;
}
