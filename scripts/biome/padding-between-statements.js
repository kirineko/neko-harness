// 相邻顶层语句和类成员之间必须有空行。Biome 的 JS 插件 API 不能改写空白,所以这里只报告;
// 自动补空行由 scripts/pad-blank-lines.ts 读取本规则的诊断位置完成。
import { ast, defineRule, registerDiagnostic } from "@biomejs/runtime/plugin";

// 空的装饰器列表等节点不含 token,所以要继续向后找。
function firstToken(node) {
	for (const element of node.childrenWithTokens()) {
		if (typeof element.childrenWithTokens !== "function") return element;
		const token = firstToken(element);
		if (token !== undefined) return token;
	}
	return undefined;
}

// 第一条注释之前的换行数不少于 2,即语句(含其前导注释)之前已有空行。
function hasBlankLineBefore(token) {
	let newlines = 0;
	for (const piece of token.leadingTrivia()) {
		if (piece.isComment()) break;
		if (piece.kind === "newline") newlines += piece.text.split("\n").length - 1;
	}
	return newlines >= 2;
}

const isSingleLine = (node) => !node.text.includes("\n");

function hasLeadingComment(token) {
	return token.leadingTrivia().some((piece) => piece.isComment());
}

// 相邻时无需空行的紧凑族:import、转发导出、变量声明、类型别名。
function family(node) {
	if (node.kind === "JS_IMPORT") return "import";
	const head = node.text;
	if (/^export\s+(type\s+)?[{*]/.test(head)) return "reexport";
	if (/^(export\s+)?(declare\s+)?(const|let|var)\s/.test(head)) return "var";
	if (/^(export\s+)?(declare\s+)?type\s/.test(head)) return "type";
	return undefined;
}

function check(list, allowCompact) {
	let prev;
	for (const node of list.children()) {
		const token = firstToken(node);
		if (prev !== undefined && token !== undefined && !hasBlankLineBefore(token) && !allowCompact(prev, node, token)) {
			// 前导注释属于该声明,空行要加在注释之前,所以诊断落在第一条注释上。
			const anchor = token.leadingComments()[0] ?? token;
			registerDiagnostic(anchor, "warning", "Add a blank line between this declaration and the previous one.");
		}
		prev = node;
	}
}

const compactItems = (prev, node, token) => {
	const kind = family(prev);
	if (kind === undefined || kind !== family(node)) return false;
	if (kind === "import" || kind === "reexport") return true;
	return isSingleLine(prev) && isSingleLine(node) && !hasLeadingComment(token);
};

const compactMembers = (prev, node, token) => isSingleLine(prev) && isSingleLine(node) && !hasLeadingComment(token);

export const paddingBetweenStatements = defineRule({
	query: ast("JS_MODULE_ITEM_LIST"),
	run: (list) => check(list, compactItems),
});

export const paddingBetweenClassMembers = defineRule({
	query: ast("JS_CLASS_MEMBER_LIST"),
	run: (list) => check(list, compactMembers),
});
