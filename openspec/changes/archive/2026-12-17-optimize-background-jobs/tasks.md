# Tasks

## 1. Core Data, Bounded Disk Logs & Output Buffer

- [x] 1.1 Update `packages/core/src/jobs.ts` with `JOB_LIMITS.logFileBytes` (4 MiB), `handoff?: boolean` on `JobRecord`, `resolveJobCwd(rawCwd, baseCwd)` helper, and cached UTF-8 encoding in `OutputBuffer.read()`, then verify via `pnpm test packages/core/test/jobs.test.ts`
- [x] 1.2 Create `packages/core/src/job-logs.ts` implementing `JobLogStore` (per-session bounded append/lazy-trim log file under `<logDir>/<conversationId>/<jobId>.log`, pattern/tail line search, per-job delete and per-session cleanup, graceful fallback on I/O errors) and add unit tests in `packages/core/test/job-logs.test.ts`, verifying via `pnpm test packages/core/test/job-logs.test.ts`

## 2. Core Job Engine, Approvals, Subagent Handoff & Prompt Rules

- [x] 2.1 Update `packages/core/src/job-engine.ts` for `job start` optional `cwd`, `waitSeconds`, and coder `handoff` (with full parameter schema descriptions for `roundId`, `jobId`, `handoff`, etc.), directory existence validation, and `maxRunning` error listing active jobs; verify via `pnpm test packages/core/test/job-engine.test.ts`
- [x] 2.2 Update `packages/core/src/job-engine.ts` for `job output` semantic waiting (`waitFor` regex/text match, `waitExit`), line filtering (`pattern`, `tailLines`, reading from `JobLogStore` when available), `stop()` 10s timeout warning, `readOutput()` long-poll `wait` support, and `restart()` for terminal/`lost` jobs; verify via `pnpm test packages/core/test/job-engine.test.ts`
- [x] 2.3 Update `packages/core/src/job-engine.ts` and `packages/core/src/input.ts` / `packages/core/src/job-summary.ts` to fix coder `job-reporter` active-round step-gap delivery (no silent drop while round is active) and add configurable main-session short-window report coalescing (backward-compatible single-job `jobReport` + optional `items` for multi-job batches), verifying via `pnpm test packages/core/test/job-report.test.ts packages/core/test/job-engine.test.ts`
- [x] 2.4 Update `packages/core/src/subagents.ts` and `packages/core/src/runtime.ts` to pass `logDir` to `JobManager`, clean session logs on `archiveConversation`, expose `jobOutput(..., waitMs)` & `restartJob(jobId)` on session handles, and update subagent round cleanup (`finishRound`) so `handoff: true` jobs transfer to parent on normal completion while failed/aborted rounds still stop all jobs; verify via `pnpm test packages/core/test/subagent-job-codemode.test.ts packages/core/test/job-engine.test.ts`
- [x] 2.5 Update `packages/core/src/tool-approvals.ts` to use `resolveJobCwd` for `job start` approval preview, workspace risk check, and `canonicalDigest`, and add/update approval tests in `packages/core/test/tool-approvals.test.ts`; verify via `pnpm test packages/core/test/tool-approvals.test.ts`
- [x] 2.6 Update `packages/core/src/prompt/prompt.ts` (`TOOL_GUIDELINES.job` and coder role rules) and `docs/dev/tools.md` to document new `job` parameters, bounded disk logs, and coder `handoff`, updating prompt/profile tests and verifying via `pnpm test packages/core/test/prompt.test.ts packages/core/test/subagent-profiles.test.ts`

## 3. Gateway Contract, Host & Client Session

- [x] 3.1 Update `packages/gateway/src/contract.ts`, `packages/gateway/src/session-host.ts`, and `packages/gateway/src/client-session.ts` to add optional `waitMs` to `jobOutput` and optional `jobRestart` RPC (with backward-compatible capability/fallback handling in `jobsClient`), and update `packages/gateway/test/jobs.test.ts` & `packages/gateway/test/jobs-e2e.test.ts`; verify via `pnpm test packages/gateway/test/jobs.test.ts packages/gateway/test/jobs-e2e.test.ts`

## 4. Web & TUI Clients

- [x] 4.1 Update `packages/web/src/client/lib/gateway.ts`, `packages/web/src/client/lib/bootstrap.ts`, `packages/web/src/client/components/job-panel.tsx`, `packages/web/src/client/components/job-report-card.tsx`, `packages/web/src/client/components/subagent-panel.tsx`, and `packages/web/src/client/lib/i18n/{zh,en}.ts`: switch to long-polling (`waitMs`) with exponential-backoff auto-retry + manual retry button, fix `SubagentPanel` `JobRow` to use incremental `since` + `JobTail`, add `roundId` badge, one-click `takeover`, copy output, local filter input, terminal/`lost` restart button, and coalesced multi-job report card rendering; add/update Web tests and verify via `pnpm test packages/web/test/job-output.test.ts` and new/updated panel tests
- [x] 4.2 Update `packages/tui/src/jobs-ui.ts` and `packages/tui/src/i18n/{zh,en}.ts` to use long-polling (`waitMs`) with backoff auto-retry + manual retry key and terminal/`lost` restart confirmation (`R`), and update `packages/tui/test/jobs-ui.test.ts`; verify via `pnpm test packages/tui/test/jobs-ui.test.ts`

## 5. Cross-Package Integration Verification

- [x] 5.1 Run `pnpm build && pnpm check` across the monorepo and fix any type, formatting (`pnpm pad --write`), or lint issues
- [x] 5.2 Run targeted test suites across `packages/core`, `packages/gateway`, `packages/web`, and `packages/tui` covering all modified job specs and confirm zero failures

## Workflow follow-up

- After implementation and review complete, sync delta specs to `openspec/specs/` and archive `optimize-background-jobs`.
