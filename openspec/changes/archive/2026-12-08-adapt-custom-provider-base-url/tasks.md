# Tasks

## 1. Core 纯函数与单元测试

- [x] 1.1 在 `packages/core/src/custom-providers.ts` 实现并导出 `customProviderBaseUrlPlaceholder`、`adaptCustomProviderBaseUrlForApi` 与 `previewCustomProviderEndpoint`，覆盖 4 种协议的占位提示、云端预设默认地址互切、本地/自定义主机标准后缀（空/`/v1`/`/v1beta`）适配、自定义子路径保护与最终请求端点拼接，并通过 `pnpm exec tsc -p packages/core --noEmit` 类型检查
- [x] 1.2 在 `packages/core/test/custom-providers.test.ts` 补充单元测试覆盖空字符串、非法/含 query 地址、云端默认地址互切、本地 `http://127.0.0.1:1234/v1` 跨 4 种协议切换、自定义子路径 `/api/paas/v4` 保留以及 4 种协议请求端点预览，并验证 `pnpm test packages/core/test/custom-providers.test.ts` 通过

## 2. Web 表单联动与 i18n

- [x] 2.1 在 `packages/web/src/client/lib/i18n/zh.ts` 与 `packages/web/src/client/lib/i18n/en.ts` 添加请求端点预览标签文案（如 `customProviders.endpointPreview`），并验证 `pnpm test packages/web/test/i18n-dictionary.test.ts packages/web/test/i18n-no-hardcoded.test.ts` 通过
- [x] 2.2 在 `packages/web/src/client/components/custom-providers-panel.tsx` 的 `CustomProviderModal` 接入动态 `placeholder`、切换 API 协议时的 `adaptCustomProviderBaseUrlForApi` 联动、偏离预设时取消 `activePreset` 高亮以及合法地址下的单行请求端点预览（错误时隐藏），并在 `packages/web/test/custom-providers-ui.test.tsx` 补充 LM Studio 跨协议切换、云端预设切换与自定义子路径保留的交互测试，验证 `pnpm test packages/web/test/custom-providers-ui.test.tsx` 通过

## 3. 构建与综合验证

- [x] 3.1 运行 `pnpm build`、`pnpm check` 与 `pnpm test packages/core/test/custom-providers.test.ts packages/web/test/custom-providers-ui.test.tsx packages/web/test/i18n-dictionary.test.ts packages/web/test/i18n-no-hardcoded.test.ts`，确认全量构建、格式/类型检查与新增测试零错误通过

## Workflow follow-up

- 验收完成后通过 `/openspec-archive-change` 将增量规格同步至主规格并归档变更。
