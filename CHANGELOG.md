# Changelog

All notable changes to **Matrix (Agent Hub)** will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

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
