import { MANUAL_TITLE_MAX_CHARS } from "@neko-harness/core/session-display";
import { getT, type Translate } from "./index.ts";

/**
 * Maps the English strings core sends (projection status, system rows, tool-card notes and `CODE:` errors) to the
 * current UI language at display time. Core and the gateway stay untouched; unmatched text comes back unchanged.
 * The templates are pinned by test/core-text.test.ts against packages/core/test/fixtures/core-ui-strings.json.
 */

type Rule = { pattern: RegExp; render: (t: Translate, match: RegExpExecArray) => string };

const TEXT_RULES: readonly Rule[] = [
	{ pattern: /^Thinking\.\.\.$/, render: (t) => t("core.status.thinking") },
	{ pattern: /^Running (.+)\.\.\.$/, render: (t, m) => t("core.status.running", { tool: m[1] ?? "" }) },
	{
		pattern: /^Retrying \(attempt (\d+)\)\.\.\.$/,
		render: (t, m) => t("core.status.retrying", { attempt: m[1] ?? "" }),
	},
	{ pattern: /^\[context compacted\]$/, render: (t) => t("core.row.compacted") },
	{ pattern: /^\[new context\]$/, render: (t) => t("core.row.newContext") },
	{ pattern: /^Not run: response interrupted\.$/, render: (t) => t("core.note.notRun") },
	{ pattern: /^Stopped\.$/, render: (t) => t("core.note.stopped") },
	{ pattern: /^Response truncated before completion\.$/, render: (t) => t("core.note.truncated") },
	{ pattern: /^Error: ([\s\S]*)$/, render: (t, m) => t("core.note.error", { message: m[1] ?? "" }) },
];

/** Status line, system row or tool-card note → current language; anything else is returned as is. */
export function localizeCoreText(text: string, t: Translate = getT()): string {
	for (const rule of TEXT_RULES) {
		const match = rule.pattern.exec(text);
		if (match) return rule.render(t, match);
	}
	return text;
}

