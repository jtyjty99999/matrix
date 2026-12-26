# Matrix — 多机 Coding Agent 会话管理中枢

<p align="center">
  <a href="./README.md">English</a> · <strong>简体中文</strong>
</p>

> **像 PI / Tech Lead 一样，统一指挥你的 24/7 Coding Agent 团队。**  
> 在电脑或手机上，一站式调度、对话、评审与实时预览分散在多台机器上的长生命周期 **Claude Code**、**OpenAI Codex CLI**、**DeepSeek Harness (`dsh`)**、通用 CLI Agent 与后台守护进程。

[![TypeScript](https://img.shields.io/badge/TypeScript-5.8-3178C6?logo=typescript&logoColor=white)](https://www.typescriptlang.org/)
[![Node.js](https://img.shields.io/badge/Node.js-%E2%89%A522.15%20%7C%2024-339933?logo=node.js&logoColor=white)](https://nodejs.org/)
[![License: MIT](https://img.shields.io/badge/License-MIT-0EA5E9.svg)](#开源协议)

- **官方网站**：[`site/`](./site/index.html)（已配置 GitHub Pages：`https://jtyjty99999.github.io/matrix/`）
- **使用文档**：[`docs/USAGE.zh-CN.md`](./docs/USAGE.zh-CN.md)（[English](./docs/USAGE.md)）
- **公网部署与安全指南**：[`docs/DEPLOYMENT.zh-CN.md`](./docs/DEPLOYMENT.zh-CN.md)（[English](./docs/DEPLOYMENT.md)）
- **更新日志**：[`CHANGELOG.md`](./CHANGELOG.md)
- **发展路线图**：[`ROADMAP.md`](./ROADMAP.md)

---

## 为什么需要 Matrix？

现代 Coding Agent 早已不再是一次性的短对话脚本，而是运行在你的笔记本、Mac Studio、Linux GPU 工作站和云主机上的 **24/7 数字员工**。Matrix 在不改变你原有本地终端习惯的前提下，将所有机器上的 Agent 统一收纳进同一个指挥台：

- **`tmux` + 原生 Rex 可插拔双持久底座（`attach` 而非 `resume`）**：会话可运行在宿主机原生 **`tmux`** 窗口或 **Rex 1.0+** 面板（Block）中，也支持同机无缝并存（`--backend auto|tmux|rex|all`）。关网页、切设备或重启 Hub，Agent 均不中断；且充分保留各自原生优势 —— `tmux` 延续窗口级原生 PTY 与多窗口结构，Rex 采用平铺多面板（Block）发现、`rex events --json` 事件推送、OSC 7501/7577 原生状态与续聊记录、真彩色 `Rex VT` 终端流与一键 **「在 Rex 中聚焦」**，并在新建会话弹窗中按节点自由选择 Rex 或 tmux。
- **重启无忧：窗口级任务持久化与按需恢复（Terminal Ledger & On-Demand Recovery）**：告别「开了几十个终端，舍不得重启机器」的焦虑。Matrix 以 **`tmux` window 粒度**持续将工作目录（`cwd`）、Git 分支 / Worktree、自定义标题、分组、备注、自动脱敏的命令历史与末尾输出快照、监听端口以及 Agent 续聊信息（`claude --resume` / `codex resume` / `dsh --profile ... --resume`）持久化到 Hub SQLite。机器重启、`tmux` 消失后，原有任务自动转入 **恢复中心（Recoverable）** —— 打开网页即可看清上次现场，**单条或批量勾选按需重建**（服务终端默认安全仅开目录、Agent 一键续聊、支持按原 `tmux` session 合并为多 window 还原且不产生重复档案）。
- **结构化 Chat 控制台 + 真实 Web 终端**：直接增量解析 CLI 原生日志（**Claude Code** JSONL + 本地 HTTP Hooks、**OpenAI Codex CLI** rollout JSONL（兼容 0.178 并投影超时重试提示）、**DeepSeek Harness `dsh`** 拼接 `.jsonl.zstd` 及撕裂帧恢复），清晰呈现 Markdown 回复、可折叠思考过程、成对工具调用与一键 **Approve / Deny / Stop**；需要底层介入时，一键切到真实 `xterm.js` PTY 终端（附带手机端快捷按键条）。
- **内置代码评审与远程 Live Web 预览**：在网页端直接查看工作区 Git Diff，输入审查意见后一键「**Comment → Send to Chat**」回传给 Agent；通过 `realpathSync` 路径沙箱安全浏览工作区文件；并通过带鉴权的 **Live Web Preview Proxy**（`/preview/:nodeId/:port/*`，支持 HTTP 与 WebSocket HMR）直接预览远程工作机上的开发服务。
- **手机扫码一键访问（Phone QR）**：点击顶栏 **手机扫码** 即可离线生成 SVG 二维码，自动探测本机局域网 Wi-Fi / Tailscale / 公网 HTTPS 地址，并签发 120 秒一次性 URL Hash 免密登录令牌，手机扫码直达当前会话。
- **零入站端口的多机互联**：远程工作机运行轻量 `agent-node` 并**主动出站**发起 TLS WebSocket（`wss://.../ws/node`）连接中心 Hub，天然穿透 NAT 与防火墙，无缝适配本机、局域网、Tailscale、Cloudflare Tunnel 或 Caddy 公网 HTTPS。

---

## 产品界面预览

### 多机员工看板 & 结构化对话控制台
统一纳管 Mac / Linux 多台机器上的 `tmux` Agent，顶部聚合 **待处理提醒**，支持折叠查看思考过程与工具调用，一键 **批准 / 拒绝**：

![Matrix 中文界面与矩阵绿主题](./docs/images/theme-matrix-zh.png)

### 实时 Web 终端（`xterm.js`） & Git Diff 代码评审闭环
<table>
  <tr>
    <td width="50%">
      <img src="./docs/images/workspace-terminal.png" alt="实时 xterm.js Web 终端直连 tmux" />
      <p align="center"><sub><strong>Web Terminal</strong> — 直连 <code>tmux attach-session</code> 的真实 PTY 终端与快捷按键条</sub></p>
    </td>
    <td width="50%">
      <img src="./docs/images/workspace-diff.png" alt="Git Diff 评审并一键回传对话" />
      <p align="center"><sub><strong>评审与文件</strong> — 统一 Git Diff 视图，支持「填写意见 → 一键发送到对话」</sub></p>
    </td>
  </tr>
</table>

### 手机扫码一键访问 & 移动端响应式 PWA
<table>
  <tr>
    <td width="54%">
      <img src="./docs/images/mobile-qr-access.png" alt="手机扫码访问弹窗（支持局域网、Tailscale 与公网地址）" />
      <p align="center"><sub><strong>手机扫码</strong> — 自动识别局域网 / Tailscale / HTTPS 地址 + 120s 一次性免密登录</sub></p>
    </td>
    <td width="23%">
      <img src="./docs/images/mobile-roster.png" alt="手机端员工看板" />
      <p align="center"><sub><strong>手机端员工看板</strong></sub></p>
    </td>
    <td width="23%">
      <img src="./docs/images/mobile-chat.png" alt="手机端对话与一键审批界面" />
      <p align="center"><sub><strong>手机端对话与审批</strong></sub></p>
    </td>
  </tr>
</table>

### 中英文即时切换 & 4 套内置配色主题
<table>
  <tr>
    <td width="50%">
      <img src="./docs/images/workspace-chat.png" alt="极夜蓝主题（英文界面）" />
      <p align="center"><sub><strong>极夜蓝（Midnight Sky）· English</strong></sub></p>
    </td>
    <td width="50%">
      <img src="./docs/images/theme-daylight.png" alt="清爽白主题" />
      <p align="center"><sub><strong>清爽白（Daylight）</strong></sub></p>
    </td>
  </tr>
</table>

---

## 系统架构

```text
  桌面 / 手机 PWA (React 19 + Tailwind v4 + xterm.js)
        │  HTTPS (HttpOnly SameSite=Strict Cookie + CSRF + 一次性 WS Ticket)
        ▼
  ┌─────────────────────────────────────────────────────────────────────┐
  │  Matrix Hub  (@agent-hub/hub · Fastify + node:sqlite WAL)           │
  │  • 登录认证、限流、严格 Origin 校验、EventBus 事件总线与审计日志       │
  │  • 终端持久化账本（Window 级元信息存档、重启状态机与按需批量恢复）     │
  │  • /api/* REST  ·  /ws/events  ·  /ws/terminal  ·  /preview/:n/:p/* │
  │  • 内置本地节点 (InProcess)  +  /ws/node 远程节点多路复用隧道          │
  └──────────────────────┬──────────────────────────────┬───────────────┘
                         │ 进程内直连                     │ 主动出站 wss:// (Bearer SHA-256)
                         ▼                              ▼
           ┌──────────────────────────┐    ┌──────────────────────────┐
           │  本机节点 (Local Node)    │    │  远程 GPU / 云主机 Node   │
           │  • tmux + Rex 1.0+ 双驱动 │    │  • tmux + Rex 1.0+ 双驱动 │
           │  • Claude/Codex/dsh 适配器 │    │  • Claude/Codex/dsh 适配器 │
           │  • 脱敏命令历史与现场快照 │    │  • 脱敏命令历史与现场快照 │
           │  • Git + 文件路径沙箱     │    │  • Git + 文件路径沙箱     │
           │  • 本机端口 HTTP/WS 转发  │    │  • 本机端口 HTTP/WS 转发  │
           └──────────────────────────┘    └──────────────────────────┘
```

---

## 快速开始

### 环境依赖

- **Node.js** `>= 22.15.0`（推荐 Node 24 —— 直接使用内置 `node:sqlite` 与 `node:zlib` Zstandard，无需编译 SQLite/zstd C++ 扩展）
- **pnpm** `>= 10`
- **会话后端（至少安装其一）**：**`tmux`** `>= 3.2` 和/或 **Rex** `>= 1.0`（macOS 自动探测 `Rex.app` 内置 CLI，默认 `--backend auto` 同时纳管两者）
- **`git`** `>= 2.30`（用于 Git Diff 评审与 Git Worktree 隔离）
- **Agent CLI（可选）**：在目标工作机安装并登录要使用的 CLI —— Claude Code（`claude`）、OpenAI Codex CLI（`npm install -g @openai/codex` 后执行 `codex login`）或 DeepSeek Harness（`dsh`）

### 1. 克隆并构建

```bash
git clone https://github.com/jtyjty99999/matrix.git
cd matrix
pnpm install
pnpm build
```

### 2. 初始化并启动 Hub（单机开箱即用）

```bash
# 在 ~/.agent-hub 创建数据库、配置文件与管理员账号
node packages/cli/dist/index.js init \
  --username admin \
  --password "请替换为高强度密码"

# 启动 Hub（默认启用内置本地节点，auto 模式自动同时纳管 Rex 与 tmux）
# 如需指定单一后端，可追加 --backend rex 或 --backend tmux
node packages/cli/dist/index.js hub start \
  --host 127.0.0.1 \
  --port 7777
```

在浏览器打开 **`http://127.0.0.1:7777`** 并登录即可开始使用。

> **手机扫码访问（同一 Wi-Fi / Tailscale）**：启动时使用 `--host 0.0.0.0 --port 7777`，随后点击网页右上角 **手机扫码（Phone QR）** 即可一键免密登录。详细说明见 [`docs/USAGE.zh-CN.md`](./docs/USAGE.zh-CN.md#8-手机扫码访问mobile-qr-access)。

### 3. 接入远程工作机

1. 在 Web UI 点击右上角 **Nodes** 图标（或运行 `node packages/cli/dist/index.js node pair --name gpu-box-1`）生成一次性节点配对令牌。
2. 在远程机器上启动 `agent-node` 主动连向 Hub：

```bash
node packages/cli/dist/index.js node start \
  --hub wss://hub.example.com/ws/node \
  --node-id <node-id> \
  --token <token>
```

远程机器会立即出现在员工看板中，无需在工作机上开放任何入站防火墙端口。

---

## Monorepo 目录结构

```text
matrix/
├── packages/
│   ├── shared/          # @agent-hub/shared — 领域模型、Zod 协议、9 字节二进制帧编解码、状态机
│   ├── node/            # @agent-hub/node   — 可插拔 tmux & Rex 1.0+ 驱动、node-pty / Rex VT 流、Claude/Codex/dsh/通用适配器、Hook 服务、工作区沙箱、端口转发
│   ├── hub/             # @agent-hub/hub    — Fastify 控制面、SQLite WAL、scrypt/CSRF/WS-Ticket 安全、节点注册中心、预览代理
│   ├── web/             # @agent-hub/web    — React 19 + Vite + Tailwind v4 响应式 PWA 控制台
│   └── cli/             # @agent-hub/cli    — `agent-hub` 命令行工具（init / hub start / node pair / node start）
├── deploy/              # Caddyfile、Cloudflare Tunnel、Linux systemd 与 macOS launchd 部署模板
├── docs/                # 中英文详细使用指南与公网部署指南
├── site/                # 零构建静态官网（支持 GitHub Pages 自动部署）
└── e2e/                 # 基于真实隔离 tmux 的 Playwright 端到端冒烟测试
```

---

## 开发与验证命令

```bash
pnpm typecheck          # 全仓 5 个包 TypeScript 类型检查
pnpm build              # 构建 shared、node、web (Vite)、hub、cli
pnpm test               # 运行全部 Vitest 单元与集成测试
pnpm test:coverage      # 运行测试并输出 V8 覆盖率报告（>83% 行覆盖率）
pnpm test:e2e           # 运行 Playwright E2E（真实 tmux + Git Diff + 预览代理）
```

---

## 核心安全特性

- **浏览器鉴权与防滥用**：`scrypt` 密码哈希、`HttpOnly; Secure; SameSite=Strict` 会话 Cookie、所有变更接口强制 `X-CSRF-Token`，以及分路由限流（登录 `5 次/分`、API `300 次/分`）。
- **WebSocket 加固**：浏览器 WS 连接须先用 Cookie + CSRF 换取 30 秒一次性专用票据（区分 `events` 与 `terminal`），并强制校验 `Origin` 头。
- **工作区文件沙箱**：所有文件浏览、读取与 Git 接口均通过 `fs.realpathSync` 校验目标路径严格位于会话 `cwd` 内，阻断 `../` 越权与符号链接逃逸。
- **预览代理 Cookie 隔离**：`/preview/:nodeId/:port/*` 转发上游前自动剥离 Hub 会话 Cookie 与 `Authorization` 头，屏蔽上游 `Set-Cookie`，并强制添加 `CSP: frame-ancestors 'self'` 与 `X-Content-Type-Options: nosniff`。
- **任务账本敏感凭据自动脱敏**：所有命令历史与重启前终端输出快照在写入 SQLite 前都会自动屏蔽 `*_KEY=`、`*_TOKEN=`、`*_SECRET=`、`PASSWORD=`、`Bearer ...`、`--token`、`sk-...`、`ghp_...` 等敏感字段，杜绝明文凭据落盘。

> 完整用法与可选 `zsh` `preexec` 命令采集 Hook 详见 [`docs/USAGE.zh-CN.md`](./docs/USAGE.zh-CN.md#10-终端任务持久化与重启后按需恢复)。

---

## 开源协议

MIT
