# Matrix Public Deployment & Security Guide

> **English** · [简体中文](./DEPLOYMENT.zh-CN.md)

Matrix is built from day one to be safely reachable over the **public internet** (from your laptop, iPad, or phone) while keeping every remote worker machine behind NAT with **zero inbound ports**.

---

## 1. Security Model Overview

Before exposing Matrix to the internet, understand its built-in defenses:

| Layer | Protection |
|---|---|
| **Authentication** | Admin password hashed with `scrypt` (random salt + `timingSafeEqual`). Sessions stored as SHA-256 hashes in SQLite. |
| **Cookies & CSRF** | `HttpOnly; Secure; SameSite=Strict` session cookies + required `X-CSRF-Token` header on all `POST`/`PATCH`/`DELETE` routes. |
| **Rate Limiting** | Login limited to 5 requests/minute per IP; general API limited to 300 requests/minute. |
| **WebSockets** | Browser WS upgrades require a single-use, purpose-scoped (`events` or `terminal`), 30-second ticket from `POST /api/auth/ws-ticket` plus strict `Origin` header matching. |
| **Remote Nodes** | Outbound-only `wss://.../ws/node` with per-node `Authorization: Bearer <nodeId>:<token>` verified against SHA-256 hashes in SQLite. |
| **Workspace Sandbox** | Every file & Git route validates paths via `fs.realpathSync` containment inside the session's `cwd`. |
| **Preview Proxy Isolation** | `/preview/:nodeId/:port/*` strips Hub session cookies and `Authorization` headers before forwarding upstream, strips upstream `Set-Cookie`, and sets `Content-Security-Policy: frame-ancestors 'self'` + `X-Content-Type-Options: nosniff`. |

> **Rule of thumb:** Always terminate TLS (`https://` / `wss://`) in front of Matrix Hub, keep Hub bound to `127.0.0.1:7777`, and pass `--secure-cookies` + `AGENT_HUB_ALLOWED_ORIGINS=https://hub.example.com`.

---

## 2. Starting Hub for Production

```bash
export AGENT_HUB_ALLOWED_ORIGINS="https://hub.example.com"
export AGENT_HUB_SECURE_COOKIES="true"

node packages/cli/dist/index.js hub start \
  --host 127.0.0.1 \
  --port 7777 \
  --secure-cookies
```

*(Pass `--no-local-node` if your Hub runs on a lightweight VPS that shouldn't host coding agents itself.)*

---

## 3. Exposing the Hub over HTTPS

### Option A: Caddy (Automatic Let's Encrypt HTTPS)

Copy `deploy/Caddyfile`, replace `hub.example.com` with your domain, and reload Caddy:

```caddyfile
hub.example.com {
  encode zstd gzip

  reverse_proxy 127.0.0.1:7777 {
    header_up Host {host}
    header_up X-Real-IP {remote_host}
    header_up X-Forwarded-Proto {scheme}
  }
}
```

Caddy automatically handles HTTPS certificates and WebSocket upgrades for `/ws/node`, `/ws/events`, `/ws/terminal/*`, and `/preview/*`.

### Option B: Cloudflare Tunnel (Zero Open Ports on Hub)

Use `deploy/cloudflared-config.yml` to expose a home server or private machine without opening router ports:

```bash
cloudflared tunnel login
cloudflared tunnel create matrix-hub
cloudflared tunnel route dns matrix-hub hub.example.com
# Edit deploy/cloudflared-config.yml with your tunnel UUID and credentials path
cloudflared tunnel --config deploy/cloudflared-config.yml run matrix-hub
```

### Option C: Tailscale / Tailscale Funnel

- **Private Tailnet access (zero public exposure)**:
  ```bash
  tailscale serve --bg http://127.0.0.1:7777
  ```
- **Public HTTPS access via Tailscale Funnel**:
  ```bash
  tailscale funnel --bg http://127.0.0.1:7777
  ```

---

## 4. Running 24/7 Remote Worker Nodes

### Linux (`systemd --user`)

1. Copy `deploy/agent-node.service` to `~/.config/systemd/user/agent-node.service`.
2. Fill in `AGENT_HUB_WS_URL`, `AGENT_NODE_ID`, `AGENT_NODE_TOKEN`, and verify `ExecStart` points to your built CLI (e.g. `/usr/bin/env node /path/to/matrix/packages/cli/dist/index.js node start`).
   - *(Optional — Session Backend)*: By default (`AGENT_HUB_BACKEND=auto`), the daemon manages both **Rex** (when installed and running) and **`tmux`**. Set `AGENT_HUB_BACKEND=rex` (plus optional `AGENT_HUB_REX_SERVER` / `AGENT_HUB_REX_BIN`) for a pure-Rex worker, or `AGENT_HUB_BACKEND=tmux` to stick strictly to `tmux`.
3. Enable & start:
   ```bash
   systemctl --user daemon-reload
   systemctl --user enable --now agent-node
   loginctl enable-linger "$USER"   # Keep running after SSH logout
   ```

### macOS (`launchd`)

1. Copy `deploy/com.agent-hub.node.plist` to `~/Library/LaunchAgents/com.agent-hub.node.plist`.
2. Fill in `AGENT_HUB_WS_URL`, `AGENT_NODE_ID`, `AGENT_NODE_TOKEN`, and the path to `node` + `packages/cli/dist/index.js`.
   - *(Optional — Rex on macOS)*: Matrix automatically discovers `/Applications/Rex.app/Contents/Helpers/Rex Server.rex/Contents/MacOS/rex` when `AGENT_HUB_BACKEND=auto` (default) or `rex`. Override with `AGENT_HUB_REX_BIN` / `AGENT_HUB_REX_SERVER` if you use a custom Rex server or install path.
3. Load the agent:
   ```bash
   launchctl load -w ~/Library/LaunchAgents/com.agent-hub.node.plist
   ```
4. Inspect logs at `/tmp/agent-hub-node.out.log` and `/tmp/agent-hub-node.err.log`.

---

## 5. Production Hardening Checklist

- [ ] Use a unique, high-entropy admin password (`>= 16` chars).
- [ ] Set `AGENT_HUB_ALLOWED_ORIGINS` explicitly to your exact `https://` origin(s).
- [ ] Enable `--secure-cookies` and verify cookies show `HttpOnly; Secure; SameSite=Strict`.
- [ ] Keep Hub bound to `127.0.0.1` behind TLS termination.
- [ ] Pair each worker machine with its own dedicated Node ID & token so any compromised machine can be revoked individually via the **Nodes** modal.
- [ ] Back up `~/.agent-hub/hub.sqlite` periodically if you rely on long-term audit history.
