# Matrix Roadmap

Matrix starts with a solid, security-hardened MVP (`v0.1.0`) covering multi-machine `tmux` session durability, native Claude Code & DeepSeek Harness (`dsh`) adapters, mobile/desktop Web Console, Git review loop, and Live Web Preview Proxy.

Below is the planned evolution toward a full-featured **AI Engineering Organization Control Plane**.

---

## v0.2 — Multi-Machine Polish & Developer Ergonomics (Next)

- **Mobile App with QR Scan Pairing (iOS / Android)**: Capacitor 9 hybrid app reusing the existing React Web UI, with a bundled pairing shell (camera QR scanner for the desktop "Phone QR" code, manual Hub address entry, saved Hubs list, `/api/health` probe) and native enhancements (scan-to-switch Hub, Android hardware back button, status-bar theme sync, `matrix://pair` deep links, safe-area/dvh mobile polish); Phase 2 adds native push notifications and long-lived device refresh tokens. See the full technical design in [`docs/roadmap/mobile-app-design.md`](./docs/roadmap/mobile-app-design.md).
- **Local Desktop App with Floating Summon Widget**: macOS / Windows / Linux desktop shell (Electron) that hosts a **desktop-floating orb/pill widget** — always-on-top, draggable, edge-snapping, showing live fleet attention (waiting-approval / error / running badges). **Click the orb (or press the global hotkey) to summon/dismiss the main Matrix workspace**, with system tray, native notifications, launch-at-login, and managed local Hub lifecycle (or remote Hub profile). See the full design proposal in [`docs/roadmap/desktop-app-design.md`](./docs/roadmap/desktop-app-design.md).
- **Pluggable Session Backends & Rex Support (Phase 0 & Phase 1 Shipped; Phase 2 Next)**:
  - *Shipped*: `SessionBackendDriver` + `TerminalStreamDriver` abstraction, native **Rex 1.0.1** driver (multi-block tiled discovery, `rex events --json` push updates, `block call process`/`title`, OSC 7501/7577 status & resume records, truecolor `Rex VT` terminal stream, one-click **Focus in Rex**), dual-backend coexistence (`--backend auto|tmux|rex|all`), and per-node **Rex / tmux** backend picker in Create Session.
  - *Next (Phase 2)*: Native Rex Server Unix Socket streaming driver for zero-polling interactive Web Terminal without `node-pty`. See [`docs/roadmap/rex-backend-design.md`](./docs/roadmap/rex-backend-design.md).
- **Multi-Pane & Window Support**: Inspect and switch between multiple `tmux` windows/panes inside a single session, plus side-by-side Chat + Terminal split view on wide screens.
- **Enhanced Diff & File Review**:
  - Inline line-level diff annotations (click any diff line number to attach a comment directly to that hunk).
  - Stage / unstage / revert individual files and quick commit helper from the Review tab.
  - Syntax highlighting for code previews & diffs (Shiki / Prism).
- **Wildcard Subdomain Preview Routing**: Optional `AGENT_HUB_PREVIEW_DOMAIN` (`<port>-<nodeId>.preview.example.com`) so SPAs using root-relative `/assets/*` paths work without base-path rewriting.
- **Session Templates & Project Bookmarks**: Save reusable launch profiles (machine + repo + agent flags + env + worktree prefix) for one-click spawning.
- **PWA Push Notifications**: Browser Web Push notifications when any agent enters `waiting_approval` or `error` while the tab is backgrounded.

---

## v0.3 — IM & Mobile Notification Bridges

Built directly on top of Matrix Hub's append-only `EventBus` and `event_log`:

- **Two-Way IM Integrations**: Official bot connectors for **Feishu / Lark**, **Slack**, **Telegram**, **WeCom**, and **Discord**.
- **Approve from Chat**: Receive rich cards when an agent requests permission (`PermissionRequest` / `approval/asked`) or finishes a milestone, and reply `approve`, `deny`, or follow-up instructions straight from your phone's IM app.
- **Daily / Shift Digests**: Automated summaries of token spend, commits produced, open diffs, and stalled agents across all machines.

---

## v0.4 — Multi-Agent Orchestration & Fleet Automation

- **Agent-to-Agent Handoffs & Supervision**: Allow a "Lead / Reviewer Agent" to inspect another session's timeline/diff via Hub API and post review comments or follow-up tasks automatically.
- **Task Queue & Cron Dispatch**: Schedule recurring maintenance agents (nightly test triage, dependency audits, benchmark runs) across idle worker nodes with budget & runtime guardrails.
- **Cross-Machine Fleet Telemetry**: Live CPU / RAM / GPU utilization per Node, per-session token & cost analytics, and searchable cross-session transcript archive.
- **Webhook & REST Automation API**: Scoped personal access tokens for CI/CD pipelines (e.g., auto-spawn a fix agent on GitHub PR review comment or failed CI run).

---

## v0.5 — Broad Ecosystem & Team Collaboration

- **Additional Native Agent Adapters**: First-class structured adapters for **OpenAI Codex CLI**, **OpenCode**, **Gemini CLI**, and **Aider**, plus a documented Adapter Plugin SDK. See the Codex adapter design in [`docs/roadmap/codex-adapter-design.md`](./docs/roadmap/codex-adapter-design.md) (rollout JSONL tailing, token usage, `codex resume` recovery, optional hooks bridge, and managed `codex app-server` mode).
- **Multi-User RBAC & SSO**: Team roles (Owner / Operator / Viewer), OIDC / GitHub OAuth / Passkey (WebAuthn) login, and shared read-only session links for live pair-reviewing.
- **Audit & Compliance**: Immutable session action audit trail, secret-redaction filters on transcripts and terminal snapshots, and optional mTLS for Hub ↔ Node tunnels.

---

Have a feature idea or adapter request? Open an issue at [github.com/jtyjty99999/matrix/issues](https://github.com/jtyjty99999/matrix/issues).
