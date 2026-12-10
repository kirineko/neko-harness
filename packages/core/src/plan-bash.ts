/**
 * Read-only bash allowlist for plan mode, backed by the shared POSIX shell tokenizer in `shell-parse.ts`.
 * It is a guardrail against a cooperative model's mistakes, not a sandbox.
 */

import { isReadOnlyShellCommand } from "./shell-parse.ts";

export function isSafeCommand(command: string): boolean {
	return isReadOnlyShellCommand(command, "plan");
}
