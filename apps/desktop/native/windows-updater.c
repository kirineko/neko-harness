/*
 * neko-updater.exe -- Native Win32 GUI-subsystem atomic directory swapper.
 *
 * Compiled with /SUBSYSTEM:WINDOWS (/MT) on Windows x64 and ARM64 so Windows
 * never allocates a console / Windows Terminal window. Inputs arrive via
 * UTF-16 environment variables (NEKO_SWAP_*) to avoid OEM codepage and quoting
 * issues with non-ASCII install paths.
 */

#define UNICODE
#define _UNICODE
#define WIN32_LEAN_AND_MEAN

#include <windows.h>
#include <stdlib.h>
#include <wchar.h>

#define NEKO_PATH_CAP 4096

static wchar_t g_pid_buf[64];
static wchar_t g_install_dir[NEKO_PATH_CAP];
static wchar_t g_staging_dir[NEKO_PATH_CAP];
static wchar_t g_backup_dir[NEKO_PATH_CAP];
static wchar_t g_exe_path[NEKO_PATH_CAP];
static wchar_t g_version_buf[128];
static wchar_t g_cmdline_buf[NEKO_PATH_CAP + 4];
static wchar_t g_msg_buf[NEKO_PATH_CAP + 512];

static BOOL read_env_var(const wchar_t *name, wchar_t *out, DWORD cap) {
	DWORD len = GetEnvironmentVariableW(name, out, cap);
	return len > 0 && len < cap;
}

static void strip_trailing_slashes(wchar_t *path) {
	size_t len = wcslen(path);
	while (len > 3 && (path[len - 1] == L'\\' || path[len - 1] == L'/')) {
		path[len - 1] = L'\0';
		len--;
	}
}

static void clear_swap_env(void) {
	SetEnvironmentVariableW(L"NEKO_SWAP_PID", NULL);
	SetEnvironmentVariableW(L"NEKO_SWAP_INSTALL_DIR", NULL);
	SetEnvironmentVariableW(L"NEKO_SWAP_STAGING_DIR", NULL);
	SetEnvironmentVariableW(L"NEKO_SWAP_BACKUP_DIR", NULL);
	SetEnvironmentVariableW(L"NEKO_SWAP_EXE", NULL);
	SetEnvironmentVariableW(L"NEKO_SWAP_VERSION", NULL);
}

static void launch_exe(const wchar_t *exe_path, const wchar_t *working_dir) {
	if (exe_path == NULL || exe_path[0] == L'\0') {
		return;
	}
	size_t len = wcslen(exe_path);
	if (len + 3 >= NEKO_PATH_CAP + 4) {
		return;
	}
	g_cmdline_buf[0] = L'"';
	wmemcpy(g_cmdline_buf + 1, exe_path, len);
	g_cmdline_buf[len + 1] = L'"';
	g_cmdline_buf[len + 2] = L'\0';

	const wchar_t *cwd = (working_dir != NULL && working_dir[0] != L'\0') ? working_dir : NULL;

	STARTUPINFOW si;
	PROCESS_INFORMATION pi;
	ZeroMemory(&si, sizeof(si));
	ZeroMemory(&pi, sizeof(pi));
	si.cb = sizeof(si);

	if (CreateProcessW(exe_path, g_cmdline_buf, NULL, NULL, FALSE, 0, NULL, cwd, &si, &pi)) {
		CloseHandle(pi.hThread);
		CloseHandle(pi.hProcess);
	}
}

static BOOL move_with_retry(const wchar_t *src, const wchar_t *dst, int attempts, DWORD delay_ms) {
	for (int i = 0; i < attempts; i++) {
		if (MoveFileExW(src, dst, 0)) {
			return TRUE;
		}
		if (i + 1 < attempts) {
			Sleep(delay_ms);
		}
	}
	return FALSE;
}

/*
 * Extract parent directory from a registry UninstallString such as:
 *   "C:\Users\...\Programs\neko harness\Uninstall neko harness.exe" /currentuser
 */
