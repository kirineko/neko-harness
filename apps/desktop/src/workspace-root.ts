import { mkdirSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { normalizeWorkspace } from "@neko-harness/core/workspace";

export const DEFAULT_DESKTOP_WORKSPACE_DIR_NAME = "neko_workspace";

/**
 * 解析桌面应用默认工作目录：
 * - 显式提供非空 `NEKO_DESKTOP_CWD` 时直接校验并返回，不隐式创建目录；
 * - 否则在用户主目录下确保 `neko_workspace` 存在后返回规范化真实路径；
 * - 若该路径被普通文件占位或无权创建，直接抛出明确错误，绝不回退到整个用户主目录。
 */
export function resolveDesktopWorkspaceRoot(
	options: { readonly env?: Readonly<Record<string, string | undefined>>; readonly homeDir?: string } = {},
): string {
	const env = options.env ?? process.env;
	const explicit = env.NEKO_DESKTOP_CWD?.trim();
	if (explicit) {
		return normalizeWorkspace(explicit);
	}
	const defaultDir = join(options.homeDir ?? homedir(), DEFAULT_DESKTOP_WORKSPACE_DIR_NAME);
	try {
		mkdirSync(defaultDir, { recursive: true });
	} catch (cause) {
		throw new Error(`Default desktop workspace is not available: ${defaultDir}`, { cause });
	}
	return normalizeWorkspace(defaultDir);
}
