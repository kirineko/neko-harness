#!/usr/bin/env node

import { silenceSqliteWarning } from "@neko-harness/core/runtime-warnings";

// 桌面端以 ELECTRON_RUN_AS_NODE=1 拉起网关；进入 Node 进程后立刻清除，避免泄漏到 bash/job/MCP 子进程。
delete process.env.ELECTRON_RUN_AS_NODE;

// Published gateway entry. Bundled dependencies load before any entry code, so the warning filter has to be
// installed here, ahead of the real entry.
silenceSqliteWarning();

// A computed specifier keeps the gateway bundle out of this launcher.
await import(new URL(process.env.NEKO_RELEASE_BUILD === "1" ? "./gateway-main.js" : "./main.ts", import.meta.url).href);
