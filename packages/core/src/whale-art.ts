/**
 * 同源像素小鲸鱼数据：Web 欢迎页、TUI 启动横幅与桌面端应用图标共用同一组矩阵与标准浅色色板。
 */

/** 28x21 主精灵矩阵（Web 欢迎页与桌面端 >=32px 图标使用）。 */
export const WHALE_GRID = [
	".......MM...MM..............",
	"........M...M.....KK........",
	"..........M.......KBK....KK.",
	"..................KBBK..KBBK",
	".....KKKKKKKK.....KBBBK.KBBK",
	"...KKBBBBBBBBKK....KBBBKBBK.",
	"..KBBHHHBBBBBBBK....KBBBBK..",
	".KBBHHBBBBBBBBBBK...KBBBK...",
	".KBBHBBBBBBBBBBBBK.KBBBBK...",
	"KBBBBBBBBBBBBBBBBBKBBBBK....",
	"KBBBBBBBBBBBBBBBBBBBBBBK....",
	"KBBBBBEBBBBBEBBBBBBBBBK.....",
	"KBBBBBEBBBBBEBBBBBBBBBK.....",
	"KBBPPBBBBBBBBBPPBBBBBBK.....",
	"KBBBBWWWWWWWWWBBBBKBBBK.....",
	"KBBBWWWWWWWWWWWBBBBKBBBK....",
	".KBWWWWWWWWWWWWWBBBBKBBBK...",
	".KBWWWWWWWWWWWWWBBBBBKBBBK..",
	"..KSSSSSSSSSSSSSBBBBBBBBBK..",
	"...KSSSSSSSSSSSSKBBBBBBBBK..",
	"....KKKKKKKKKKKK.KKKKKKKK...",
] as const;

/** 24x16 紧凑精灵矩阵（TUI 欢迎横幅与桌面端 16px/24px 小尺寸图标使用）。 */
export const WHALE_SPRITE = [
	"......MM...MM...........",
	".......M...M...KK.......",
	"....KKKKKK.....KBK...KK.",
	"..KKBBBBBBKK...KBBK.KBBK",
	".KBBHHBBBBBBK...KBBKBBK.",
	".KBHBBBBBBBBBK...KBBBK..",
	"KBBBBBBBBBBBBBK..KBBK...",
	"KBBBBBBBBBBBBBBKKBBBK...",
	"KBBBBEBBBBBEBBBBBBBK....",
	"KBBBBEBBBBBEBBBBBBBK....",
	"KBBPPBBBBBBBPPBBBBBK....",
	"KBBBBWWWWWWWBBBBKBBBK...",
	".KBWWWWWWWWWWWBBBKBBBK..",
	"..KSSSSSSSSSSSKBBBBBBK..",
	"...KKKKKKKKKKK.KKKKKK...",
	"........................",
] as const;

export type WhalePixelCode = "K" | "E" | "B" | "H" | "M" | "W" | "S" | "P";

/** 标准浅色小鲸鱼色板（与 Web styles.css / Favicon 保持一致）。 */
export const WHALE_PALETTE: Readonly<Record<WhalePixelCode, string>> = {
	K: "#12265e",
	E: "#0b1942",
	B: "#356bf6",
	H: "#82b4ff",
	M: "#7cc8ff",
	W: "#ffffff",
	S: "#bce4ff",
	P: "#ff9bb3",
};
