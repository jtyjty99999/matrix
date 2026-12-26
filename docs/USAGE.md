# Matrix Usage Guide

> **English** · [简体中文](./USAGE.zh-CN.md)

This guide covers day-to-day operation of **Matrix (Agent Hub)**: installing, configuring, managing multi-machine **`tmux`** and native **Rex** agent sessions, wiring up **Claude Code**, **OpenAI Codex CLI**, and **DeepSeek Harness (`dsh`)**, reviewing diffs, and previewing web apps.

---

## 1. Prerequisites

| Dependency | Requirement | Notes |
|---|---|---|
| **Node.js** | `>= 22.15.0` (Node 24 recommended) | Built-in `node:sqlite` and `node:zlib` Zstandard — zero native SQLite/zstd C++ builds |
| **pnpm** | `>= 10` | Workspace package manager |
| **tmux** | `>= 3.2` | Classic durable session container (at least one of `tmux` or `Rex` is required) |
| **Rex** *(optional)* | `>= 1.0` | Native Superlogical Rex backend (`Rex.app` on macOS is auto-detected; coexists with `tmux` under `--backend auto`) |
| **git** | `>= 2.30` | Required for Git Diff Review and Git Worktree isolation |
| **Agent CLIs (optional)** | — | Install and sign in to the CLI you plan to run on each worker machine: Claude Code (`claude`), OpenAI Codex CLI (`npm install -g @openai/codex` + `codex login`), or DeepSeek Harness (`dsh`) |

Verify your environment:

```bash
node -v
pnpm -v
tmux -V
git --version
```

---

## 2. Installation & Initial Setup

```bash
git clone https://github.com/jtyjty99999/matrix.git
cd matrix
pnpm install
pnpm build
```

Initialize the Hub database and admin account (stored by default under `~/.agent-hub` with `0700` permissions):

```bash
node packages/cli/dist/index.js init \
  --username admin \
  --password "choose-a-strong-password"
```

> If `--password` is omitted and `AGENT_HUB_ADMIN_PASSWORD` is unset, Matrix generates a random password and prints it once during initialization.

Start the Hub (includes an embedded local Node by default):

```bash
node packages/cli/dist/index.js hub start --host 127.0.0.1 --port 7777
```

Open `http://127.0.0.1:7777` in your desktop or mobile browser.

---

## 3. CLI & Environment Variable Reference

### Commands

| Command | Description |
|---|---|
| `agent-hub init` | Create `~/.agent-hub/hub.sqlite`, config file, and initial admin user |
| `agent-hub hub start` | Start the central control plane (REST, WebSockets, Web UI, Preview Proxy, optional embedded local Node) |
| `agent-hub node pair --name <name>` | Mint a remote node ID and one-time secret pairing token |
| `agent-hub node start` | Start a remote worker daemon dialing outbound to a Hub |

### `hub start` Flags & Env Vars

| Flag | Environment Variable | Default | Purpose |
|---|---|---|---|
| `--host` | `AGENT_HUB_HOST` | `127.0.0.1` | Bind address (keep `127.0.0.1` behind Caddy/Cloudflare) |
| `--port` | `AGENT_HUB_PORT` | `7777` | HTTP/WebSocket listen port |
| `--data-dir` | — | `~/.agent-hub` | Directory for `hub.sqlite` and `config.json` |
| `--no-local-node` | — | `false` | Disable embedded local Node (hub-only server mode) |
| `--backend` | `AGENT_HUB_BACKEND` | `auto` | Embedded local Node backend: `auto` (Rex + tmux if Rex is installed, else tmux), `tmux`, `rex`, or `all` |
| `--rex-server` | `AGENT_HUB_REX_SERVER` | — | Optional Rex server host label or socket/address (`rex -S`) |
| `--rex-bin` | `AGENT_HUB_REX_BIN` | auto-detected | Explicit path to the `rex` CLI binary (auto-discovers macOS `Rex.app`) |
| `--secure-cookies` | `AGENT_HUB_SECURE_COOKIES=true` | `false` | Force `Secure` cookie flag (recommended in production behind TLS) |
| — | `AGENT_HUB_ALLOWED_ORIGINS` | same-origin | Comma-separated explicit WebSocket `Origin` allowlist |
| — | `AGENT_HUB_ADMIN_USER` / `AGENT_HUB_ADMIN_PASSWORD` | — | Optional non-interactive bootstrap credentials |

### `node start` Flags & Env Vars

