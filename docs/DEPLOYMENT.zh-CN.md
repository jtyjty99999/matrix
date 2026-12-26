# Matrix 公网部署与安全指南

> [English](./DEPLOYMENT.md) · **简体中文**

Matrix 从第一天起就围绕**公网安全访问**设计：你可以随时在笔记本、iPad 或手机上通过 HTTPS 访问中心控制台，同时所有远程工作机继续藏在 NAT / 内网之后，**无需开放任何入站端口**。

---

## 1. 安全模型总览

在将 Matrix 暴露到公网前，请先了解其内置的纵深防御机制：

| 层级 | 安全机制 |
|---|---|
| **身份认证** | 管理员密码使用 `scrypt` 随机盐哈希与 `timingSafeEqual` 校验；会话令牌仅在 SQLite 中存储 SHA-256 摘要。 |
| **Cookie 与 CSRF** | 启用 `HttpOnly; Secure; SameSite=Strict` 会话 Cookie，所有 `POST` / `PATCH` / `DELETE` 接口强制校验 `X-CSRF-Token`。 |
| **速率限制** | 登录接口按 IP 限流 `5 次/分钟`，常规 API 限流 `300 次/分钟`。 |
| **WebSocket 防护** | 浏览器建立 WS 前必须通过 `POST /api/auth/ws-ticket` 换取 30 秒一次性专用票据（区分 `events` 与 `terminal`），同时强制校验 `Origin` 请求头。 |
| **远程节点隧道** | 工作机仅主动出站连接 `wss://.../ws/node`，携带独立 `Authorization: Bearer <nodeId>:<token>`，服务端比对 SHA-256 哈希。 |
| **工作区文件沙箱** | 所有文件浏览、内容读取与 Git 接口均以 `fs.realpathSync` 校验路径严格包含于会话 `cwd` 内。 |
| **预览代理隔离** | `/preview/:nodeId/:port/*` 转发上游前剥离 Hub 会话 Cookie 与 `Authorization` 头，屏蔽上游 `Set-Cookie`，并强制返回 `Content-Security-Policy: frame-ancestors 'self'` 与 `X-Content-Type-Options: nosniff`。 |

> **最佳实践**：始终在 Matrix Hub 前方使用反向代理终止 TLS（`https://` / `wss://`），让 Hub 仅监听 `127.0.0.1:7777`，并开启 `--secure-cookies` 与 `AGENT_HUB_ALLOWED_ORIGINS=https://hub.example.com`。

---

## 2. 生产模式启动 Hub

```bash
export AGENT_HUB_ALLOWED_ORIGINS="https://hub.example.com"
export AGENT_HUB_SECURE_COOKIES="true"

node packages/cli/dist/index.js hub start \
  --host 127.0.0.1 \
  --port 7777 \
  --secure-cookies
```

*（如果 Hub 部署在轻量 VPS 上且不在该机器本地运行 Coding Agent，可追加 `--no-local-node` 参数。）*

---

## 3. 通过 HTTPS 暴露 Hub

### 方案 A：Caddy（自动申请与续期 Let's Encrypt 证书）

复制 `deploy/Caddyfile`，将 `hub.example.com` 替换为你的域名后重载 Caddy：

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

Caddy 会自动处理 HTTPS 证书以及 `/ws/node`、`/ws/events`、`/ws/terminal/*`、`/preview/*` 的 WebSocket 升级。

### 方案 B：Cloudflare Tunnel（Hub 侧同样零开放端口）

使用 `deploy/cloudflared-config.yml` 将内网机器或家庭服务器直接映射到公网域名，无需配置路由器端口转发：

```bash
cloudflared tunnel login
cloudflared tunnel create matrix-hub
cloudflared tunnel route dns matrix-hub hub.example.com
# 在 deploy/cloudflared-config.yml 中填写 Tunnel UUID 与凭证文件路径
cloudflared tunnel --config deploy/cloudflared-config.yml run matrix-hub
```

### 方案 C：Tailscale / Tailscale Funnel

- **仅私有 Tailnet 内访问（零公网暴露）**：
  ```bash
  tailscale serve --bg http://127.0.0.1:7777
  ```
- **通过 Tailscale Funnel 提供公网 HTTPS 访问**：
  ```bash
  tailscale funnel --bg http://127.0.0.1:7777
  ```

---

## 4. 24/7 常驻运行远程工作节点

### Linux（`systemd --user`）

1. 将 `deploy/agent-node.service` 复制到 `~/.config/systemd/user/agent-node.service`。
2. 填入 `AGENT_HUB_WS_URL`、`AGENT_NODE_ID`、`AGENT_NODE_TOKEN`，并确认 `ExecStart` 指向已构建的 CLI 路径（例如 `/usr/bin/env node /path/to/matrix/packages/cli/dist/index.js node start`）。
   - *（可选 — 会话后端）*：默认 `AGENT_HUB_BACKEND=auto` 会同时纳管 **Rex**（若本机已安装运行）与 **`tmux`**；如需纯 Rex 节点可设 `AGENT_HUB_BACKEND=rex`（配合可选 `AGENT_HUB_REX_SERVER` / `AGENT_HUB_REX_BIN`），或设 `AGENT_HUB_BACKEND=tmux` 仅使用 `tmux`。
3. 启用并启动服务：
   ```bash
   systemctl --user daemon-reload
   systemctl --user enable --now agent-node
   loginctl enable-linger "$USER"   # 确保退出 SSH 后进程继续常驻
   ```

### macOS（`launchd`）

1. 将 `deploy/com.agent-hub.node.plist` 复制到 `~/Library/LaunchAgents/com.agent-hub.node.plist`。
2. 填入 `AGENT_HUB_WS_URL`、`AGENT_NODE_ID`、`AGENT_NODE_TOKEN`，以及本机 `node` 和 `packages/cli/dist/index.js` 的绝对路径。
   - *（可选 — macOS Rex 支持）*：默认 `AGENT_HUB_BACKEND=auto`（或 `rex`）会自动探测 `/Applications/Rex.app/Contents/Helpers/Rex Server.rex/Contents/MacOS/rex`；若自定义了 Rex 路径或服务端地址，可追加 `AGENT_HUB_REX_BIN` / `AGENT_HUB_REX_SERVER`。
3. 加载守护进程：
   ```bash
   launchctl load -w ~/Library/LaunchAgents/com.agent-hub.node.plist
   ```
4. 运行日志默认位于 `/tmp/agent-hub-node.out.log` 与 `/tmp/agent-hub-node.err.log`。

---

## 5. 上线前安全检查清单

- [ ] 使用独立的高强度管理员密码（建议 `>= 16` 位）。
- [ ] 显式配置 `AGENT_HUB_ALLOWED_ORIGINS` 为精确的 `https://` 域名。
- [ ] 启用 `--secure-cookies`，在浏览器 DevTools 中确认 Cookie 属性为 `HttpOnly; Secure; SameSite=Strict`。
- [ ] Hub 保持绑定 `127.0.0.1`，所有外部流量必须经过 TLS 反向代理。
- [ ] 每台工作机使用独立的 Node ID 与配对令牌，一旦某台机器退役或凭据泄露，可在 **Nodes** 弹窗单独吊销。
- [ ] 如需长期保留审计与事件记录，定期备份 `~/.agent-hub/hub.sqlite`。