const ERROR_RULES: Record<string, Rule> = {
	PROVIDER_DISABLED: {
		pattern: /^(.+?) is not enabled\./,
		render: (t, m) => t("core.error.providerDisabled", { provider: m[1] ?? "" }),
	},
	PROVIDER_KEY_REQUIRED: {
		pattern: /^(?:Configure an? (.+?) API key\b|Sign in or select an API key for (.+?) in \/login or Web settings\.$)/,
		render: (t, m) =>
			m[2]
				? t("core.error.providerLoginRequired", { provider: m[2] })
				: t("core.error.providerKeyRequired", { provider: m[1] ?? "" }),
	},
	PROVIDER_NOT_FOUND: {
		pattern: /^(.+?) (?:is no longer configured|(named by this subagent role does not exist))\./,
		render: (t, m) =>
			t(m[2] ? "core.error.roleModelNotFound" : "core.error.providerNotFound", { provider: m[1] ?? "" }),
	},
	PLAN_BUSY: { pattern: /^/, render: (t) => t("core.error.planBusy") },
	CONTINUE_BUSY: { pattern: /^/, render: (t) => t("core.error.continueBusy") },
	CONTINUE_UNAVAILABLE: { pattern: /^/, render: (t) => t("core.error.continueUnavailable") },
	WORKSPACE_UNKNOWN: { pattern: /^/, render: (t) => t("core.error.workspaceUnknown") },
	WORKSPACE_LAST: { pattern: /^/, render: (t) => t("core.error.workspaceLast") },
	WORKSPACE_BUSY: { pattern: /^/, render: (t) => t("core.error.workspaceBusy") },
	FORK_POINT_INVALID: { pattern: /^/, render: (t) => t("core.error.forkPointInvalid") },
	RENAME_INVALID: { pattern: /^/, render: (t) => t("core.error.renameInvalid", { max: MANUAL_TITLE_MAX_CHARS }) },
	GIT_NOT_REPO: { pattern: /^/, render: (t) => t("core.error.gitNotRepo") },
	GIT_UNAVAILABLE: { pattern: /^/, render: (t) => t("core.error.gitUnavailable") },
	GIT_INVALID_PATH: { pattern: /^/, render: (t) => t("core.error.gitInvalidPath") },
	GIT_CONFIRM_REQUIRED: { pattern: /^/, render: (t) => t("core.error.gitConfirmRequired") },
	GIT_EMPTY_MESSAGE: { pattern: /^/, render: (t) => t("core.error.gitEmptyMessage") },
	GIT_NOTHING_TO_COMMIT: { pattern: /^/, render: (t) => t("core.error.gitNothingToCommit") },
	GIT_NO_CHANGES: { pattern: /^/, render: (t) => t("core.error.gitNoChanges") },
	GIT_MODEL_UNAVAILABLE: { pattern: /^/, render: (t) => t("core.error.gitModelUnavailable") },
	GIT_TIMEOUT: { pattern: /^/, render: (t) => t("core.error.gitTimeout") },
	GIT_CANCELLED: { pattern: /^/, render: (t) => t("core.error.gitCancelled") },
	GIT_STALE_STATUS: { pattern: /^/, render: (t) => t("core.error.gitStaleStatus") },
	GIT_OUT_OF_SCOPE_STAGED: { pattern: /^/, render: (t) => t("core.error.gitOutOfScopeStaged") },
	GIT_OVERLAPPING_CHANGES: { pattern: /^/, render: (t) => t("core.error.gitOverlappingChanges") },
	GIT_COMMIT_FAILED: {
		pattern: /^([\s\S]*)$/,
		render: (t, m) => t("core.error.gitCommitFailed", { detail: m[1] ?? "" }),
	},
	WORKTREE_UNAVAILABLE: { pattern: /^/, render: (t) => t("core.error.worktreeUnavailable") },
	WORKTREE_UNBORN_REPO: { pattern: /^/, render: (t) => t("core.error.worktreeUnbornRepo") },
	WORKTREE_NOT_FOUND: { pattern: /^/, render: (t) => t("core.error.worktreeNotFound") },
	WORKTREE_DISCARDED: { pattern: /^/, render: (t) => t("core.error.worktreeDiscarded") },
	WORKTREE_BUSY: { pattern: /^/, render: (t) => t("core.error.worktreeBusy") },
	WORKTREE_UNMANAGED: { pattern: /^/, render: (t) => t("core.error.worktreeUnmanaged") },
	WORKTREE_CONFIRM_REQUIRED: { pattern: /^/, render: (t) => t("core.error.worktreeConfirmRequired") },
	WORKTREE_BRANCH_CHANGED: { pattern: /^/, render: (t) => t("core.error.worktreeBranchChanged") },
	WORKTREE_CONFLICT: { pattern: /^/, render: (t) => t("core.error.worktreeConflict") },
	WORKTREE_PLAN_BLOCKED: { pattern: /^/, render: (t) => t("core.error.worktreePlanBlocked") },
	WORKTREE_FAILED: {
		pattern: /^([\s\S]*)$/,
		render: (t, m) => t("core.error.worktreeFailed", { detail: m[1] ?? "" }),
	},
	CUA_UNSUPPORTED_PLATFORM: { pattern: /^/, render: (t) => t("core.error.cuaUnsupportedPlatform") },
	CUA_CHECKING_DRIVER: { pattern: /^/, render: (t) => t("core.error.cuaCheckingDriver") },
	CUA_DRIVER_NOT_INSTALLED: { pattern: /^/, render: (t) => t("core.error.cuaDriverNotInstalled") },
	CUA_DRIVER_PATH_MISSING: {
		pattern: /^Configured computerUse\.driverPath does not exist: ([\s\S]*)$/,
		render: (t, m) => t("core.error.cuaDriverPathMissing", { path: m[1] ?? "" }),
	},
	CUA_MAC_APP_BUNDLE_MISSING: { pattern: /^/, render: (t) => t("core.error.cuaMacAppBundleMissing") },
	CUA_DRIVER_VERSION_UNKNOWN: {
		pattern: /^Unable to determine cua-driver version \(([\s\S]*)\)\.$/,
		render: (t, m) => t("core.error.cuaDriverVersionUnknown", { detail: m[1] ?? "" }),
	},
	CUA_DRIVER_OUTDATED: {
		pattern: /^Detected cua-driver ([^;]+); minimum required version is (.+)\.$/,
		render: (t, m) => t("core.error.cuaDriverOutdated", { version: m[1] ?? "", min: m[2] ?? "" }),
	},
	CUA_MAC_PERMISSIONS_MISSING: {
		pattern: /^Missing macOS system permissions for CuaDriver\.app: ([^.]+)\.$/,
		render: (t, m) => t("core.error.cuaMacPermissionsMissing", { missing: m[1] ?? "" }),
	},
	CUA_WIN_DESKTOP_UNAVAILABLE: { pattern: /^/, render: (t) => t("core.error.cuaWinDesktopUnavailable") },
	CUA_WIN_DOCTOR_FAILED: {
		pattern: /^([\s\S]*)$/,
		render: (t, m) => t("core.error.cuaWinDoctorFailed", { detail: m[1] ?? "" }),
	},
	CUA_BOUNDARY_FAILED: {
		pattern: /^([\s\S]*)$/,
		render: (t, m) => t("core.error.cuaBoundaryFailed", { detail: m[1] ?? "" }),
	},
	CUA_INSTALL_DOWNLOAD_FAILED: {
		pattern: /^([\s\S]*)$/,
		render: (t, m) => t("core.error.cuaInstallDownloadFailed", { detail: m[1] ?? "" }),
	},
	CUA_INSTALL_FAILED: {
		pattern: /^([\s\S]*)$/,
		render: (t, m) => t("core.error.cuaInstallFailed", { detail: m[1] ?? "" }),
	},
};

const CODE_PREFIX = /^([A-Z][A-Z_]+): ([\s\S]*)$/;

/** `CODE: English text` errors → current language, keyed by the code; unknown codes or unparsable text stay as is. */
export function localizeCoreError(message: string, t: Translate = getT()): string {
	const prefix = CODE_PREFIX.exec(message);
	const rule = prefix?.[1] !== undefined ? ERROR_RULES[prefix[1]] : undefined;
	if (!prefix || !rule) return message;
	const match = rule.pattern.exec(prefix[2] ?? "");
	return match ? rule.render(t, match) : message;
}
