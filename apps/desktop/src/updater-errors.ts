import type { DesktopUpdateErrorCode } from "@neko-harness/core/application-version";

/** 带错误码的桌面更新错误；消息只作英文技术细节，用户可见文案由前端按错误码翻译。 */
export class DesktopUpdateError extends Error {
	readonly code: DesktopUpdateErrorCode;

	constructor(code: DesktopUpdateErrorCode, message: string, options?: { cause?: unknown }) {
		super(message, options);
		this.name = "DesktopUpdateError";
		this.code = code;
	}
}
