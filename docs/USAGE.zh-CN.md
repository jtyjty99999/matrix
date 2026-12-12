# Matrix 使用指南

> [English](./USAGE.md) · **简体中文**

本指南覆盖 **Matrix (Agent Hub)** 的日常完整用法：环境安装、CLI 参数与环境变量、多机 `tmux` 会话管理、**Claude Code** 与 **DeepSeek Harness (`dsh`)** 原生日志对接、Git Diff 代码评审，以及远程 Web 应用实时预览。

---

## 1. 环境准备

| 依赖 | 版本要求 | 说明 |
|---|---|---|
| **Node.js** | `>= 22.15.0`（推荐 Node 24） | 直接使用内置 `node:sqlite` 与 `node:zlib` Zstandard，零 C++ 扩展编译负担 |
| **pnpm** | `>= 10` | Monorepo 包管理器 |
| **tmux** | `>= 3.2` | 每台纳管机器上的持久化会话容器 |
| **git** | `>= 2.30` | 用于 Git Diff 评审与 Git Worktree 分支隔离 |

检查本机环境：

```bash
node -v
pnpm -v
tmux -V
git --version
```

---

## 2. 安装与初始化

```bash
git clone https://github.com/jtyjty99999/matrix.git
cd matrix
pnpm install
pnpm build
```

初始化 Hub 数据库与管理员账号（默认存储在 `~/.agent-hub`，目录权限 `0700`）：

```bash
node packages/cli/dist/index.js init \
  --username admin \
  --password "请替换为高强度密码"
```

> 若未传入 `--password` 且未设置 `AGENT_HUB_ADMIN_PASSWORD`，Matrix 会自动生成高强度随机密码并在初始化时打印一次。

启动 Hub（默认内置本地 Node，单机开箱即用）：

```bash
node packages/cli/dist/index.js hub start --host 127.0.0.1 --port 7777
```

在电脑或手机浏览器打开 `http://127.0.0.1:7777` 登录控制台。

---

## 3. CLI 命令与环境变量参考

### 子命令一览

| 命令 | 说明 |
|---|---|
| `agent-hub init` | 创建 `~/.agent-hub/hub.sqlite`、配置文件与初始管理员用户 |
| `agent-hub hub start` | 启动中心控制面（REST、WebSockets、Web UI、预览代理与可选本地节点） |
| `agent-hub node pair --name <名称>` | 为远程机器签发 Node ID 与一次性配对密钥 |
| `agent-hub node start` | 在远程工作机上启动守护进程并主动出站连接 Hub |

### `hub start` 参数与环境变量

| 参数 | 环境变量 | 默认值 | 用途 |
|---|---|---|---|
| `--host` | `AGENT_HUB_HOST` | `127.0.0.1` | 监听地址（配合 Caddy / Cloudflare 时保持 `127.0.0.1`） |
| `--port` | `AGENT_HUB_PORT` | `7777` | HTTP / WebSocket 监听端口 |
| `--data-dir` | — | `~/.agent-hub` | `hub.sqlite` 与 `config.json` 存储目录 |
| `--no-local-node` | — | `false` | 禁用内置本地节点（纯 Hub 服务器模式） |
| `--secure-cookies` | `AGENT_HUB_SECURE_COOKIES=true` | `false` | 强制 Cookie 携带 `Secure` 标志（公网 HTTPS 部署推荐开启） |
| — | `AGENT_HUB_ALLOWED_ORIGINS` | 同源 | 逗号分隔的 WebSocket `Origin` 白名单 |
| — | `AGENT_HUB_ADMIN_USER` / `AGENT_HUB_ADMIN_PASSWORD` | — | 非交互式初始化管理员凭据 |

### `node start` 参数与环境变量

| 参数 | 环境变量 | 用途 |
|---|---|---|
| `--hub` | `AGENT_HUB_WS_URL` | Hub WebSocket 地址，例如 `wss://hub.example.com/ws/node` |
| `--node-id` | `AGENT_NODE_ID` | 配对时颁发的节点 ID |
| `--token` | `AGENT_NODE_TOKEN` | 配对时颁发的一次性节点密钥 |
| `--name` | — | 员工看板中显示的机器名称（默认取 `os.hostname()`） |
| `--tmux-socket` | — | 可选的独立 `tmux -L <socket>` 服务名 |

---

## 4. 管理 Agent 会话

### 创建新会话
1. 在左侧员工看板（Roster）点击 **New**。
2. 选择目标 **机器（Node）** 与 **Agent 运行时预设**（`Claude Code`、`DeepSeek Harness (dsh)`、`Generic Shell / CLI` 或 `Background Daemon`）。
3. 填写 `tmux` 会话名、可选显示名称，以及目标机器上的绝对工作目录（`cwd`）。
4. *（可选）* 勾选 **Isolate in a new Git Worktree branch** 并指定新分支名（例如 `agent/feat-oauth`）及基线引用（默认 `HEAD`）。Matrix 会自动执行 `git worktree add -b <branch>`，确保多个并发 Agent 互不污染工作区。

### 接管已有 `tmux` 会话
已连接机器上原本就在运行的 `tmux` 会话会自动出现在看板列表中。点击未纳管会话上的 **Adopt**，即可通过 `tmux` 用户选项（`@agent_hub_managed=1`）将其纳入 Matrix 统一管理，全程不重启、不打断运行中的任务。

