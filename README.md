# neko-harness

**English** | [简体中文](docs/README.zh-CN.md) | [Website](https://kirineko.github.io/neko-harness/)

A local AI coding assistant for the desktop, the terminal, the browser and your phone: it reads and edits files in your project, runs commands, accepts images, searches the web, calls skills and delegates to subagents. Sessions are saved automatically.

Website & desktop downloads: [https://kirineko.github.io/neko-harness/](https://kirineko.github.io/neko-harness/)

> The Chinese version is the master copy. If this page and [`docs/README.zh-CN.md`](docs/README.zh-CN.md) disagree, the Chinese page is correct.

## Contents

- [Requirements](#requirements)
- [Quick start](#quick-start)
- [First run](#first-run)
- [Features](#features)
- [Plan mode](#plan-mode)
- [Configuration](#configuration)
- [Security](#security)
- [Upgrade](#upgrade)
- [Development](#development)
- [Documentation](#documentation)
- [License](#license)

## Requirements

- **Node.js 22.19 or newer** (24 recommended) with npm — see the [Node.js downloads](https://nodejs.org/en/download). If `neko` is not found afterwards, add npm's global bin directory to `PATH` (`npm prefix -g` prints the prefix; the commands are in its `bin` directory, on Windows in the prefix itself).
- macOS, Linux or Windows. **Windows also needs [Git for Windows](https://git-scm.com/download/win)**: the bash tool, background jobs and subagents run through Git Bash, which neko finds automatically (`shell.path` overrides the lookup).
- A model API key or a supported model login. DeepSeek works out of the box; 33 other API-key providers can be enabled.

## Quick start

```bash
npm install -g neko-harness

cd /path/to/your/project
neko tui   # terminal UI
neko web   # browser UI
```

`neko` starts the interface you asked for and, when no gateway is running yet, a gateway — the process that owns sessions, tools and the mobile endpoint.

| Command | What it starts |
| --- | --- |
| `neko tui` | Terminal UI; starts a gateway on demand. The TUI talks to it over a Unix socket on POSIX and over a local WebSocket on Windows. |
| `neko web` | Web UI on `http://127.0.0.1:8322` with a gateway WebSocket on `127.0.0.1:8321`; reuses a gateway another UI already started, and opens the browser unless `--no-open` is given. |
| `neko serve` | Gateway only: WebSocket on `127.0.0.1:8321` plus a Unix socket on POSIX. Keeps sessions, background jobs and the phone endpoint available without any UI. |

Both UIs can run at the same time and share one gateway. The process that started the gateway stops it when it exits, so use `neko serve` when the gateway should outlive the UI — for example to keep a paired phone connected after closing the browser page.

## First run

In the TUI run `/login`; in the web UI open **Settings → Model services**. Paste a [DeepSeek API key](https://platform.deepseek.com/api_keys) and save it. The default model is `deepseek/deepseek-flash` (DeepSeek V4.1 Flash); pick another from the model picker, and change the thinking level with `/think` in the TUI.

Keys can come from environment variables instead (`DEEPSEEK_API_KEY`, `OPENROUTER_API_KEY`, `OPENCODE_API_KEY`, `TAVILY_API_KEY`, …). A key saved in the UI wins over the environment, and keys stay on this machine.

**Other providers.** Besides DeepSeek there are 33 API-key providers (OpenRouter, OpenCode Go / Zen, OpenAI, Google, Groq, Mistral, xAI, Together, …). Enable one in `/login` (space toggles it) or in **Settings → Model services**, then save its key or export its environment variable — the provider card in the web settings shows the exact name. Enabled providers appear in `/model` and in the composer's model picker. Disabling a provider keeps its saved key but blocks sending in sessions that use it, until you re-enable the provider or switch those sessions to another model. `--model` takes `provider/modelId`, for example `openrouter/anthropic/claude-haiku-4.5`.

**Model sign-in.** Enable OpenAI (ChatGPT), OpenRouter (PKCE), or Kimi Code (device code) in Model services and choose **Sign in and use OAuth**. In `/login`, select the provider and press Enter, then Ctrl+O to sign in. Use Ctrl+Y to copy the authorization link or scroll through it with the up and down arrows. Complete verification in your browser or paste the final redirect when prompted. Esc cancels. Ctrl+T switches methods and Ctrl+X signs out locally. Anthropic accepts a saved API key or `ANTHROPIC_API_KEY` only.

One login and one API key can coexist per provider across workspaces. A successful login selects OAuth. Saving a key does not switch methods. After sign-out or quota exhaustion, explicitly choose a key to use API billing. OpenRouter sign-in creates a long-lived key and may incur usage charges. Subscription eligibility and limits depend on the provider.

**Built-in model updates.** By default, the gateway checks pi.dev for chat models when an enabled built-in provider has credentials for its selected sign-in method. It sends the provider ID and Pi version, without model credentials or conversation data. The gateway skips automatic checks, including at startup, for four hours after a successful check. Requests follow the gateway proxy settings. Open the provider in Web or Desktop settings and choose **Refresh models** to check sooner. Listing a model does not guarantee account access.

Set `NEKO_MODEL_CATALOG_OFFLINE=1` before starting the gateway to stop catalog requests and keep using the last valid cache. To return to the bundled models, stop the gateway, move `~/.neko/models-store.json` aside and restart with this flag. Select another model if your previous choice is no longer available.

**Custom and local models.** All built-in Pi provider IDs (including unavailable ones) and `tavily` are reserved. Use an alias such as `anthropic-proxy`. Conflicting entries are skipped without migration. Beyond the built-in providers, you can add custom API proxies and local HTTP servers (Ollama, LM Studio, llama.cpp, vLLM, and more) in web **Settings → Model services → Custom** or in `~/.neko/providers.json`. Four protocols are supported (`openai-completions`, `openai-responses`, `anthropic-messages`, and `google-generative-ai`), along with keyless local mode and one-click model discovery. Changes hot-reload automatically; toggle custom providers or set their keys in TUI `/login` and pick their models in `/model` or the web model picker.

**Default model.** Choose a model and set it as the default for new sessions: the ☆ action (**Set as default**) in the web picker or `d` in the TUI `/model` list, pressing `d` again to clear it. Precedence: `--model` > saved default > `defaultModel` in the config file > built-in DeepSeek Flash. Only sessions created afterwards are affected.

## Features

### Workspace and files

- The workspace is the directory neko was started in (`--cwd` overrides it). The assistant is not sandboxed to it.
- Web sidebar: add, switch and remove projects, browse the file tree, list the changes this session produced (with diffs), and open the folder in VS Code or the file manager — opening it works only from the machine running the web server.
- Removing a project only hides it and its sessions from the list: no files are deleted, and adding the same directory again brings them back. The directory the web server started in, the last remaining project and any project with a running session (or one waiting for an answer or plan decision) cannot be removed.
- Type `@` to reference a file or directory. Images: `Ctrl+V` in the TUI (`Alt+V` on Windows and WSL, where the terminal handles paste itself); paste, drop or pick files in the web UI. Whether a model accepts images depends on the model.
- Sessions: `/new` and `/sessions` in the TUI, the sidebar in the web UI; `/fork` and `/archive` in the TUI, archive from the web sidebar.
- Fork and rewind: fork a session at any of your messages or finished answers — use the fork button on a message or answer in the web UI, or `/rewind` in the TUI. Forking at one of your messages starts the fork just before it and puts its text back in the composer, unsent (images are not restored); forking at an answer keeps that answer. The original session is untouched, and forked sessions carry a fork marker in the list. This rewinds the conversation only: files on disk are not restored. The gateway protocol changed with this feature, so restart a running gateway (`neko serve`) after upgrading.
- Rename: `/rename <title>` in the TUI, **Rename** in the web session menu. A manual title is kept — automatic naming never replaces it — and the list order does not change.

### Conversation and queue

- Sending while a run is busy queues the message instead of interrupting it. The queue bar (above the composer in the web UI, `Alt+↑` in the TUI) lists what is waiting, and every entry can be **steered** into the running work after the current tool round or **withdrawn** back into the editor.
- TUI queue keys: `Alt+↑` selects, `↑`/`↓` moves, `Enter` steers the selected message, `Esc` withdraws it without stopping the run.
- `Esc` on the running session stops the current run.

### Context and export

- `/compact` compacts the conversation and accepts optional instructions. Automatic compaction follows pi-durable's native policy — it triggers close to the model window; tune the trigger percentage, the keep-recent budget and on/off in TUI `/context`, in web **Settings → Context**, or in the config file (`context.compaction`). A value saved in the UI wins over the config file.
- The assistant can use `search_history` and `read_history` to check earlier messages, including those summarized during compaction. A fork inherits history only up to its branch point. To inspect saved tool output, the assistant must specify `role: "tool"` on each call. Retrieved excerpts go to the current model. Text discarded before storage cannot be recovered.
- After compaction, every request of the main session also carries your latest messages from before the kept history, the approved plan and unfinished todos, taken from the saved records rather than the summary. It takes at most 16,000 characters or 10% of the model window.
- Tool result pruning is off by default. With `context.pruning` enabled, old tool results become placeholders in the model context once usage crosses a threshold; the transcript, projections and exports keep the originals. `/context` and the settings page expose the knobs.
- Copy and export: the web UI copies an answer without its reasoning and exports Markdown, HTML or JSON from the top bar (thinking included on request). TUI: `/copy` and `/export [path] [--thinking]`; without a path the file goes into the workspace, and an existing file is never overwritten.

### Agent capabilities

- **Skills.** `/skill:` completes installed skills; browse and install them from the market in the web sidebar (**Skill market**) or with TUI `/skills`. The prompt carries only the skill list — a body is read when the skill is invoked.
- **Subagents.** The assistant delegates exploration, planning or coding work, waits for the result and integrates it. Delegation cards and the sidebar in the web UI, `/agents` in the TUI; stop the current round without losing the agent's context. Bash commands from an explore subagent need one approval each.
- **Background jobs.** The `job` tool moves long commands (`npm run dev`, `uv run …`) to the background, up to 4 at a time. When one finishes the assistant is told and keeps going; live output and manual stops live in the web top bar **Jobs** and TUI `/jobs`. Jobs still running when the gateway restarts are marked lost and never re-run.
- **Todos.** For multi-step work the assistant keeps an ordered, read-only todo list. Web top bar **Todo n/m**, TUI `/todos`, progress entry on the mobile chat page. It is saved with the session and survives restarts and compaction; subagents cannot use it.
- **Questions.** When a decision is missing, the assistant asks with `ask_user`: single or multiple choice — a recommended option is marked but never preselected — with optional text, or skip. Answer above the composer in the web UI, with `Ctrl+O` or `/question` in the TUI, or on the mobile chat page. The answer counts only once submitted (`Enter` in the TUI); the assistant stays paused meanwhile and messages you send queue behind the answer. Questions and options are plain text.
- **Codemode.** Instead of one tool call per step, the assistant can write a short JavaScript script that calls `read`, `grep`, `edit`, `bash` and other tools in one go. Three modes: `off` (default), `on` (the script tool is offered next to the normal tools) and `only` (the model sees just the script tool plus todos, questions and subagents). Pick the mode in TUI `/codemode`, web **Settings → Codemode** or `codemode.mode` in the config file; a saved value wins over the config file and applies to new sessions only. Nested calls show as a list on the tool card, and edits made from a script appear in the workspace changes like any other edit. A script runs in a worker (at most 2 at a time, 256 MiB each). A new script waits up to 60 s for a free worker; a script waiting for approval holds none, and after approval it queues with no time limit and can be stopped; approvals and plan mode apply to nested calls as usual.
- **MCP servers.** Connect local `stdio` or remote Streamable HTTP MCP tool servers (with OAuth 2.1 sign-in and silent token refresh) via the global `~/.neko/mcp.json` file with automatic hot reload. Manage servers from web **Settings → MCP** (form or raw `mcp.json`) or inspect, toggle, reconnect and sign in from TUI `/mcp`. Tools are discovered on demand by default (`tool_search` when `codemode: off`, per-server `mcp__<server>` namespaces inside scripts when `codemode: on/only`), or exposed upfront with `exposure: "direct"`. In plan mode, MCP tools without `readOnlyHint: true` are blocked; only the `coder` subagent inherits MCP tools.
- **Tool permissions & approvals.** Unified permission policy across the main session, Codemode nested calls, and subagents (`ask`, `auto-edit`, `yolo` — `yolo` by default). Switch the active session's mode at any time from the web composer pill or `/permission [ask|auto-edit|yolo]` in both web and TUI, and manage global default mode plus `allow`/`deny` rules in web **Settings → Permissions** (`/settings/permissions`) or TUI `/permission`. Explicit `deny` rules always block in every mode (including `yolo`), and Plan mode hard-guards remain enforced. Pending approvals show tool-specific previews (bash/job commands, edit diffs, write previews, MCP JSON), high-risk warnings, optional deny reasons, and session/always rule remembering with cascade release.
- **Computer Use (experimental, macOS & Windows, off by default).** Control native desktop apps from the Web or Desktop UI via a private bounded `cua-driver` daemon (up to 27 curated `cua__*` tools discovered on demand via `tool_search` or `tools.cua.*` in Codemode). Configure driver installation/updates, macOS/Windows permissions, sub-capabilities (foreground control, clipboard, trajectory/video recording), and per-app allowlists in **Settings → Computer Use** (`/settings/computer-use`). Every application requires explicit user approval even in `yolo` mode, and an active control bar lets you stop the run and terminate the private driver at any time.
- **Web search.** Tavily by default — keyless mode is rate-limited until you add a key — or DeepSeek search and fetch, reusing your DeepSeek key. Pick the provider in web **Settings → Web search**, TUI `/search`, or `webSearch.provider` in the config file. DeepSeek search bills per successful request (CNY 5 per 1000).

### Clients

**Web** — chat, workspace sidebar (files, changes, open in editor), skill market, and settings: `/settings` Model services, `/settings/search` Web search, `/settings/context` Context, `/settings/codemode` Codemode, `/settings/mcp` MCP servers, `/settings/permissions` Permissions, `/settings/computer-use` Computer Use (experimental), `/settings/network` Network, `/settings/appearance` Appearance, `/settings/language` Language, `/settings/mobile` Mobile pairing, `/about` About and updates. The workspace, job and subagent panels share one width: drag its edge (or use ←/→ and Home/End, double-click to reset); it is remembered in the browser.

The web UI is available in Chinese (default) and English: switch it in **Settings → Language**. **Settings → Appearance** sets the theme (Sakura, Paper or Ink) and the chat typography (font, size, weight, line height). Both are stored in the browser only, apply to that browser alone, and do not affect the TUI or the mobile app.

**TUI** — `/` completes commands, `@` files and `/skill:` skills; `/help` lists every shortcut and command.

| Commands | What they do |
| --- | --- |
| `/login`, `/model`, `/think` | providers and keys, model, thinking level |
| `/new`, `/sessions`, `/fork`, `/archive` | sessions |
| `/rewind` | fork at one of your messages or answers (conversation only, files on disk are not restored) |
| `/rename <title>` | set a manual session title |
| `/compact`, `/context` | compaction, pruning and their settings |
| `/continue` | run again on the same context after a run that ended without an answer (the web UI shows a **Continue** button) |
| `/codemode` | codemode mode (off, on, only) for new sessions |
| `/mcp` | inspect and control global MCP servers (`/mcp paste <url>` submits an OAuth redirect URL) |
| `/permission` | switch session permission mode (`/permission ask\|auto-edit\|yolo`) or manage global allow/deny rules |
| `/copy`, `/export` | copy the last answer, export the session |
| `/agents`, `/jobs`, `/todos`, `/question`, `/plan` | delegated work, background jobs, todos, questions, plan mode |
| `/search`, `/skills`, `/theme`, `/language`, `/version`, `/help` | search provider, skill market, theme, language, version and updates, shortcuts |

The terminal theme comes from `--theme light|dark|auto` (default `auto`), the `NEKO_THEME` environment variable, or `/theme`.

The interface language (`zh` by default, or `en`) comes from `--lang zh|en`, the `NEKO_LANG` environment variable, or `/language`; the choice is saved. The web UI and the mobile app keep their own language setting.

**Desktop app (`neko harness`)** — a standalone Electron desktop application with an embedded Node runtime (no system Node.js or npm required). Download it from the [project website](https://kirineko.github.io/neko-harness/) (Aliyun OSS high-speed links, with GitHub Releases as the alternate channel). Installers for macOS Apple Silicon (`neko-harness_<version>_arm64.dmg`), Windows x64 (`neko-harness_<version>_x64-setup.exe`), and Windows ARM64 (`neko-harness_<version>_arm64-setup.exe`) are published on [GitHub Releases](https://github.com/kirineko/neko-harness/releases). It mirrors the web UI, shares `~/.neko` with the CLI (reusing a compatible running gateway when present), and checks Ed25519-signed releases for one-click in-app updates and restarts. On macOS, drag `neko harness.app` into Applications before launching; if Gatekeeper blocks the first unsigned launch, allow it once in **System Settings → Privacy & Security → Open Anyway**, after which in-app updates apply cleanly in place.

**Mobile (beta)** — an Android app ([Flutter](apps/mobile/README.md)) that drives the agent over your LAN. In web **Settings → Mobile pairing**, show the QR code and scan it with the app. The phone must be on the same network and the firewall must allow the port; under WSL's default NAT the port is forwarded through `powershell.exe` automatically. The app trusts only the certificate fingerprint it received while pairing, so revoke a device or regenerate the certificate on the same page when needed. APKs are attached to [GitHub Releases](https://github.com/kirineko/neko-harness/releases) as `NekoAI-v<version>-<abi>.apk` (arm64-v8a, armeabi-v7a, x86_64). This is a beta: builds use a debug signature, so upgrading means uninstalling, reinstalling and pairing again, and there is no in-app update.

## Plan mode

Read-only planning with an explicit approval step.

- **Enter and leave.** TUI: `/plan` or `Shift+Tab` — idle sessions only. Web: `/plan` in the composer. While the mode is on, the composer shows a **Plan mode (read-only)** badge.
- **What the assistant may do.** Read files, search the code base, use the web, keep todos, ask questions and run read-only bash (listing, searching, `git log`/`diff`/`status`, version checks). `edit`, `write`, `job` and any command that changes files, installs packages or starts processes are rejected — the tools are removed from the agent, a `beforeTool` guard checks the rest, and bash is checked again when it executes (a guard rail, not a sandbox). Explore and plan subagents are allowed; the coder subagent is not.
- **Submitting.** Once it understands the task the assistant calls `submit_plan` once, alone in its turn, with a short title, ordered steps and an optional note (risks, assumptions, verification). The round ends and the session goes idle, waiting for your decision.
- **Deciding.** The plan card sits above the composer in the web UI; in the TUI a panel opens by itself. **Approve and run** leaves plan mode and submits the plan as the next input, so execution starts immediately. **Request changes** takes a note, keeps plan mode, and the assistant revises and submits again. **Cancel and leave plan mode** cancels the waiting plan (web button, TUI `X`). TUI keys: `↑`/`↓` choose, `A` approves, `R` writes changes, `X` cancels and exits, `Esc` closes the panel without deciding.
- **Edge cases.** Sending a normal message while a plan waits replaces that plan. Stopping the session or leaving plan mode cancels it; a restart keeps it. The mode and the last 5 plans are saved with the session, and a forked session inherits them.
- **Mobile.** A paired phone can read a plan and approve, request changes, or cancel and exit; it cannot enter plan mode. Mode changes and decisions are accepted only while the session is idle.

## Configuration

### Command line

CLI flags > config file > built-in defaults. `neko tui --help`, `neko web --help` and `neko serve --help` list every option.

| Flag | Applies to | Meaning |
| --- | --- | --- |
| `--cwd <dir>` | tui, web, serve | Workspace for the session's tools (default: the current directory). Not a sandbox. |
| `--model <ref>` | tui, web, serve | Model as `provider/modelId`; overrides the saved default for this launch |
| `--storage <path>` | tui, web, serve | SQLite file (default `~/.neko/neko.sqlite`) |
| `--port <n>` | web, serve | Web UI port (default 8322) or gateway WebSocket port (default 8321; Windows picks a random port) |
| `--gateway-port <n>` | web | Gateway WebSocket port when the web UI starts the gateway |
| `--host <ip>` | web, serve | Web server address, or gateway WebSocket address (default `127.0.0.1`) |
| `--no-open` | web | Do not open the browser |
| `--socket-path <path>` | tui, web, serve | Unix socket path (POSIX only) |
| `--no-socket` | serve | Disable the Unix transport |
| `--theme <mode>` | tui | `light`, `dark` or `auto` (default) |
| `--lang <lang>` | tui | `zh` (default) or `en`; overrides `NEKO_LANG` and the saved choice |
| `--credentials <path>` | serve | Credentials file (default `~/.neko/credentials.json`) |
| `--config <dir>` | serve | Where the config file lookup starts |

### Config file

`neko.config.json` is looked up from the working directory upward to the filesystem root; if nothing is found, `~/.neko/neko.config.json` is used. It holds one JSON object; `$NAME` and `${NAME}` in string values are replaced from the environment, and a reference to an unset variable is an error.

```json
{
	"defaultModel": { "provider": "deepseek", "modelId": "deepseek-flash" },
	"thinkingLevel": "high",
	"webSearch": { "provider": "tavily" },
	"codemode": { "mode": "off" },
	"context": {
		"compaction": { "enabled": true, "triggerPercent": 80, "keepRecentTokens": 20000 },
		"pruning": { "enabled": false, "triggerPercent": 35, "keepRecent": 10 }
	}
}
```

| Key | Meaning |
| --- | --- |
| `defaultModel` | `{ provider, modelId }` for new sessions, below `--model` and the default saved in the UI |
| `thinkingLevel` | Thinking level for new sessions (default `high`, adjusted to what the model supports) |
| `storagePath` | SQLite file, same as `--storage` |
| `gateway.host`, `gateway.port`, `gateway.socketPath` | Gateway listen address, WebSocket port and Unix socket path (`socketPath: null` disables the Unix transport) |
| `skills.marketUrl` | Skill market base URL (default `https://skill.kirineko.tech`) |
| `webSearch.provider` | Initial search provider, `tavily` or `deepseek`; a choice saved in the UI wins |
| `context.compaction` | `enabled`, `triggerPercent` (1–99), `keepRecentTokens`; unset fields keep the native policy |
| `context.pruning` | `enabled`, `triggerPercent` (1–99), `keepRecent`, `minChars`, `minSavePercent`; off by default |
| `codemode.mode` | `off` (default), `on` or `only`; applies to new sessions, a choice saved in the UI wins |
| `maxTurns` | Tool rounds one run may take in new sessions and their subagents (integer ≥ 1, unset means no limit); a run that reaches it stops and can be continued |
| `shell.path` | Git Bash `bash.exe` on Windows (a WSL `bash.exe` is rejected) |

### MCP servers (`~/.neko/mcp.json`)

Global MCP servers are configured in `~/.neko/mcp.json` (shared across all workspaces, automatically hot-reloaded on disk changes, and editable from web `/settings/mcp`). Both `stdio` and Streamable HTTP transports are supported (legacy `sse` is rejected); `${ENV_VAR}` placeholders in string values are expanded from the environment at runtime while kept intact on disk. Each entry also accepts an optional `protocol` (`"auto"` by default, or `"2026-07-28"` for the stateless MCP revision; set `"protocol": "2026-07-28"` explicitly for stateless-only `stdio` servers that exit if sent `initialize`):

```json
{
	"mcpServers": {
		"filesystem": {
			"command": "npx",
			"args": ["-y", "@modelcontextprotocol/server-filesystem", "/path/to/docs"],
			"description": "Local documentation server",
			"exposure": "auto"
		},
		"remote-docs": {
			"url": "https://mcp.example.com/mcp",
			"headers": {
				"Authorization": "Bearer ${MCP_DOCS_TOKEN}"
			},
			"timeout": 60,
			"exposure": "auto"
		}
	}
}
```

For remote HTTP MCP servers using OAuth 2.1, omit the static `Authorization` header (optionally configure `oauth` fields such as `clientId`, `scope`, or `callbackPort`) and complete sign-in or sign-out from web `/settings/mcp` or TUI `/mcp`.

### Custom model providers (`~/.neko/providers.json`)

Custom proxies and local HTTP model servers are configured in the global `~/.neko/providers.json` file (automatically hot-reloaded on disk changes, and editable from web `/settings` under **Custom** in form or raw JSON mode). Four protocols are supported: `openai-completions`, `openai-responses`, `anthropic-messages`, and `google-generative-ai`; local servers may use `http://` URLs with `"auth": "none"`. Plaintext `apiKey` fields are rejected in `providers.json` — keys are stored separately in `~/.neko/credentials.json` (`0600` permissions) or read from `apiKeyEnv` (while `${ENV_VAR}` placeholders in custom `headers` are expanded at runtime and kept as templates on disk):

```json
{
	"providers": {
		"ollama": {
			"name": "Local Ollama",
			"api": "openai-completions",
			"baseUrl": "http://127.0.0.1:11434/v1",
			"auth": "none",
			"models": [
				{
					"id": "qwen2.5-coder:32b",
					"name": "Qwen 2.5 Coder 32B",
					"contextWindow": 32768,
					"maxTokens": 8192
				}
			]
		},
		"my-proxy": {
			"name": "My Proxy",
			"api": "anthropic-messages",
			"baseUrl": "https://proxy.example.com",
			"auth": "api-key",
			"apiKeyEnv": "MY_PROXY_API_KEY",
			"models": [
				{
					"id": "claude-sonnet-4-5",
					"name": "Claude Sonnet 4.5",
					"reasoning": true,
					"input": ["text", "image"],
					"contextWindow": 200000,
					"maxTokens": 16384
				}
			]
		}
	}
}
```

### Network proxy

Every outbound request the gateway makes itself (model providers, web search, the skill market, custom provider discovery, HTTP MCP servers and update checks) is routed through one dispatcher. The mode is managed from web `/settings/network` or the TUI `/network` command and is shared by all clients:

- **Follow system** (default): use `HTTPS_PROXY` / `HTTP_PROXY` / `NO_PROXY` from the gateway process environment first; otherwise read the operating system proxy (macOS via `scutil --proxy`, Windows via the registry — not verified on a real machine yet; Linux only uses the environment variables). HTTPS targets fall back to `HTTP_PROXY`, HTTP targets do not fall back to `HTTPS_PROXY`.
- **Direct**: never use a proxy.
- **Custom**: one `http(s)://` proxy address with an optional username and password, plus a bypass list. The password lives in `~/.neko/credentials.json`, never in the session database, and is never echoed back.

Changes apply to new requests immediately, without a restart. Requests already in flight finish on the old route, and a failing proxy never silently falls back to a direct connection — the status card shows the last proxy error instead.

The bypass list accepts entries separated by commas, whitespace or newlines: hosts (`example.com` also covers its subdomains), `*.example.com` (subdomains only), `*` (everything), IP addresses, IPv4 CIDR ranges (`10.0.0.0/8`) and `:port` suffixes. Loopback targets (`localhost`, `*.localhost`, `127.0.0.0/8`, `::1`) always connect directly. PAC and SOCKS proxies are detected and reported as unsupported.

Only the gateway's own requests are routed: commands the agent runs (`bash`, background jobs, stdio MCP servers) do not inherit the proxy. `neko update` runs in its own process and only follows the environment and the system proxy, not the saved custom settings; the desktop app's built-in update check is not routed either.

> Behavior change: previous versions ignored `HTTPS_PROXY` and the system proxy. After upgrading they take effect in the default **Follow system** mode — choose **Direct** to keep the old behavior.

### Data and environment

- `~/.neko/neko.sqlite` — sessions, messages, documents and settings, including the values saved from the UIs (default model, enabled providers, context settings, codemode mode, search provider).
- `~/.neko/credentials.json` — keys saved in the UI (built-in and custom model providers) and the network proxy password, stored with `0600` permissions for your user. Resetting a provider's key means removing it from the UI or this file.
- `~/.neko/providers.json` — global custom and local model provider configuration (no secrets), hot-reloaded on disk changes.
- `~/.neko/mcp.json` and `~/.neko/mcp-auth.json` — global MCP server configuration and OAuth 2.1 credential store (`0600` permissions).
- `~/.neko/gateway-server-id`, socket and port files — gateway discovery used by the UIs; replaced automatically. `~/.neko/update-check.json` caches the last update check.
- Environment variables: one per provider (`DEEPSEEK_API_KEY`, `OPENROUTER_API_KEY`, `OPENCODE_API_KEY`, …), `TAVILY_API_KEY` for web search, `NEKO_THEME` for the TUI theme, `NEKO_LANG` for the TUI language.

### Manage session storage

Open **Settings → Sessions & storage** in Web. Select a workspace to search, sort, restore archived sessions or preview permanent deletion. Removed workspaces remain visible here. History sizes estimate serialized records, counting shared history once. Database files also contain indexes, global settings and reusable pages.

Back up the database with all gateway processes stopped before deleting history. **Permanent deletion cannot be undone.** Review the list, including dependent forks. Select those forks explicitly to remove their source. Project files and saved settings stay intact. Restoring a session does not register its removed workspace.

Wait for all sessions and background tasks to finish. Maintenance briefly interrupts connections. Deleted space can be reused internally. Choose **Compact database** separately to shrink the file and allow about twice the database size in temporary free space.

## Security

The assistant runs commands and edits files: use it in projects you trust, and remember the workspace is not a sandbox for its file access. The web UI and the gateway listen on loopback by default; phone pairing, opening a workspace in an editor and the mobile API are only available from the machine itself, and remote access is refused. Keys never leave the machine except to the provider they belong to. Exports and backups can contain code, prompts and keys — quit every neko process before copying `~/.neko/`, and treat the copy as sensitive.

## Upgrade

Finish your work, quit every neko UI and service, run `neko update`, then start again. On Windows, `neko update` prints the manual steps: quit neko and run `npm install -g neko-harness@latest`. `neko update` only upgrades an npm global installation; if npm's global directory is not writable for your user it stops and prints the manual command.

Version 0.5.0 raises the application protocol to 9 (project removal). A UI or gateway from an older release is refused with a protocol message, so restart every neko process after updating.

`/version` in the TUI and web **About and updates** show the running version, check for updates and explain how to restart or reload. If the running version has no `neko update` command, reinstall with `npm install -g neko-harness`.

### Migrating from a Bun installation

Up to 0.5.4, neko was installed with Bun and ran on Bun. From 0.5.5 it runs on Node.js, and a Bun global installation is no longer supported: on a machine without Node.js it does not start, and `neko update` refuses to upgrade it. To move over:

1. Quit every neko UI and service.
2. Install Node.js 22.19 or newer.
3. Remove the old installation: `bun remove --global neko-harness`.
4. Install with npm: `npm install -g neko-harness`.

Sessions, settings and keys stay in `~/.neko/` and are used as they are.

## Development

Source development uses Node.js 22.19 or newer (24 recommended, see `.node-version`) and pnpm (the version is pinned in `packageManager`; `corepack enable` provides it). Windows also needs Git for Windows.

```bash
pnpm install --frozen-lockfile
pnpm neko tui        # TUI from source (starts a gateway)
pnpm neko web        # Web UI from source
pnpm neko serve      # gateway only
```

| Command | What it does |
| --- | --- |
| `pnpm build` | tsc build of every workspace package (the web package also runs vite) |
| `pnpm test` | vitest on Node.js, test files in parallel: the full suite takes about 15 s on a laptop; `pnpm test packages/core` runs one package |
| `pnpm test:serial` | the same test files one after another (about 2 min); use it to tell a real failure from a timing problem |
| `pnpm check` | biome check plus type checks for the root and the web client |
| `pnpm check:write` | biome fixes plus the same type checks |
| `pnpm build:release` | build the `dist/` release bundle |
| `pnpm test:package` | pack into `artifacts/`, install with npm in a temp directory and smoke test on Node.js |

Layout:

- `packages/core` — session runtime, system prompt, tools and the provider catalog
- `packages/gateway` — Chord / WebSocket gateway and the mobile API
- `packages/tui`, `packages/web`, `packages/cli` — the two frontends and the `neko` command
- `apps/desktop` — Electron desktop app (`neko harness`)
- `apps/mobile` — Flutter app (beta)
- `openspec/` changes and specs, `docs/` documentation, `scripts/` build and release scripts

Conventions: Biome (tabs, double quotes, 120 columns); relative imports carry the `.ts` extension; TypeScript strict with `noUncheckedIndexedAccess`, `erasableSyntaxOnly` and `verbatimModuleSyntax`. `reference/` is read-only, `dist/` and `artifacts/` are not committed, and behaviour changes go through an `openspec/` change. Run `pnpm check` and `pnpm test` before handing work over. Releases are published by pushing a `vX.Y.Z` tag (see [docs/dev/releasing.md](docs/dev/releasing.md)); there is no CI on ordinary pushes.

## Documentation

- [AGENTS.md](AGENTS.md) — development commands, conventions and topic guides (Chinese only)
- [docs/README.md](docs/README.md) — documentation index
- [docs/README.zh-CN.md](docs/README.zh-CN.md) — this documentation in Chinese
- [docs/mobile/api-v1.md](docs/mobile/api-v1.md) — mobile JSON-RPC protocol (Chinese only)
- [apps/mobile/README.md](apps/mobile/README.md) — building and releasing the Flutter app (Chinese only)
- [docs/dev/releasing.md](docs/dev/releasing.md) — release process (Chinese only)
- [openspec/](openspec/) — change proposals and specs

## License

[MIT](LICENSE). Built on the [Pi](https://github.com/earendil-works/pi) ecosystem.
