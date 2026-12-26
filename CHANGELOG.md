# Changelog

All notable changes to **Matrix (Agent Hub)** will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

### Added
- **Pluggable Session Backends & Native Rex Support (`@agent-hub/node`, `@agent-hub/cli`, `@agent-hub/web`)**:
  - Abstracted `SessionBackendDriver` + `TerminalStreamDriver` with `--backend auto|tmux|rex|all` (`AGENT_HUB_BACKEND`, `--rex-server`, `--rex-bin`), plus `CompositeBackendDriver` so `tmux` and `Rex` sessions coexist seamlessly on the same machine.
  - Built `RexDriver` against live Rex 1.0.1 (API rev 31), embracing Rex's native architecture: multi-block tiled pane discovery (`com.superlogical.terminal`), `rex events --json` push updates, `block call process` / `title`, OSC 7501 `program_status` → Matrix status state machine, OSC 7577 `program_resume_records` → Terminal Ledger fallback resume command, macOS `Rex.app` CLI auto-discovery, and secret-free `--env` + atomic `~/.agent-hub/rex-meta.json` sidecar metadata.
  - Built `RexTerminalStreamDriver` (truecolor `rex capture --format=vt --trim` + interactive `rex send` / `rex send-key` + `block call resize`, zero `node-pty` required) and Web UI `Rex` badges + one-click **Focus in Rex** toolbar button.
  - Advertised per-node available session backends (`NodeSummary.backends`) and added a **Rex / tmux** backend picker in **Create Session** modal (with node-aware fallback and explicit routing in `CompositeBackendDriver`).
- **Terminal Ledger & Post-Reboot On-Demand Recovery**: Window-level `terminal_records` SQLite ledger (migration v2) capturing `cwd`, Git branch, command history (process tree + optional `preexec` shell hook with credential redaction), output snapshots, listening ports, and one-click `claude --resume` / `dsh --resume` / `codex resume` recovery (single & batch).
- **Web Remote Node Pairing & Tailscale Support**: One-click remote node pairing credential generator and token rotation (`POST /api/nodes/:nodeId/rotate-token`) in **Connected Machines (Nodes)** with auto-detected Tailscale/LAN Hub addresses and copyable foreground/`.env` background `agent-node` startup commands.
- **Native OpenAI Codex CLI Adapter (`@agent-hub/node`)**: Process detection, rollout JSONL/zstd tailing (`${CODEX_HOME:-~/.codex}/sessions/**`), codex-cli `0.178` format support (`thread_settings_applied`, `token_usage_record`, array `input_text` tool outputs), TUI `Reconnecting` & sandbox escalation approval prompt detection, optional `/hooks/codex` + `agent-hub hook codex` forwarding, and `codex resume` recovery.
- **Target-Node Directory Picker**: `GET /api/nodes/:nodeId/fs/dirs` + `fs.dirs` Node RPC (bounded to `$HOME` / `--browse-root` by default) and `DirectoryPickerModal` in Create Session modal.
- **Capacitor Mobile App (`@agent-hub/mobile`)**: iOS (SPM) & Android hybrid shell with QR scan pairing (`matrix://pair` & existing desktop QR), Tailscale-first QR selection, saved Hubs list, safe-area/dvh layout, Android back button & theme-synced status bar, plus GitHub Actions CI workflow (`.github/workflows/mobile.yml`).
- **Hub Timeline Warm Cache & WebSocket Compression**: In-memory Hub `TimelineCache` (seeded on first fetch, incrementally updated via `timeline.append`, invalidated on node reconnect/removal) and `perMessageDeflate` (threshold 1 KiB) on Hub ↔ Node WebSockets, reducing remote Tailscale DERP session switching from ~6–8s to <20ms.
- **Chat Console UX**: Optimistic user-message echo on send (auto-deduplicated once real transcript arrives), loading spinner, and error retry state while fetching remote history.
- **Roadmap & Architecture Reviews**: Saved technical design proposals for pluggable Rex backend, local Desktop App with floating summon orb, Mobile App, Codex adapter, and the `2026-12-18` code review & refactor log.

### Fixed
- **Codex Adapter Reliability**:
  - Bottom-anchored sandbox approval prompt detection with ANSI stripping, restart recovery without requiring prior `activeWork`, and 6s post-approval debounce preventing stale scrollback false positives and duplicate approval cards.
  - Scoped `isRolloutOwner` strictly by normalized `cwd` so unbound Codex sessions in different directories never block each other.
  - Unwrapped nested JSON + ANSI sequences in Codex 0.178 array tool outputs, capped Codex tool output/input sizes to match Claude/DSH (`4,000` / `2,000` chars), filtered `<codex_internal_context>` per content block, and collapsed per-step `usage_summary` to one updating item per turn.
  - Added bounded `(mtimeMs, size)` cache for rollout `session_meta` headers and unified single `capturePane` per Codex poll tick.
  - Auto-upgraded `generic` tmux sessions when a real agent process (`claude`/`dsh`/`codex`) is detected; bracketed-paste (`paste-buffer -p`) for CJK/non-ASCII/multiline tmux input.