static BOOL extract_parent_dir_from_uninstall_cmd(const wchar_t *cmd, wchar_t *out, size_t cap) {
	if (cmd == NULL || cmd[0] == L'\0') {
		return FALSE;
	}
	const wchar_t *start = cmd;
	const wchar_t *end = NULL;
	if (start[0] == L'"') {
		start++;
		end = wcschr(start, L'"');
		if (end == NULL) {
			return FALSE;
		}
	} else {
		end = wcschr(start, L' ');
		if (end == NULL) {
			end = start + wcslen(start);
		}
	}
	const wchar_t *last_sep = NULL;
	for (const wchar_t *p = start; p < end; p++) {
		if (*p == L'\\' || *p == L'/') {
			last_sep = p;
		}
	}
	if (last_sep == NULL || last_sep <= start) {
		return FALSE;
	}
	size_t dir_len = (size_t)(last_sep - start);
	if (dir_len + 1 >= cap) {
		return FALSE;
	}
	wmemcpy(out, start, dir_len);
	out[dir_len] = L'\0';
	strip_trailing_slashes(out);
	return TRUE;
}

static BOOL query_reg_string(HKEY key, const wchar_t *value_name, wchar_t *out, DWORD cap_wchars) {
	DWORD type = 0;
	DWORD byte_len = (cap_wchars - 1) * (DWORD)sizeof(wchar_t);
	if (RegQueryValueExW(key, value_name, NULL, &type, (LPBYTE)out, &byte_len) != ERROR_SUCCESS) {
		return FALSE;
	}
	if (type != REG_SZ && type != REG_EXPAND_SZ) {
		return FALSE;
	}
	out[byte_len / sizeof(wchar_t)] = L'\0';
	return TRUE;
}

static void update_hkcu_display_version(const wchar_t *install_dir, const wchar_t *version) {
	if (version == NULL || version[0] == L'\0') {
		return;
	}
	HKEY root = NULL;
	if (RegOpenKeyExW(
			HKEY_CURRENT_USER,
			L"Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall",
			0,
			KEY_ENUMERATE_SUB_KEYS | KEY_QUERY_VALUE,
			&root) != ERROR_SUCCESS) {
		return;
	}

	wchar_t sub_name[512];
	wchar_t val_buf[NEKO_PATH_CAP];
	wchar_t dir_buf[NEKO_PATH_CAP];
	for (DWORD idx = 0;; idx++) {
		DWORD name_len = (DWORD)(sizeof(sub_name) / sizeof(sub_name[0]));
		LONG rc = RegEnumKeyExW(root, idx, sub_name, &name_len, NULL, NULL, NULL, NULL);
		if (rc == ERROR_NO_MORE_ITEMS) {
			break;
		}
		if (rc != ERROR_SUCCESS) {
			continue;
		}
		HKEY sub = NULL;
		if (RegOpenKeyExW(root, sub_name, 0, KEY_QUERY_VALUE | KEY_SET_VALUE, &sub) != ERROR_SUCCESS) {
			continue;
		}
		/* electron-builder NSIS writes UninstallString under Uninstall\<key> (InstallLocation lives under Software\<guid>). */
		BOOL matched = FALSE;
		if (query_reg_string(sub, L"UninstallString", val_buf, NEKO_PATH_CAP) &&
			extract_parent_dir_from_uninstall_cmd(val_buf, dir_buf, NEKO_PATH_CAP) &&
			_wcsicmp(dir_buf, install_dir) == 0) {
			matched = TRUE;
		} else if (query_reg_string(sub, L"InstallLocation", val_buf, NEKO_PATH_CAP)) {
			strip_trailing_slashes(val_buf);
			if (_wcsicmp(val_buf, install_dir) == 0) {
				matched = TRUE;
			}
		}
		if (matched) {
			DWORD ver_bytes = (DWORD)((wcslen(version) + 1) * sizeof(wchar_t));
			RegSetValueExW(sub, L"DisplayVersion", 0, REG_SZ, (const BYTE *)version, ver_bytes);
			RegCloseKey(sub);
			break;
		}
		RegCloseKey(sub);
	}
	RegCloseKey(root);
}

