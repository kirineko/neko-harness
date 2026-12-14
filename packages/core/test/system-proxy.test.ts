import { expect, it } from "vitest";
import { type ExecText, parseScutilProxy, parseWindowsProxy, readSystemProxy } from "../src/system-proxy.ts";

// Real `scutil --proxy` output from a macOS machine with a local HTTP/HTTPS proxy switched on.
const MAC_HTTP_AND_HTTPS = `<dictionary> {
  ExceptionsList : <array> {
    0 : captive.apple.com
    1 : 192.168.1.1.dns
    2 : localhost
    3 : 10.0.0.0/8
    4 : *.local
    5 : 172.16.0.0/12
    6 : 198.18.0.0/15
    7 : 192.168.0.0/16
  }
  ExcludeSimpleHostnames : 1
  FTPPassive : 1
  HTTPEnable : 1
  HTTPPort : 1082
  HTTPProxy : 127.0.0.1
  HTTPSEnable : 1
  HTTPSPort : 1082
  HTTPSProxy : 127.0.0.1
  ProxyAutoConfigEnable : 0
  ProxyAutoDiscoveryEnable : 0
  SOCKSEnable : 0
}
`;

const MAC_NONE = `<dictionary> {
  ExcludeSimpleHostnames : 1
  FTPPassive : 1
  HTTPEnable : 0
  HTTPSEnable : 0
  ProxyAutoConfigEnable : 0
  SOCKSEnable : 0
}
`;

const macOnly = (fields: string) => `<dictionary> {
  ExceptionsList : <array> {
    0 : *.local
  }
${fields}
}
`;

it("parses macOS HTTP and HTTPS proxies with their exceptions", () => {
	const info = parseScutilProxy(MAC_HTTP_AND_HTTPS);
	expect(info.http).toBe("http://127.0.0.1:1082");
	expect(info.https).toBe("http://127.0.0.1:1082");
	expect(info.unsupported).toBeUndefined();
	expect(info.bypass).toEqual([
		"captive.apple.com",
		"192.168.1.1.dns",
		"localhost",
		"10.0.0.0/8",
		"*.local",
		"172.16.0.0/12",
		"198.18.0.0/15",
		"192.168.0.0/16",
		"<local>",
	]);
});

it("reports no proxy on macOS when nothing is enabled", () => {
	expect(parseScutilProxy(MAC_NONE)).toEqual({ bypass: ["<local>"] });
	expect(parseScutilProxy("")).toEqual({ bypass: [] });
});

it("marks a macOS machine with only SOCKS as unsupported", () => {
	const info = parseScutilProxy(macOnly("  SOCKSEnable : 1\n  SOCKSPort : 1080\n  SOCKSProxy : 127.0.0.1"));
	expect(info).toEqual({ bypass: ["*.local"], unsupported: "socks" });
});

it("marks macOS automatic configuration as PAC", () => {
	expect(
		parseScutilProxy(macOnly("  ProxyAutoConfigEnable : 1\n  ProxyAutoConfigURLString : http://x/pac")).unsupported,
	).toBe("pac");
	expect(parseScutilProxy(macOnly("  ProxyAutoDiscoveryEnable : 1")).unsupported).toBe("pac");
});

it("uses the HTTP proxy and stays quiet when SOCKS is on as well", () => {
	const info = parseScutilProxy(
		macOnly(
			"  HTTPEnable : 1\n  HTTPPort : 8080\n  HTTPProxy : proxy.example\n  SOCKSEnable : 1\n  SOCKSProxy : 127.0.0.1",
		),
	);
	expect(info.http).toBe("http://proxy.example:8080");
	expect(info.https).toBeUndefined();
	expect(info.unsupported).toBeUndefined();
});

it("falls back to the default port and brackets IPv6 hosts", () => {
	const info = parseScutilProxy(macOnly("  HTTPSEnable : 1\n  HTTPSProxy : ::1"));
	expect(info.https).toBe("http://[::1]:443");
	const badPort = parseScutilProxy(macOnly("  HTTPEnable : 1\n  HTTPProxy : 127.0.0.1\n  HTTPPort : 99999"));
	expect(badPort.http).toBe("http://127.0.0.1:80");
});

it("ignores nested __SCOPED__ dictionaries in macOS scutil output", () => {
	const scoped = `<dictionary> {
  ExceptionsList : <array> {
    0 : *.local
  }
  HTTPEnable : 1
  HTTPPort : 7890
  HTTPProxy : 127.0.0.1
  __SCOPED__ : <dictionary> {
    utun4 : <dictionary> {
      ExceptionsList : <array> {
        0 : scoped-only.example
      }
      HTTPEnable : 0
      HTTPProxy : 10.0.0.99
      HTTPPort : 9999
      SOCKSEnable : 1
    }
  }
  HTTPSEnable : 1
  HTTPSPort : 7890
  HTTPSProxy : 127.0.0.1
}
`;
	const info = parseScutilProxy(scoped);
	expect(info).toEqual({
		http: "http://127.0.0.1:7890",
		https: "http://127.0.0.1:7890",
		bypass: ["*.local"],
	});

	const topDisabledWithScopedEnabled = `<dictionary> {
  HTTPEnable : 0
  HTTPSEnable : 0
  __SCOPED__ : <dictionary> {
    en0 : <dictionary> {
      HTTPEnable : 1
      HTTPProxy : 127.0.0.1
      HTTPPort : 8080
    }
  }
}
`;
	expect(parseScutilProxy(topDisabledWithScopedEnabled)).toEqual({ bypass: [] });
});

