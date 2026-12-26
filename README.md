# Matrix — Multi-Machine Coding Agent Session Manager

<p align="center">
  <strong>English</strong> · <a href="./README.zh-CN.md">简体中文</a>
</p>

> **The PI / Tech Lead console for your 24/7 coding-agent fleet.**  
> Orchestrate, converse with, review, and live-preview long-lived **Claude Code**, **OpenAI Codex CLI**, **DeepSeek Harness (`dsh`)**, generic CLI agents, and background daemons across every machine — from desktop or phone.

[![TypeScript](https://img.shields.io/badge/TypeScript-5.8-3178C6?logo=typescript&logoColor=white)](https://www.typescriptlang.org/)
[![Node.js](https://img.shields.io/badge/Node.js-%E2%89%A522.15%20%7C%2024-339933?logo=node.js&logoColor=white)](https://nodejs.org/)
[![License: MIT](https://img.shields.io/badge/License-MIT-0EA5E9.svg)](#license)

- **Official Website**: [`site/`](./site/index.html) (GitHub Pages ready at `https://jtyjty99999.github.io/matrix/`)
- **Usage Guide**: [`docs/USAGE.md`](./docs/USAGE.md) ([简体中文](./docs/USAGE.zh-CN.md))
- **Public Deployment & Security Guide**: [`docs/DEPLOYMENT.md`](./docs/DEPLOYMENT.md) ([简体中文](./docs/DEPLOYMENT.zh-CN.md))
- **Changelog**: [`CHANGELOG.md`](./CHANGELOG.md)
- **Roadmap**: [`ROADMAP.md`](./ROADMAP.md)

---

## Why Matrix?

Modern coding agents are no longer disposable one-shot prompts — they are **24/7 digital employees** running across your laptop, Mac Studio, Linux GPU workstations, and cloud VMs. Matrix unifies all of them into a single command center without replacing your local terminal workflow:

- **Pluggable `tmux` & Native Rex Backends (`attach`, not `resume`)**: Every session runs inside a durable **`tmux`** window or native **Rex 1.0+** block on its host machine — or both side by side (`--backend auto|tmux|rex|all`). Close your browser, switch from laptop to phone, or restart the Hub — your agents never die. Matrix embraces each backend's native strengths: `tmux` window-level PTY attach & multi-window layouts alongside Rex tiled multi-block discovery, `rex events --json` push updates, OSC 7501/7577 status & resume records, truecolor `Rex VT` terminal streaming, one-click **Focus in Rex**, and per-node **Rex / tmux** selection when creating sessions.
- **Reboot-Safe Terminal Ledger & On-Demand Recovery**: Stop putting off machine reboots just because you have dozens of `tmux` windows open. Matrix continuously persists every `tmux` window's working directory (`cwd`), Git branch/worktree, custom title, group, note, secret-redacted command history, last output snapshot, listening ports, and Agent resume metadata (`claude --resume` / `codex resume` / `dsh --profile ... --resume`) to Hub SQLite. After a reboot, vanished windows become **Recoverable** instead of disappearing — inspect what was running and **selectively restore** single or batched windows on demand (safe directory shell by default for services, one-click `--resume` for Agents, and layout preservation inside the original `tmux` session).
- **Structured Chat Console + Real Terminal**: Read clean Markdown responses, collapsible reasoning/thinking blocks, paired tool calls, and inline **Approve / Deny / Stop** prompts projected directly from native CLI logs (**Claude Code** JSONL + HTTP Hooks, **OpenAI Codex CLI** rollout JSONL with 0.178+ support and retry visibility, **DeepSeek Harness `dsh`** concatenated `.jsonl.zstd` with torn-frame recovery) — or jump straight into an interactive `xterm.js` PTY terminal with a mobile quick-key strip.
- **Built-in Code Review & Live Web Preview**: Inspect workspace Git diffs and send line/file feedback directly back to the agent (**"Comment → Send to Chat"**), browse files through a `realpathSync`-sandboxed explorer, and interact with dev servers running on remote worker machines via the authenticated **Live Web Preview Proxy** (`/preview/:nodeId/:port/*`, supporting HTTP & WebSocket HMR).
- **Mobile QR Code One-Tap Access**: Click **Phone QR** in the top bar to generate an offline SVG QR code with automatic LAN / Tailscale / public HTTPS URL detection and a single-use 120-second hash-fragment quick-login token — jump straight into the active session from your phone without typing passwords.
- **Zero-Inbound-Port Multi-Machine Mesh**: Remote worker machines run `agent-node` and dial **outbound** over TLS WebSocket (`wss://.../ws/node`) to your central Hub. Works identically over localhost, LAN, Tailscale, Cloudflare Tunnel, or public HTTPS behind Caddy.

---

## Product Screenshots

### Multi-Machine Employee Roster & Structured Chat Console
Monitor all `tmux` agents across Mac / Linux machines, surface approval prompts in the **Needs Attention** bar, inspect collapsible reasoning & tool calls, and approve/deny in one click:

![Matrix Employee Roster and Structured Chat Console](./docs/images/workspace-chat.png)

### Interactive Web Terminal (`xterm.js`) & Git Diff Review Loop
<table>
  <tr>
    <td width="50%">
      <img src="./docs/images/workspace-terminal.png" alt="Interactive xterm.js Web Terminal attached to tmux" />
      <p align="center"><sub><strong>Web Terminal</strong> — direct <code>tmux attach-session</code> PTY with mobile quick-key strip</sub></p>
    </td>
    <td width="50%">
      <img src="./docs/images/workspace-diff.png" alt="Git Diff Review and Send to Chat" />
      <p align="center"><sub><strong>Review &amp; Files</strong> — unified Git Diff with one-click <em>Comment → Send to Chat</em></sub></p>
    </td>
  </tr>
</table>

### Scan-to-Phone Mobile Access & Responsive Mobile PWA
<table>
  <tr>
    <td width="54%">
      <img src="./docs/images/mobile-qr-access.png" alt="Mobile QR Code Access modal with LAN and Tailscale URLs" />
      <p align="center"><sub><strong>Phone QR</strong> — auto-discovered LAN / Tailscale / HTTPS URLs + 120s single-use login</sub></p>
    </td>
    <td width="23%">
      <img src="./docs/images/mobile-roster.png" alt="Mobile Employee Roster view" />
      <p align="center"><sub><strong>Mobile Roster</strong></sub></p>
    </td>
    <td width="23%">
      <img src="./docs/images/mobile-chat.png" alt="Mobile Chat Workspace with Approve/Deny controls" />
      <p align="center"><sub><strong>Mobile Chat</strong></sub></p>
    </td>
  </tr>
</table>

### Bilingual UI (EN / 简体中文) & 4 Color Themes
<table>
  <tr>
    <td width="50%">
      <img src="./docs/images/theme-matrix-zh.png" alt="Simplified Chinese UI with Matrix Emerald theme" />
      <p align="center"><sub><strong>Matrix Emerald · 简体中文</strong></sub></p>
    </td>
    <td width="50%">
      <img src="./docs/images/theme-daylight.png" alt="Daylight light theme" />
      <p align="center"><sub><strong>Daylight · English</strong></sub></p>
    </td>
  </tr>
</table>

---

## Architecture

```text
  Desktop / Mobile PWA (React 19 + Tailwind v4 + xterm.js)
        │  HTTPS (HttpOnly SameSite=Strict Cookie + CSRF + Single-Use WS Ticket)
        ▼
  ┌─────────────────────────────────────────────────────────────────────┐
  │  Matrix Hub  (@agent-hub/hub · Fastify + node:sqlite WAL)           │
  │  • Auth, Rate Limits, Origin Enforcement, EventBus + Audit Log      │
  │  • Terminal Ledger (window-level persistence & on-demand recovery)  │
  │  • /api/* REST  ·  /ws/events  ·  /ws/terminal  ·  /preview/:n/:p/* │
  │  • Embedded Local Node (InProcess)  +  /ws/node Remote Tunnel Mux   │
  └──────────────────────┬──────────────────────────────┬───────────────┘
                         │ In-Process                   │ Outbound wss:// (Bearer SHA-256)
                         ▼                              ▼
           ┌──────────────────────────┐    ┌──────────────────────────┐
           │  Local Machine (Node)    │    │  Remote GPU / VM (Node)  │
           │  • tmux + Rex 1.0+ drv   │    │  • tmux + Rex 1.0+ drv   │
           │  • Claude/Codex/dsh Adpt │    │  • Claude/Codex/dsh Adpt │
           │  • Redacted Cmd Tracker  │    │  • Redacted Cmd Tracker  │
           │  • Git + Safe File Guard │    │  • Git + Safe File Guard │
           │  • Localhost HTTP/WS Fwd │    │  • Localhost HTTP/WS Fwd │
           └──────────────────────────┘    └──────────────────────────┘
```

---

## Quick Start

### Prerequisites

- **Node.js** `>= 22.15.0` (Node 24 recommended — uses built-in `node:sqlite` and `node:zlib` Zstandard)
- **pnpm** `>= 10`
- **Session Backend (at least one)**: **`tmux`** `>= 3.2` and/or **Rex** `>= 1.0` (`Rex.app` on macOS is auto-detected; `--backend auto` manages both simultaneously)
- **`git`** `>= 2.30` (for Git Diff Review and Git Worktree isolation)
- **Agent CLIs (optional)**: install and sign in to each CLI you plan to run on a worker machine — Claude Code (`claude`), OpenAI Codex CLI (`npm install -g @openai/codex` + `codex login`), or DeepSeek Harness (`dsh`).

### 1. Install & Build

```bash
git clone https://github.com/jtyjty99999/matrix.git
cd matrix
pnpm install
pnpm build
```

### 2. Initialize & Start Hub (Single Machine)

```bash
# Create admin credentials & config in ~/.agent-hub
node packages/cli/dist/index.js init \
  --username admin \
  --password "replace-with-strong-password"

# Start Hub (embedded local Node enabled by default; auto-detects Rex + tmux)
# Pass --backend rex or --backend tmux to pin a single backend
node packages/cli/dist/index.js hub start \
  --host 127.0.0.1 \
  --port 7777
```

Open **`http://127.0.0.1:7777`** in your browser and sign in.

> **Access from your phone (same Wi-Fi / Tailscale)**: start with `--host 0.0.0.0 --port 7777`, then click **Phone QR** in the top bar and scan the one-tap login QR code. See [`docs/USAGE.md#8-mobile-qr-code-access`](./docs/USAGE.md#8-mobile-qr-code-access) for details.

### 3. Connect Remote Worker Machines

1. Click the **Nodes** icon in the Web UI (or run `node packages/cli/dist/index.js node pair --name gpu-box-1`) to mint a one-time pairing token.
2. On the remote machine, start `agent-node` dialing outbound to your Hub:

```bash
node packages/cli/dist/index.js node start \
  --hub wss://hub.example.com/ws/node \
  --node-id <node-id> \
  --token <token>
```

The remote machine appears in your Employee Roster immediately with zero inbound firewall ports opened.

---

## Monorepo Layout

```text
matrix/
├── packages/
│   ├── shared/          # @agent-hub/shared — domain schemas, Zod wire protocol, 9B binary frame codec, status machine
│   ├── node/            # @agent-hub/node   — pluggable tmux & Rex 1.0+ drivers, node-pty / Rex VT stream, Claude/Codex/dsh/generic adapters, hook server, workspace sandbox, proxy forwarder
│   ├── hub/             # @agent-hub/hub    — Fastify server, SQLite WAL DB, scrypt/CSRF/WS-ticket security, Node registry, preview proxy
│   ├── web/             # @agent-hub/web    — React 19 + Vite + Tailwind v4 responsive PWA dashboard
│   └── cli/             # @agent-hub/cli    — `agent-hub` CLI (`init`, `hub start`, `node pair`, `node start`)
├── deploy/              # Caddyfile, Cloudflare Tunnel, Linux systemd & macOS launchd templates
├── docs/                # Detailed usage and public-internet deployment guides
├── site/                # Static official website (GitHub Pages ready)
└── e2e/                 # Playwright end-to-end smoke suite against real isolated tmux
```

---

## Development & Verification

```bash
pnpm typecheck          # Type-check all 5 workspace packages
pnpm build              # Build shared, node, web (Vite), hub, and cli
pnpm test               # Run all Vitest unit & integration suites
pnpm test:coverage      # Run Vitest with V8 coverage report (>83% line coverage)
pnpm test:e2e           # Run Playwright E2E smoke test against real tmux + Git + Preview Proxy
```

---

## Security Highlights

- **Browser Authentication**: `scrypt`-hashed credentials, `HttpOnly; Secure; SameSite=Strict` session cookies, mandatory `X-CSRF-Token` on all mutating endpoints, and per-route rate limiting (`5/min` on login, `300/min` on API).
- **WebSocket Hardening**: Single-use 30-second purpose-scoped WS tickets (`events` vs `terminal`) + strict `Origin` header validation.
- **Workspace Containment**: All file & Git endpoints enforce `fs.realpathSync` boundary verification inside the session `cwd`, blocking `../` traversal and symlink escapes.
- **Preview Proxy Cookie Isolation**: `/preview/:nodeId/:port/*` strips Hub session cookies and `Authorization` headers before forwarding upstream, blocks upstream `Set-Cookie`, and enforces `CSP: frame-ancestors 'self'` + `X-Content-Type-Options: nosniff`.
- **Automatic Secret Redaction in Terminal Ledger**: Before persisting command history or terminal snapshots to SQLite, Matrix automatically scrubs `*_KEY=`, `*_TOKEN=`, `*_SECRET=`, `PASSWORD=`, `Bearer ...`, `--token`, `sk-...`, and `ghp_...` values so credentials never hit disk.

> See [`docs/USAGE.md#10-terminal-persistence--post-reboot-on-demand-recovery`](./docs/USAGE.md#10-terminal-persistence--post-reboot-on-demand-recovery) for the full Reboot-Safe Recovery Center guide and optional `zsh` `preexec` shell hook.

---

## License

MIT