static void show_double_failure_dialog(const wchar_t *backup_dir) {
	const wchar_t *prefix =
		L"neko harness update failed and could not restore the previous installation automatically.\n\n"
		L"Please reinstall from the latest installer. Previous files remain at:\n";
	size_t p_len = wcslen(prefix);
	size_t b_len = wcslen(backup_dir);
	if (p_len + b_len + 1 < sizeof(g_msg_buf) / sizeof(g_msg_buf[0])) {
		wmemcpy(g_msg_buf, prefix, p_len);
		wmemcpy(g_msg_buf + p_len, backup_dir, b_len);
		g_msg_buf[p_len + b_len] = L'\0';
		MessageBoxW(NULL, g_msg_buf, L"neko harness", MB_OK | MB_ICONERROR);
	} else {
		MessageBoxW(NULL, prefix, L"neko harness", MB_OK | MB_ICONERROR);
	}
}

int WINAPI wWinMain(HINSTANCE hInstance, HINSTANCE hPrevInstance, PWSTR pCmdLine, int nCmdShow) {
	(void)hInstance;
	(void)hPrevInstance;
	(void)pCmdLine;
	(void)nCmdShow;

	if (!read_env_var(L"NEKO_SWAP_INSTALL_DIR", g_install_dir, NEKO_PATH_CAP) ||
		!read_env_var(L"NEKO_SWAP_STAGING_DIR", g_staging_dir, NEKO_PATH_CAP) ||
		!read_env_var(L"NEKO_SWAP_BACKUP_DIR", g_backup_dir, NEKO_PATH_CAP) ||
		!read_env_var(L"NEKO_SWAP_EXE", g_exe_path, NEKO_PATH_CAP)) {
		return 1;
	}
	strip_trailing_slashes(g_install_dir);
	strip_trailing_slashes(g_staging_dir);
	strip_trailing_slashes(g_backup_dir);
	if (!read_env_var(L"NEKO_SWAP_VERSION", g_version_buf, (DWORD)(sizeof(g_version_buf) / sizeof(g_version_buf[0])))) {
		g_version_buf[0] = L'\0';
	}

	if (read_env_var(L"NEKO_SWAP_PID", g_pid_buf, (DWORD)(sizeof(g_pid_buf) / sizeof(g_pid_buf[0])))) {
		unsigned long pid = wcstoul(g_pid_buf, NULL, 10);
		if (pid > 0) {
			HANDLE proc = OpenProcess(SYNCHRONIZE, FALSE, (DWORD)pid);
			if (proc != NULL) {
				DWORD wait_rc = WaitForSingleObject(proc, 30000);
				CloseHandle(proc);
				if (wait_rc != WAIT_OBJECT_0) {
					return 1;
				}
			}
		}
	}

	/* Allow child GPU/renderer handles a brief grace window to close after main exit. */
	Sleep(150);

	if (!move_with_retry(g_install_dir, g_backup_dir, 25, 200)) {
		clear_swap_env();
		launch_exe(g_exe_path, g_install_dir);
		return 2;
	}

	if (!move_with_retry(g_staging_dir, g_install_dir, 10, 200)) {
		BOOL restored = move_with_retry(g_backup_dir, g_install_dir, 10, 200);
		clear_swap_env();
		if (restored) {
			launch_exe(g_exe_path, g_install_dir);
		} else {
			show_double_failure_dialog(g_backup_dir);
		}
		return 3;
	}

	update_hkcu_display_version(g_install_dir, g_version_buf);
	clear_swap_env();
	launch_exe(g_exe_path, g_install_dir);
	return 0;
}