// Layout of `reg query "HKCU\...\Internet Settings"`; verified against Microsoft's documented value names,
// not yet against a real Windows machine (see tasks 2.2).
const winKey = "HKEY_CURRENT_USER\\Software\\Microsoft\\Windows\\CurrentVersion\\Internet Settings";
const win = (...lines: string[]) => `\r\n${winKey}\r\n${lines.map((line) => `    ${line}`).join("\r\n")}\r\n\r\n`;

it("parses a single Windows proxy server for every protocol", () => {
	const info = parseWindowsProxy(
		win(
			"ProxyEnable    REG_DWORD    0x1",
			"ProxyServer    REG_SZ    127.0.0.1:7890",
			"ProxyOverride    REG_SZ    localhost;127.*;10.*;192.168.*;*.corp.example;<local>",
		),
	);
	expect(info.http).toBe("http://127.0.0.1:7890");
	expect(info.https).toBe("http://127.0.0.1:7890");
	expect(info.bypass).toEqual([
		"localhost",
		"127.0.0.0/8",
		"10.0.0.0/8",
		"192.168.0.0/16",
		"*.corp.example",
		"<local>",
	]);
});

it("parses per-protocol Windows proxy servers", () => {
	const info = parseWindowsProxy(
		win(
			"ProxyEnable    REG_DWORD    0x1",
			"ProxyServer    REG_SZ    http=a.example:1;https=b.example:2;ftp=c.example:3;socks=d.example:4",
		),
	);
	expect(info).toEqual({ http: "http://a.example:1", https: "http://b.example:2", bypass: [] });
});

it("ignores a disabled Windows proxy and reports SOCKS-only or PAC", () => {
	expect(parseWindowsProxy(win("ProxyEnable    REG_DWORD    0x0", "ProxyServer    REG_SZ    127.0.0.1:7890"))).toEqual({
		bypass: [],
	});
	expect(
		parseWindowsProxy(win("ProxyEnable    REG_DWORD    0x1", "ProxyServer    REG_SZ    socks=127.0.0.1:1080"))
			.unsupported,
	).toBe("socks");
	expect(
		parseWindowsProxy(win("ProxyEnable    REG_DWORD    0x1", "ProxyServer    REG_SZ    socks5://127.0.0.1:1080"))
			.unsupported,
	).toBe("socks");
	expect(
		parseWindowsProxy(win("ProxyEnable    REG_DWORD    0x1", "ProxyServer    REG_SZ    http=socks5://127.0.0.1:1080"))
			.unsupported,
	).toBe("socks");
	expect(parseWindowsProxy(win("AutoConfigURL    REG_SZ    http://wpad.corp/proxy.pac")).unsupported).toBe("pac");
	expect(parseWindowsProxy("")).toEqual({ bypass: [] });
});

it("reads through the platform's command and never throws", async () => {
	const calls: { file: string; args: readonly string[]; timeout: number }[] = [];
	const exec: ExecText = async (file, args, timeout) => {
		calls.push({ file, args, timeout });
		return MAC_HTTP_AND_HTTPS;
	};
	const mac = await readSystemProxy({ platform: "darwin", exec });
	expect(mac?.http).toBe("http://127.0.0.1:1082");
	expect(calls).toEqual([{ file: "/usr/sbin/scutil", args: ["--proxy"], timeout: 3000 }]);

	const windows = await readSystemProxy({
		platform: "win32",
		env: { SystemRoot: "C:\\Windows" },
		exec: async (file, args) => {
			calls.push({ file, args, timeout: 0 });
			return win("ProxyEnable    REG_DWORD    0x1", "ProxyServer    REG_SZ    p.example:1");
		},
	});
	expect(windows?.http).toBe("http://p.example:1");
	expect(calls[1]?.file).toBe("C:\\Windows\\System32\\reg.exe");
	expect(calls[1]?.args).toEqual(["query", "HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Internet Settings"]);

	expect(await readSystemProxy({ platform: "linux", exec })).toBeNull();
	expect(calls).toHaveLength(2);

	const failing: ExecText = async () => {
		throw new Error("spawn failed");
	};
	expect(await readSystemProxy({ platform: "darwin", exec: failing })).toBeNull();
	expect(await readSystemProxy({ platform: "win32", exec: failing })).toBeNull();
});

it("returns null when the command hangs past the timeout", async () => {
	const exec: ExecText = (_file, _args, timeout) =>
		new Promise((_resolve, reject) => setTimeout(() => reject(new Error("timeout")), timeout));
	expect(await readSystemProxy({ platform: "darwin", exec, timeoutMs: 20 })).toBeNull();
});