- **Mobile & Web Fixes**:
  - Eliminated cold-start `matrix://pair` deep-link redirect loop in `useNativeShell`, intercepted cross-origin external links so the Capacitor native bridge is never exposed to third-party origins, and removed static `@capacitor/barcode-scanner` import from the main Web bundle (`1,211 kB` → `864 kB`).
  - Added `/api/health` probe + native Preferences `HubStore` persistence when scanning from inside the web view, cleared stale `cwd` when switching target node in `CreateSessionModal`, and fixed relative workspace links/assets in `FilesTab`.
- **Module Refactoring**: Extracted `runtime-rpc.ts`, `hooks/hook-router.ts`, `codex-tui-inspector.ts`, `codex-sanitize.ts`, and split `adapters.test.ts` so all production modules stay under the 800-line ceiling.

## [0.1.0] - 2026-12-12

### Added
- **Monorepo & Shared Contracts (`@agent-hub/shared`)**
  - Strict TypeScript ESM pnpm workspace (`shared`, `node`, `hub`, `web`, `cli`).
  - Canonical domain schemas (`NodeSummary`, `SessionSummary`, `TimelineItem`, `GitStatusResult`, `GitDiffResult`, `FileEntry`, `FileContent`, `DiscoveredPort`) validated with Zod.
  - 9-byte binary frame protocol codec (`PTY_DATA`, `PROXY_HTTP_REQ`, `PROXY_HTTP_RES`, `PROXY_WS_DATA`) for multiplexed Hub ↔ Node streaming.
  - Pure immutable session status priority state machine (`offline > waiting_approval > error > running > idle`) and timeline item merger.
- **Node Runtime (`@agent-hub/node`)**
  - `tmux`-first session driver with discovery, create/adopt/rename/kill, optional `git worktree` isolation, and bracketed-paste safe multiline input.
  - `node-pty` attach/detach/resize lifecycle manager keeping `tmux` sessions alive across browser disconnects.
  - Native transcript adapters for **Claude Code** (PID registry + JSONL incremental tail + local loopback HTTP Hook server), **DeepSeek Harness (`dsh`)** (concatenated `.jsonl.zstd` incremental decompression with torn-frame recovery), and **Generic / Daemon** sessions.
  - `realpathSync`-sandboxed File Explorer and Git status/diff workspace services.
  - Localhost listening port discovery (`lsof`) and HTTP/WebSocket local proxy forwarder (with connect-phase WebSocket frame queueing).
  - Outbound `WsNodeClient` with exponential backoff, heartbeat, RPC correlation, and binary stream multiplexing.
- **Hub Control Plane (`@agent-hub/hub`)**
  - Fastify server with Node 24 native `node:sqlite` (WAL mode) persistence and append-only `EventBus` audit/pub-sub log.
  - Unified `NodeRegistry` supporting both embedded local Node (`InProcessNodeConnection`) and remote worker Nodes (`/ws/node`).
  - Full REST API for auth, nodes, sessions, timelines, inputs, actions, files, Git status/diff, ports, and recent events.
  - Real-time browser WebSockets (`/ws/events` live roster/timeline sync and `/ws/terminal/:sessionId` bidirectional PTY bridge).
  - Authenticated Live Web Preview Proxy (`/preview/:nodeId/:port/*`) supporting HTTP and WebSocket upgrades (Vite HMR) over the Node tunnel.
- **Responsive Web Dashboard PWA (`@agent-hub/web`)**
  - Employee Roster with Needs-Attention bar, Node grouping, search/status filtering, one-click `Adopt` for untracked `tmux` sessions, Create Session modal (presets + Git worktree), and Nodes pairing modal.
  - Structured Chat Console with DOMPurify-sanitized Markdown, collapsible thinking & tool calls, and inline Approve/Deny/Interrupt controls.
  - Interactive `xterm.js` Web Terminal with `FitAddon`, debounced `ResizeObserver`, and mobile quick-key strip.
  - Review & Files panel with auto-refreshing Git Diff + **"Comment → Send to Chat"**, File Explorer/Preview, and Live Web Preview iframe.
- **CLI & Deployment Kit (`@agent-hub/cli`, `deploy/`, `site/`)**
  - `agent-hub` CLI supporting `init`, `hub start`, `node pair`, and `node start`.
  - Production deployment templates for Caddy, Cloudflare Tunnel, Linux `systemd`, and macOS `launchd`.
  - Static bilingual (EN / 中文) official website in `site/` with GitHub Pages workflow.

### Security
- `scrypt` password hashing with timing-safe comparison.
- `HttpOnly; Secure; SameSite=Strict` session cookies and mandatory `X-CSRF-Token` verification.
- Single-use 30-second purpose-scoped WebSocket tickets and strict `Origin` header validation.
- Login brute-force and API rate limiting (`@fastify/rate-limit`).
- `realpathSync` filesystem containment preventing directory traversal and symlink escapes.
- Preview Proxy cookie isolation stripping Hub session cookies and `Authorization` headers upstream, blocking upstream `Set-Cookie`, and enforcing `CSP: frame-ancestors 'self'` + `X-Content-Type-Options: nosniff`.

### Testing & Verification
- 15 Vitest test suites (43 tests) passing at **83.26% line coverage**, including real isolated `tmux` + `node-pty`, zstd torn-frame recovery, security hardening, and two-process Hub ↔ remote Node tunnel integration tests.
- Playwright end-to-end smoke test verifying login, tmux session creation, terminal persistence across reload, Git diff review-to-chat loop, and Live Web Preview proxy rendering.
