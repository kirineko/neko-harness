/**
 * 供 Web 服务与桌面主进程使用的轻量网关客户端、端口发现与子进程拉起入口：
 * 不引入 startGateway / @neko-harness/core 运行时与原生模块（如 sharp）。
 */
export {
	connectNekoGateway,
	connectNekoGatewayLink,
	type NekoGatewayAddress,
	type NekoGatewayClient,
} from "./client.ts";
export { assertGatewayIdentity } from "./client-session.ts";
export { createClientHost, type GatewayLink } from "./link.ts";
export { NekoMobileAdmin, readOrCreateMobileAdminToken } from "./mobile/admin.ts";
export { gatewayPortFilePath, readGatewayPortFile, removeGatewayPortFile } from "./port-file.ts";
export { gatewayCommand, stopGatewayProcess } from "./process.ts";
export { createUnixLink } from "./unix-link.ts";
export { createWsLink } from "./ws-listener.ts";