| Flag | Environment Variable | Purpose |
|---|---|---|
| `--hub` | `AGENT_HUB_WS_URL` | Hub WebSocket endpoint, e.g. `wss://hub.example.com/ws/node` |
| `--node-id` | `AGENT_NODE_ID` | Node ID issued during pairing |
| `--token` | `AGENT_NODE_TOKEN` | Secret token issued during pairing |
| `--name` | — | Human-readable label shown in the Roster (defaults to `os.hostname()`) |
| `--tmux-socket` | — | Optional isolated `tmux -L <socket>` server name |
| `--backend` | `AGENT_HUB_BACKEND` | Session backend mode: `auto` (default, enables Rex + tmux when Rex is present), `tmux`, `rex`, or `all` |
| `--rex-server` | `AGENT_HUB_REX_SERVER` | Optional Rex server host label or address (`rex -S`) |
| `--rex-bin` | `AGENT_HUB_REX_BIN` | Explicit path to the `rex` CLI binary (auto-discovers `PATH` and macOS `Rex.app`) |
| `--codex-home` | `CODEX_HOME` | Custom Codex home directory (defaults to `~/.codex`) used to locate `sessions/` rollouts |

---

## 4. Managing Agent Sessions

### Launching a New Session
1. Click **New** in the Employee Roster sidebar.
2. Select the target **Machine (Node)**, **Agent Runtime** preset (`Claude Code`, `DeepSeek Harness (dsh)`, `OpenAI Codex CLI`, `Generic Shell / CLI`, or `Background Daemon`), and **Terminal Backend** (`Rex` or `tmux` — enabled automatically according to the target node's advertised capabilities).
3. Provide a session name, optional display name, and working directory (`cwd`) on that machine: click **Browse…** next to the field to pick a folder on the target node (supports Home, parent directory, path jump, and lists non-hidden subdirectories only) instead of typing an absolute path manually. Before using the Codex preset, install and sign in to Codex CLI on that machine (`npm install -g @openai/codex`, then `codex login` or configure `~/.codex/config.toml`; verify `codex --version` works in that machine's shell `PATH`).
4. *(Optional)* Check **Isolate in a new Git Worktree branch** and supply a branch name (e.g. `agent/feat-oauth`) + base ref (`HEAD`). Matrix runs `git worktree add -b <branch>` automatically so parallel agents never clobber each other's working trees.

### Adopting Existing `tmux` Sessions
Any `tmux` session already running on a connected machine appears automatically in the roster. Click **Adopt** on an unmanaged session to mark it as Hub-managed (`@agent_hub_managed=1`) without restarting or interrupting the running process.

### Local Terminal Coexistence (`attach`, not `resume`)
Because Matrix uses native `tmux` sessions with `window-size latest` and `aggressive-resize on`, you can run `tmux attach -t <name>` locally on the worker machine while simultaneously viewing the same session in Matrix Web Terminal — mobile and desktop viewports will never permanently shrink each other.

---

## 5. `tmux` Setup, Configuration & Workflow

Matrix uses `tmux` on every managed machine as the durable runtime container. Follow these guidelines for the best experience across local terminals, desktop browsers, and mobile phones.

### Installing `tmux`

```bash
# macOS (Homebrew)
brew install tmux

# Ubuntu / Debian
sudo apt update && sudo apt install -y tmux

# Fedora / RHEL
sudo dnf install -y tmux
```

### Recommended `~/.tmux.conf`

Matrix automatically applies `window-size latest` and `aggressive-resize on` per managed session, and sets `@agent_hub_managed`, `@agent_hub_kind`, and `@agent_hub_id` user options. Adding the following baseline to `~/.tmux.conf` makes both local CLI and Web Terminal (`xterm.js`) feel crisp:

```tmux
# True color & modern terminal capabilities (works cleanly with xterm.js)
set -g default-terminal "tmux-256color"
set -ag terminal-overrides ",xterm-256color:RGB"

# Generous scrollback history for long coding-agent runs
set -g history-limit 50000

# Enable mouse scrolling, pane selection, and resize
set -g mouse on

# Eliminate Esc key lag (important for Vim / Claude Code / interactive CLIs)
set -sg escape-time 10

# Multi-client viewport resizing (phone + desktop + local terminal)
set -g window-size latest
setw -g aggressive-resize on

# Keep session alive if the foreground command exits unexpectedly (optional)
# setw -g remain-on-exit on
```

Reload after editing:

```bash
tmux source-file ~/.tmux.conf
```

### Default Socket vs. Isolated Socket (`--tmux-socket`)

- **Default socket (recommended for most users)**: Run `hub start` or `node start` without `--tmux-socket`. Matrix discovers every `tmux` session owned by the same OS user, so sessions you start in iTerm2 / VS Code / SSH appear automatically in the Roster.
- **Isolated socket (`-L <name>`)**: If you want Matrix agents completely separated from your personal `tmux` sessions, pass `--tmux-socket`:
  ```bash
  node packages/cli/dist/index.js node start \
    --hub wss://hub.example.com/ws/node \
    --node-id node_xxxxxxxx \
    --token <secret-token> \
    --tmux-socket matrix
  ```
  When attaching locally to an isolated socket, include `-L matrix`:
  ```bash
  tmux -L matrix ls
  tmux -L matrix attach -t <session-name>
  ```

### Starting Agents Manually in `tmux` & Adopting in Matrix

You do not have to launch every session from the Web UI. You can start an agent directly over SSH or in your local terminal and Matrix will pick it up within 2 seconds:

```bash
# Start a detached Claude Code session in a repo
tmux new-session -d -s feat-auth -c ~/projects/my-repo "claude"

# Or start DeepSeek Harness (dsh)
tmux new-session -d -s perf-tune -c ~/projects/my-repo "dsh"

# Or start OpenAI Codex CLI
tmux new-session -d -s codex-api -c ~/projects/my-repo "codex"

# Or open an interactive shell and start your tool inside
tmux new-session -s debug-api -c ~/projects/my-repo
```

Then click **Adopt** in the Matrix Roster to mark it as Hub-managed (`@agent_hub_managed=1`).

### Migrating an Existing Terminal / iTerm2 Claude Session into Matrix

Processes launched directly inside iTerm2, macOS Terminal, or VS Code's integrated terminal (outside `tmux`) cannot be attached by Matrix because they do not run inside a `tmux` PTY. To move an existing Claude Code conversation into Matrix without losing context:

1. Find the conversation's `sessionId` (run `/status` inside Claude Code, or inspect `~/.claude/sessions/<pid>.json`).
2. Exit the non-`tmux` Claude Code window.
3. Click **New** in Matrix (or run `tmux new-session` locally):
   - **Working Directory**: the same project directory
   - **Startup Command**: `claude --resume <sessionId>`
4. From that point on, the conversation lives durably inside `tmux` and stays accessible from desktop, mobile, and local `tmux attach`.

> **Tip — Keeping personal `tmux` sessions separate**: Because Matrix connects to the default `tmux` socket by default, any existing `tmux` sessions on your machine will appear in the Roster. If you prefer a clean workspace dedicated to Matrix agents, start your Hub/Node with `--tmux-socket matrix` (and use `tmux -L matrix ...` locally).

### Daily `tmux` Quick Reference

| Action | Command / Shortcut |
|---|---|
| List all sessions on the machine | `tmux ls` (or `tmux -L <socket> ls`) |
| Attach to a Matrix session locally | `tmux attach -t <session-name>` |
| Detach locally **without** stopping the agent | Press `Ctrl+b`, then `d` |
| Kill a session from CLI | `tmux kill-session -t <session-name>` |
| Inspect Matrix metadata on a session | `tmux show-options -t <session-name> \| grep @agent_hub` |

> **Important (OS user match)**: `tmux` sockets are scoped per Linux/macOS user (`/tmp/tmux-<uid>/...`). Always run `agent-hub hub start` / `agent-hub node start` under the **same OS user** that owns your `tmux` sessions and `~/.claude` / `~/.dsh` directories — avoid running the Node daemon as `root` if your agents run as a regular user.

### Native Rex 1.0+ Backend (`--backend auto|rex|all`)

Matrix also natively supports **Rex** (Superlogical's `libghostty`-based terminal and persistent session server) alongside or instead of `tmux` — preserving Rex's own architecture instead of forcing `tmux` assumptions onto it:

- **Zero-config discovery**: Under the default `--backend auto`, Matrix checks `PATH` and macOS `/Applications/Rex.app/Contents/Helpers/Rex Server.rex/Contents/MacOS/rex`. When a local Rex server is reachable, Matrix automatically manages **both Rex and `tmux` side by side**; pass `--backend rex` for a pure-Rex node (no `tmux` required) or `--backend tmux` to disable Rex.
- **Tiled Block granularity**: Unlike `tmux` (which Matrix tracks per window), Rex users frequently tile multiple terminal blocks inside a single tab. Matrix discovers every `com.superlogical.terminal` block independently so each parallel Claude / Codex / `dsh` pane gets its own Roster card, Chat Console, and Git Diff view.
- **Native Rex capabilities leveraged directly**:
  - **`rex events --json`** push stream triggers near-instant Roster updates instead of polling-only latency.
  - **`block call process` / `title`** & **OSC 7501 `program_status`** feed live agent state transitions directly into Matrix's status state machine.
  - **OSC 7577 `program_resume_records`** feed fallback resume commands directly into Matrix's Terminal Ledger.
  - **Truecolor `Rex VT` Web Terminal**: streams full ANSI/VT snapshots (`rex capture --format=vt --trim`) into `xterm.js` with interactive `rex send` / `rex send-key` and `block call resize` — **zero `node-pty` required**, plus a one-click **Focus in Rex** (`rex focus`) toolbar button to jump straight to that pane in `Rex.app`.
  - **Secret-free metadata**: because `rex new --env` persists environment variables with the terminal, Matrix never passes `AGENT_HUB_HOOK_SECRET` via Rex `--env` and stores managed metadata atomically in `~/.agent-hub/rex-meta.json`.

#### Daily Rex Quick Reference

| Action | Command |
|---|---|
| Start Hub/Node in pure-Rex mode | `node packages/cli/dist/index.js hub start --backend rex` |
| Pin a specific Rex server or binary | `--rex-server <host-or-addr> --rex-bin /path/to/rex` |
| Check local Rex server status | `rex server status --autostart=false` |
| List active Rex sessions | `rex ls --json` |
| Focus a block in `Rex.app` | Click **Focus in Rex** in Web Terminal (or `rex focus -b <block-id>`) |

---

## 6. Agent Adapters & Native Transcripts

### Claude Code
Matrix correlates each tmux pane's process tree against `~/.claude/sessions/<pid>.json` and incrementally tails `~/.claude/projects/<encoded-cwd>/<sessionId>.jsonl`:
- Renders structured Markdown responses, collapsible `thinking` blocks, paired `tool_use` / `tool_result` cards, and live token usage.
- **Real-time Lifecycle Hooks**: Every Hub-launched session receives `AGENT_HUB_HOOK_URL` and `AGENT_HUB_HOOK_SECRET` environment variables pointing at the Node's loopback HTTP hook receiver (`127.0.0.1:<port>/hooks/claude`). You can wire Claude Code's HTTP hooks (`SessionStart`, `UserPromptSubmit`, `PermissionRequest`, `Notification`, `Stop`, `StopFailure`, `SessionEnd`) to `AGENT_HUB_HOOK_URL` for sub-second status transitions and approval alerts.

### DeepSeek Harness (`dsh`)
Matrix correlates `dsh` panes to `$DSH_HOME/sessions/--<projectKey(cwd)>--/<sessionId>/session*.jsonl.zstd` (and uncompressed `.jsonl`):
- Incrementally decompresses concatenated Zstandard frames using Node's native `zlib.zstdDecompressSync`, with automatic retry and full-file fallback if a write is caught mid-frame.
- Maps `turn/start`, `turn/end`, `user/message`, `assistant/message`, `text-chunks`, `reasoning-chunks`, `tool/call`, `tool/result`, `approval/asked`, `approval/decided`, and `session/title` into the unified Chat Console.

### OpenAI Codex CLI (`codex`)

#### Install & sign in (worker machine)
Matrix observes Codex with zero configuration as long as `codex` is available in the `tmux` `PATH` on that machine (local or remote Node):

```bash
npm install -g @openai/codex
codex --version
codex login   # or configure a model provider in ~/.codex/config.toml
# sanity check inside tmux (the same environment Matrix launches sessions in)
tmux new-session -d -s codex-check 'codex --version'
```

Then choose the **OpenAI Codex CLI** preset when creating a session, or launch `codex` manually in `tmux` and click **Adopt**.

#### Typical `~/.codex/config.toml`
```toml
# Model & provider (keep API keys in environment variables, never in the repo)
model = "gpt-5.1-codex"

# Optional custom provider for an internal / self-hosted gateway
# [model_providers.my_gateway]
# name = "My Gateway"
# base_url = "https://gateway.example.com/v1"
# env_key = "OPENAI_API_KEY"
# wire_api = "responses"

approval_policy = "on-request"     # untrusted | on-failure | on-request | never
sandbox_mode = "workspace-write"   # read-only | workspace-write | danger-full-access

[features]
hooks = true  # only needed for the optional lifecycle hooks below
```

Matrix reads the effective `model`, `approval_policy`, and `sandbox_policy` from the rollout and surfaces them in session metadata. Safe CLI flags (`--model` / `--sandbox` / `--ask-for-approval` / `--profile` / `--cd` / `--search`, etc.) are preserved in `agentArgs` and reused by `codex resume`.

#### How Matrix tracks Codex
- **Discovery & rollout tailing**: detects `codex` via the `@agent_hub_kind=codex` preset or process tree (including `generic` / adopted tmux sessions), then incrementally tails `${CODEX_HOME:-~/.codex}/sessions/YYYY/MM/DD/rollout-<timestamp>-<uuid>.jsonl` (`.jsonl.zst` compressed files, partial/torn lines, and subagent/fork filtering supported).
- **Per-session rollout ownership**: a newly created rollout is assigned to the session that owns the tmux window and recently submitted input (tmux window creation timestamp + pending-input tracking), so multiple Codex sessions sharing the same `cwd` never cross-bind or replay each other's history.
- **Timeline projection**: maps `response_item` user/assistant messages, `function_call` / `custom_tool_call` / `local_shell_call` calls and outputs, `event_msg` (`token_count`, `thread_settings_applied`, `task_started`, `task_complete`, `turn_aborted`, plus `stream_error` / `warning` when present), and `token_usage_record` into the unified Chat Console; harness-injected text (`<environment_context>`, `<user_instructions>`, `AGENTS.md`) is filtered and secrets are redacted.
- **Timeout / retry visibility**: Codex's `Reconnecting... n/m (elapsed)` stream-retry events are transient and are **not** persisted to rollout JSONL. Matrix captures the live TUI status from the tmux pane and projects it into Chat as a warning notice (for example `Reconnecting... 2/5 (35s) · Request timed out`), then appends `Connection restored — Codex responded after retrying.` once an assistant reply arrives. Repeated timeouts usually indicate a slow/unstable network or model provider on the worker machine.
- **Robust input delivery**: Matrix waits for the fresh shell prompt before launching `codex`, waits for the TUI to drain typed/pasted text before pressing Enter (important for CJK or long prompts), and uses bracketed paste for multiline prompts so they are not accidentally submitted early.
- **Resume & recovery**: the Recovery Center generates `codex resume '<thread-id>'` for one-click continuation after reboot; Matrix also parses `resume <uuid>` from the launched command and replays that thread's existing rollout history.
- **Optional Codex Hooks**: Hub-launched sessions receive `AGENT_HUB_CODEX_HOOK_URL` and `AGENT_HUB_HOOK_SECRET`, and `node packages/cli/dist/index.js hook codex` forwards Codex hook JSON from stdin to the local `/hooks/codex` receiver. Opt in via `~/.codex/config.toml` (and trust it once in Codex `/hooks`):
  ```toml
  [features]
  hooks = true

  [[hooks.PermissionRequest]]
  [[hooks.PermissionRequest.hooks]]
  type = "command"
  command = ["node", "/abs/path/matrix/packages/cli/dist/index.js", "hook", "codex"]
  ```
  You can add the same command hook blocks for `UserPromptSubmit`, `PreToolUse`, `PostToolUse`, `Stop`, and `SessionEnd`. This enables sub-second `waiting_approval` cards and status transitions; without hooks, timeline / tool / usage projection and retry notices still work out of the box.
- **Custom Codex home**: pass `--codex-home <dir>` to `agent-node` or set `CODEX_HOME`; Matrix resolves rollout logs from that directory.

### Generic CLI & Daemons
For any arbitrary shell, test runner, or daemon, Matrix captures recent pane output via `tmux capture-pane`, strips ANSI sequences, tracks output motion (`running` vs `idle` vs `error` on pane exit), and gives you full interactive PTY control.

---

## 7. Workspace Tabs & UI Preferences

### Language & Color Themes
- Use the top-right switcher (available on the Login page, workspace header, and mobile roster header) to toggle between **English (`EN`)** and **简体中文 (`中文`)** at any time.
- Choose from 4 built-in color themes — **Midnight Sky**, **Matrix Emerald**, **Nebula Violet**, and **Daylight** — which immediately update both the UI and the live `xterm.js` terminal palette without detaching `tmux`. Preferences persist in `localStorage`.

<table>
  <tr>
    <td width="50%">
      <img src="./images/theme-matrix-zh.png" alt="Matrix Emerald theme in Simplified Chinese" />
      <p align="center"><sub>Matrix Emerald · 简体中文</sub></p>
    </td>
    <td width="50%">
      <img src="./images/theme-daylight.png" alt="Daylight light theme in English" />
      <p align="center"><sub>Daylight · English</sub></p>
    </td>
  </tr>
</table>

### Chat Console
- Send single-line or multiline prompts safely (multiline prompts use tmux bracketed paste via `load-buffer` + `paste-buffer -p` so newlines are preserved instead of prematurely submitting).
- Use the inline **Approve / Deny** banner whenever an agent pauses for permission, or hit **Stop** (`Ctrl+C`) to interrupt a runaway turn.

![Structured Chat Console](./images/workspace-chat.png)

### Web Terminal
- Full `xterm.js` PTY attached directly to `tmux attach-session`.
- Closing the browser tab or reloading detaches only the browser PTY — the `tmux` session keeps running.
- Mobile-friendly quick-key bar provides one-tap `Ctrl+C`, `Esc`, `Tab`, `↑`, `↓`, `Enter`, `y`, and `n`.

![Interactive xterm.js Web Terminal](./images/workspace-terminal.png)

### Review & Files
1. **Changed Files (Git Diff)**: Automatically refreshes when you open the tab. Inspect staged, unstaged, or untracked diffs, type feedback in the review box, and click **Send to Chat** to prefill a structured file-scoped prompt directly into the Chat Console.
2. **File Explorer**: Browse directories and preview source code, Markdown, images, or sandboxed files inside the session `cwd`. Path traversal (`../`) and symlinks escaping `cwd` are strictly rejected by `realpathSync`.
3. **Live Preview**: Lists localhost TCP ports discovered on the target Node (or lets you explicitly allow a port in `1024..65535`) and renders the app inside an embedded iframe via `/preview/:nodeId/:port/` (including WebSocket HMR for Vite/Next.js dev servers).

![Git Diff Review and Send to Chat](./images/workspace-diff.png)

---

## 8. Mobile QR Code Access

You can open Matrix on your phone in seconds without typing URLs or passwords:

1. **Make sure the Hub is reachable from your phone**:
   - **Same Wi-Fi / LAN or Tailscale**: start the Hub listening on `0.0.0.0`:
     ```bash
     node packages/cli/dist/index.js hub start --host 0.0.0.0 --port 7777
     ```
   - **Public HTTPS (Caddy / Cloudflare Tunnel / Tailscale Funnel)**: keep `--host 127.0.0.1` and open Matrix through your HTTPS domain (or paste your public domain into **Custom / Public HTTPS URL** inside the QR modal).
2. Click **Phone QR** in the top bar of the desktop Web UI.
3. Choose between two modes:
   - **One-Tap Login** *(default)*: mints a single-use **120-second** login token encoded in the URL hash fragment (`/#mobile_token=...&session=...`). Scanning signs your phone into an `HttpOnly; SameSite=Strict` session cookie and immediately scrubs the hash from browser history. Because hash fragments are never sent to HTTP servers or reverse proxies, the token never lands in access logs.
   - **URL Only**: encodes only the Hub URL (and optional session deep link) so the phone uses standard password sign-in.
4. *(Optional)* Keep **Jump directly to current session** checked to open the active agent conversation immediately on your phone.

<table>
  <tr>
    <td width="54%">
      <img src="./images/mobile-qr-access.png" alt="Mobile QR Code Access modal" />
      <p align="center"><sub>Desktop <strong>Phone QR</strong> modal with LAN / Tailscale / HTTPS selector</sub></p>
    </td>
    <td width="23%">
      <img src="./images/mobile-roster.png" alt="Mobile Roster view" />
      <p align="center"><sub>Mobile Roster</sub></p>
    </td>
    <td width="23%">
      <img src="./images/mobile-chat.png" alt="Mobile Chat Console view" />
      <p align="center"><sub>Mobile Chat &amp; Approval</sub></p>
    </td>
  </tr>
</table>

> **Loopback warning**: If the Hub was started with `--host 127.0.0.1` and you are not behind a reverse proxy, the modal detects this automatically and displays a one-click copyable `--host 0.0.0.0` restart command.

### Troubleshooting Mobile Connections
- **Multiple interfaces / VPN active**: Matrix filters out fake-IP / virtual interface noise (e.g. Clash/Surge `198.18.0.0/15`) and now **prefers a reachable Tailscale address (`100.x.y.z:7777`) by default in the Phone QR modal**, so a phone on the same tailnet can connect even when it is not on the Hub's Wi-Fi. Other LAN/Wi-Fi candidates remain available as chips for manual switching.
- **Page unreachable on phone**: Confirm the Hub was started with `--host 0.0.0.0`, that your phone is on the same Wi-Fi (without AP isolation) or the same Tailscale tailnet, and that your OS firewall allows TCP `7777`.
- **Add to Home Screen (PWA)**: In iOS Safari (**Share → Add to Home Screen**) or Android Chrome (**Install app**), you can pin Matrix as a full-screen mobile app.

### Mobile App (QR Pairing · Tailscale-Ready)

Matrix ships a Capacitor-based iOS / Android shell (`packages/mobile`) that reuses the existing Web console and adds native camera QR scanning, a saved-Hubs list, Android hardware back-button handling, status-bar theme sync, `matrix://pair` deep links, and safe-area polish.

#### Build & Run

```bash
pnpm install && pnpm build
cd packages/mobile
npx cap sync
npx cap open ios      # Choose a simulator / device in Xcode
npx cap open android  # Open in Android Studio
```

> The iOS project uses Swift Package Manager (no CocoaPods required). Configure your signing team in Xcode before running on a physical device.

#### Pairing Steps (Including Tailscale)

1. Make sure your computer and phone are signed into the same **Tailscale tailnet** (or the same Wi-Fi) and start the Hub with `--host 0.0.0.0`:
   ```bash
   node packages/cli/dist/index.js hub start --host 0.0.0.0 --port 7777
   ```
2. On desktop, click **Phone QR**. The modal now automatically selects a reachable **Tailscale address (`http://100.x.y.z:7777`)** when available, so the QR code points there by default; you can still switch to a LAN chip or a custom HTTPS domain.
3. Open the Matrix app and tap **Open Camera Scanner**, then scan the QR. The app parses the pairing payload, probes `/api/health`, saves the Hub to **Saved Hubs**, and navigates to the Hub inside the WebView where the existing one-time `mobile_token` flow signs you in (and jumps to the selected session if included).
4. Next time you open the app, tap any entry under **Saved Hubs** to reconnect in one tap; Tailscale addresses display a `Tailscale` badge.

#### Tailscale Notes

- **No public IP or port forwarding required**: Tailscale encrypts transport end-to-end with WireGuard, so a phone on cellular or a remote Wi-Fi can reach `100.x.y.z:7777` as long as Tailscale is connected.
- **HTTPS / MagicDNS recommended**: run `tailscale serve --bg 7777` on the Hub host, then use `https://<machine>.<tailnet>.ts.net` in the QR modal's custom HTTPS field (or enter it manually in the app).
- **If Hub listens on `127.0.0.1` only**: Tailscale cannot reach port `7777` — restart with `--host 0.0.0.0` or use `tailscale serve`. Verify reachability from the phone's browser via `http://100.x.y.z:7777/api/health`.
- **Permissions**: iOS prompts for Local Network access the first time you reach a LAN address; iOS/Android prompt for camera access on first scan.

---

## 9. Connecting Remote Machines (Including Tailscale Pairing)

### Option A: One-Click Pairing in Web UI — Connected Machines (Nodes) (Recommended)

1. Click the **Server icon** in the sidebar header to open **Connected Machines (Nodes)**.
2. Enter a name for the new remote machine (e.g. `gpu-box`) and click **Generate Credentials**. For an existing remote node whose token was lost or needs rotation, click **New Token** on that row (the previous token is revoked immediately).
3. The modal automatically discovers reachable Hub addresses (**prioritizing Tailscale `100.x.y.z`** over Wi-Fi/LAN, with one-click address chips plus a custom `wss://` input; if the Hub only listens on `127.0.0.1`, it shows a loopback warning with a copyable `--host 0.0.0.0` restart command).
4. Copy the generated `agent-node` startup command—toggle between **Quick Start (Foreground)** and **Background Daemon (`.env` · Recommended)** so tokens never appear in `ps`, alongside a one-line `curl /api/health` connectivity check.
5. Paste and run the command inside the built `matrix` repository on your remote machine. As soon as `agent-node` connects, the machine turns green (**online**) in the modal and all of its `tmux` windows appear in the Roster.

### Option B: CLI Pairing (Headless Servers)

1. On the Hub host:
   ```bash
   node packages/cli/dist/index.js node pair --name workstation-linux
   ```
   Save the printed `Node ID` and `Token` (the raw token is shown only once; the Hub stores only its SHA-256 hash).
2. On the remote machine (ensure `tmux`, `git`, and Node `>=22.15` are installed, and Matrix is built):
   ```bash
   node packages/cli/dist/index.js node start \
     --hub wss://hub.example.com/ws/node \
     --node-id node_xxxxxxxx \
     --token <secret-token> \
     --name workstation-linux
   ```
3. The remote daemon reconnects automatically with exponential backoff if the network drops or the Hub restarts. For 24/7 operation, install the `systemd` or `launchd` templates in [`docs/DEPLOYMENT.md`](./DEPLOYMENT.md).

### Fast Pairing Over Tailscale (No Public Domain or Port Forwarding Needed)

When both your Hub and remote machine are in the same Tailscale tailnet, WireGuard encrypts all traffic end-to-end and the remote machine needs **zero inbound ports**—it connects outbound to the Hub:

1. **On the Hub host — bind to `0.0.0.0` and generate credentials in the Web UI**:
   ```bash
   node packages/cli/dist/index.js hub start --host 0.0.0.0 --port 7777
   ```
   Open **Connected Machines (Nodes)** in the Matrix sidebar → enter your remote machine name (e.g. `gpu-box`) → click **Generate Credentials**. The modal automatically selects your Hub's Tailscale address (`ws://100.x.y.z:7777/ws/node`, verifiable via `tailscale ip -4`) and produces a ready-to-paste command.

2. **On the remote machine — build & verify connectivity**:
   ```bash
   git clone https://github.com/jtyjty99999/matrix.git
   cd matrix
   pnpm install && pnpm build

   # Verify the remote machine can reach the Hub over Tailscale (copyable from the modal)
   curl -fsS http://<hub-tailscale-ip>:7777/api/health
   # Expected: {"success":true,"data":{"status":"ok",...}}
   ```

3. **Paste and run the `agent-node` command from the modal on your remote machine**:
   - Foreground quick start:
     ```bash
     node packages/cli/dist/index.js node start \
       --hub ws://<hub-tailscale-ip>:7777/ws/node \
       --node-id node_xxxxxxxx \
       --token <token-from-step-1> \
       --name gpu-box
     ```
   - Background daemon (recommended — switch to **Background Daemon (.env)** in the modal to copy):
     ```bash
     cat <<'EOF' > ~/.agent-hub-node.env
     AGENT_HUB_WS_URL=ws://<hub-tailscale-ip>:7777/ws/node
     AGENT_NODE_ID=node_xxxxxxxx
     AGENT_NODE_TOKEN=<your-token>
     EOF
     chmod 600 ~/.agent-hub-node.env

     set -a && source ~/.agent-hub-node.env && set +a
     nohup node packages/cli/dist/index.js node start --name gpu-box > /tmp/matrix-node.log 2>&1 < /dev/null &
     ```
   Once you see `[agent-node:node_xxxxxxxx] connected to Hub`, the remote node and all of its `tmux` windows appear immediately in Matrix.

4. **Notes & Troubleshooting**:
   - **Optional `wss://` via MagicDNS**: If you prefer TLS over Tailscale, run `tailscale serve --bg 7777` on the Hub host, enter `wss://<hub-magicdns-hostname>/ws/node` into the Hub Address field in **Connected Machines (Nodes)**, and copy the updated command.
   - **Run as your regular user (never `sudo` / `root`)**: `tmux` sockets, `~/.claude`, and `~/.dsh` are isolated per OS user. Always start `node start` as the same user who runs `tmux` and your coding agents.
   - **Health check unreachable**: Confirm the Hub is not bound exclusively to `127.0.0.1`, that the Hub host firewall allows inbound TCP `7777` for `node`, and that your Tailscale ACLs allow traffic between both devices.

---

## 10. Terminal Persistence & Post-Reboot On-Demand Recovery

Matrix persists every `tmux` **window** (not just top-level sessions) into a durable **Terminal Ledger** inside Hub SQLite (`terminal_records`). When a machine reboots and `tmux` disappears, your saved workspace stays intact so you can selectively bring back only what you need without rebuilding from memory.

### What Is Automatically Persisted (Zero Config)
- **Window & Repository Context**: working directory (`cwd`), Git branch (`.git/HEAD`, including worktrees), `tmux` session & window names, custom display name, group, note, and pinned favorite status.
- **Command History & Last Output Snapshot**:
  - Foreground process commands discovered from each pane's process tree (servers, LLM runtimes, build/test runners, Agents) plus commands launched or sent through Matrix.
  - Cleaned 20-line trailing terminal output snapshot and discovered listening localhost ports.
  - All recorded commands and snapshots pass through automatic credential redaction (`*_KEY=`, `*_TOKEN=`, `*_SECRET=`, `PASSWORD=`, `Bearer ...`, `--token`, `sk-...`, `ghp_...`).
- **Agent Resume Metadata**: external session IDs and safe CLI flags for Claude Code (`claude --resume '<id>'`), OpenAI Codex CLI (`codex resume '<id>'`), and DeepSeek Harness (`dsh --profile '<profile>' --resume '<id>'`).

### Reboot Lifecycle & On-Demand Recovery
1. **Before Reboot**: Edit titles, organize windows into custom **Groups**, add recovery notes, or switch the Roster between **By Node** and **By Group**.
2. **After Reboot**: Online nodes report their current `tmux` windows. Previously running windows that no longer exist smoothly transition from `live` → **`recoverable`** (never silently deleted).
3. **Selective Recovery**: Open **Recovery** from the sidebar or the post-reboot banner:
   - Inspect each saved window's directory, Git branch, recent command history, and last output snapshot.
   - **Single-window restore**:
     - For **Claude Code / Codex / `dsh`** records: click **Resume Agent** to recreate the window in its original directory and resume the conversation, or **Open Directory Shell** / **Edit & Restore**.
     - For **Shells / Services**: defaults safely to **Open Directory Shell** (avoiding accidental port collisions or GPU OOM), with optional **Rerun Last Command** or per-command **Run** from history.
   - **Batch selective restore**: check only the windows you currently need, choose whether to **Merge into original tmux sessions** (default) or create **Separate tmux sessions**, and keep **Also rerun last command for non-Agent shells** unchecked unless desired.
   - Restored windows are tagged with `@agent_hub_record_id` so Matrix rebinds them back to their original record (`live`) with zero duplicate entries.

### Optional: Instant Short-Command Shell Hook (`zsh` / `bash`)
By default, Matrix captures long-running foreground processes and commands sent from the Web UI with zero shell configuration. To also capture sub-second interactive shell commands (like `git status` or `curl`) per window, Matrix injects `AGENT_HUB_SHELL_HOOK_URL` and `AGENT_HUB_HOOK_SECRET` into managed windows. Add the following optional snippet to `~/.zshrc`:

```zsh
# Optional Matrix shell command history hook (loopback only, secret-authenticated)
_matrix_preexec() {
  [[ -n "${AGENT_HUB_SHELL_HOOK_URL:-}" && -n "${AGENT_HUB_HOOK_SECRET:-}" ]] || return 0
  local cmd="$1"
  [[ -n "$cmd" ]] || return 0
  (
    curl -sS --max-time 0.4 -X POST "$AGENT_HUB_SHELL_HOOK_URL" \
      -H "Content-Type: application/json" \
      -H "X-Agent-Hook-Secret: $AGENT_HUB_HOOK_SECRET" \
      --data-binary "$(node -e 'process.stdout.write(JSON.stringify({command:process.argv[1],cwd:process.cwd()}))' "$cmd")" \
      >/dev/null 2>&1 &
  )
}
autoload -Uz add-zsh-hook
add-zsh-hook preexec _matrix_preexec
```