### 与本地终端无缝共存（`attach` 而非 `resume`）
Matrix 会为受管会话启用 `window-size latest` 与 `aggressive-resize on`。你可以随时在宿主机本地终端执行 `tmux attach -t <name>` 与 Matrix 网页端同时观察同一会话，手机端与桌面端的视口尺寸不会互相锁死。

---

## 5. 原生 Agent 适配器与日志投影

### Claude Code
Matrix 自动将每个 `tmux` pane 的进程树关联到 `~/.claude/sessions/<pid>.json`，并按字节偏移增量追踪 `~/.claude/projects/<encoded-cwd>/<sessionId>.jsonl`：
- 在 Chat 控制台渲染结构化 Markdown 回复、可折叠 `thinking` 思考块、成对的 `tool_use` / `tool_result` 卡片与实时 Token 用量。
- **实时生命周期 Hooks**：由 Matrix 启动的会话会自动注入 `AGENT_HUB_HOOK_URL` 与 `AGENT_HUB_HOOK_SECRET` 环境变量，指向本机节点的回环 HTTP Hook 接收器（`127.0.0.1:<port>/hooks/claude`）。将 Claude Code 的 HTTP Hooks（`SessionStart`、`UserPromptSubmit`、`PermissionRequest`、`Notification`、`Stop`、`StopFailure`、`SessionEnd`）配置到该地址后，可实现亚秒级状态切换与审批强提醒。

### DeepSeek Harness (`dsh`)
Matrix 自动关联 `dsh` 进程与 `$DSH_HOME/sessions/--<projectKey(cwd)>--/<sessionId>/session*.jsonl.zstd`（同时兼容未压缩 `.jsonl`）：
- 使用 Node 内置 `zlib.zstdDecompressSync` 增量解压拼接的 Zstandard 帧；遇到并发写入导致的半帧/撕裂帧时自动退避重试并回退全量恢复，绝不丢事件或崩溃。
- 将 `turn/start`、`turn/end`、`user/message`、`assistant/message`、`text-chunks`、`reasoning-chunks`、`tool/call`、`tool/result`、`approval/asked`、`approval/decided`、`session/title` 统一映射至 Chat 时间线。

### Generic CLI 与后台守护进程
对于任意 Shell、测试脚本或长驻服务，Matrix 通过 `tmux capture-pane` 定时抓取最近输出、清洗 ANSI 转义序列、依据输出活跃度自动判定 `running` / `idle` / `error`，并提供完整的实时 Web 终端控制。

---

## 6. 工作区三大视图

### Chat Console（结构化对话）
- 安全发送单行或多行提示词（多行文本自动使用 `tmux load-buffer` + `paste-buffer -p` 括号粘贴模式，保留换行且不会误触发提前提交）。
- 当 Agent 等待权限确认时，顶部弹出内联 **Approve / Deny** 审批条；如需紧急终止当前回合，点击 **Interrupt**（发送 `Ctrl+C`）。

### Web Terminal（实时终端）
- 基于 `@xterm/xterm` 直连 `tmux attach-session` 的真实 PTY 终端。
- 关闭浏览器标签页或刷新页面仅断开浏览器的 attach 客户端，`tmux` 内的 Agent 持续运行。
- 手机端底部提供一键快捷条：`Ctrl+C`、`Esc`、`Tab`、`↑`、`↓`、`Enter`、`y`、`n`。

### Review & Files（评审、文件与实时预览）
1. **Changed Files（Git Diff）**：切入 Review 标签时自动刷新变更列表。可查看暂存、未暂存与未跟踪文件的统一 Diff，填写审查意见后点击 **Send to Chat**，自动携带文件路径上下文回填到对话输入框。
2. **File Explorer（文件浏览器）**：在会话 `cwd` 内浏览目录并预览源码、Markdown、图片或沙箱隔离文件；`realpathSync` 强制拦截 `../` 路径穿越与逃出 `cwd` 的符号链接。
3. **Live Preview（实时 Web 预览）**：自动发现目标工作机上监听中的 localhost TCP 端口（也支持手动放行 `1024..65535` 端口），通过 `/preview/:nodeId/:port/` 嵌入预览远程开发服务器（原生支持 Vite / Next.js WebSocket HMR）。

---

## 7. 接入远程工作机

1. 在 Hub 侧（Web UI **Nodes** 弹窗或命令行）生成配对凭据：
   ```bash
   node packages/cli/dist/index.js node pair --name workstation-linux
   ```
   妥善保存输出的 `Node ID` 与 `Token`（明文令牌仅显示一次，Hub 数据库仅保存其 SHA-256 哈希）。
2. 在远程工作机上（已安装 `tmux`、`git`、Node `>=22.15` 并完成 `pnpm build`）启动守护进程：
   ```bash
   node packages/cli/dist/index.js node start \
     --hub wss://hub.example.com/ws/node \
     --node-id node_xxxxxxxx \
     --token <secret-token> \
     --name workstation-linux
   ```
3. 网络抖动或 Hub 重启时，远程节点会自动以指数退避重连。如需 24/7 开机自启，请参照 [`docs/DEPLOYMENT.zh-CN.md`](./DEPLOYMENT.zh-CN.md) 安装 `systemd`（Linux）或 `launchd`（macOS）服务模板。
