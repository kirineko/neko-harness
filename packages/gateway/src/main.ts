// neko 网关独立入口（供后续 `neko serve` 接入）：
//   node --conditions=neko-source packages/gateway/src/main.ts [选项]
// 选项优先级：CLI flag > neko.config.json（向上查找，兜底 ~/.neko/） > 内置默认。
import { followSystemPlan, installNetworkDispatcher } from "@neko-harness/core/network-dispatcher";
import { GATEWAY_USAGE, parseGatewayArgs } from "./cli-args.ts";
import { startGateway } from "./gateway.ts";
import { installShutdown } from "./shutdown.ts";

// 桌面端经 ELECTRON_RUN_AS_NODE=1 拉起网关；无论从 bin.ts 还是 main.ts 进入均立即移除，避免泄漏至子进程。
delete process.env.ELECTRON_RUN_AS_NODE;

const argv = process.argv.slice(2);

if (argv.includes("-h") || argv.includes("--help")) {
	console.log(GATEWAY_USAGE);
	process.exit(0);
}

const shutdown = installShutdown({
	log: (message) => console.log(message),
	exit: (code) => process.exit(code),
});

const options = parseGatewayArgs(argv);

// Only the process entry changes the process-wide dispatcher (embedded and test gateways must not). The runtime swaps
// in the saved proxy settings as soon as it has read them; until then requests follow the environment and the system.
installNetworkDispatcher(await followSystemPlan());

const gateway = await startGateway({
	...options,
	onFatalMaintenance: () => {
		if (!shutdown.signal.aborted) shutdown.trigger("存储维护失败，网关无法继续运行");
	},
	onError: (error) => console.error("gateway error:", error.message),
});

console.log(`neko gateway 已启动（serverId: ${gateway.serverId}）`);

if (gateway.socketPath !== undefined) console.log(`  Unix socket: ${gateway.socketPath}`);

if (gateway.wsUrl !== undefined) console.log(`  WebSocket:   ${gateway.wsUrl}`);

console.log("按 Ctrl+C 停止。");

shutdown.setCleanup(() => gateway.close());

if (options.stopOnStdin === true) {
	// 拉起方持有 stdin 管道；其关闭（正常停止或拉起方崩溃）即关停信号。需 resume 才能观察到 EOF。
	let triggered = false;
	const onStdinEnd = (): void => {
		// end 与 close 会先后触发；只算一次，否则 trigger 会把第二次当作重复信号强退。
		if (triggered) return;
		triggered = true;
		shutdown.trigger("stdin 已关闭");
	};
	process.stdin.once("end", onStdinEnd);
	process.stdin.once("close", onStdinEnd);
	process.stdin.resume();
}
