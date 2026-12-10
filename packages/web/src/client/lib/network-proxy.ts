import {
	type NetworkProxyInputProblem,
	type NetworkProxyPassword,
	validateCustomInput,
} from "@neko-harness/core/network-proxy-mode";
import type { NekoNetworkProxyInput, NekoNetworkProxyState } from "./contract.ts";

type WireCustom = NonNullable<NekoNetworkProxyInput["custom"]>;

/** What the custom form holds. The password is only ever what the user typed; saved passwords are never filled in. */
export type NetworkForm = {
	url: string;
	username: string;
	password: string;
	/** Remove the saved password on the next save (ignored when a new password is typed). */
	clearPassword: boolean;
	/** One entry per line; commas and spaces separate entries too. */
	bypass: string;
};

export type NetworkFormField = "url" | "username" | "password" | "bypass";

export type NetworkFormProblem = { field: NetworkFormField; problem: NetworkProxyInputProblem };

export function formFromState(custom: NekoNetworkProxyState["custom"]): NetworkForm {
	return {
		url: custom?.url ?? "",
		username: custom?.username ?? "",
		password: "",
		clearPassword: false,
		bypass: (custom?.bypass ?? []).join("\n"),
	};
}

export function passwordChange(form: NetworkForm, hasSavedPassword: boolean): NetworkProxyPassword {
	if (form.password !== "") return { kind: "set", value: form.password };
	if (form.clearPassword && hasSavedPassword) return { kind: "clear" };
	return { kind: "keep" };
}

function fieldOf(problem: NetworkProxyInputProblem): NetworkFormField {
	switch (problem.code) {
		case "url":
		case "custom-required":
			return "url";
		case "username":
			return "username";
		case "password":
			return "password";
		case "bypass":
		case "bypass-count":
			return "bypass";
	}
}

/**
 * Validates the form with the same rules the gateway applies. `form` is the cleaned-up form to show after a
 * successful save (normalized address and entries, password emptied).
 */
export function buildCustomInput(
	form: NetworkForm,
	hasSavedPassword: boolean,
): { ok: true; input: WireCustom; form: NetworkForm } | { ok: false; problem: NetworkFormProblem } {
	const tokens = form.bypass.split(/[\s,]+/).filter((token) => token !== "");
	const password = passwordChange(form, hasSavedPassword);
	const candidate = {
		url: form.url,
		...(form.username.trim() === "" ? {} : { username: form.username }),
		password,
		bypass: tokens,
	};
	const checked = validateCustomInput(candidate);
	if (!checked.ok) return { ok: false, problem: { field: fieldOf(checked.problem), problem: checked.problem } };
	const { url, username, bypass } = checked.value;
	return {
		ok: true,
		input: {
			url: url.url,
			...(username === undefined ? {} : { username }),
			password,
			bypass: [...bypass],
		},
		form: { url: url.url, username: username ?? "", password: "", clearPassword: false, bypass: bypass.join("\n") },
	};
}
