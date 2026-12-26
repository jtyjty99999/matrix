# Matrix 使用指南

> [English](./USAGE.md) · **简体中文**

本指南覆盖 **Matrix (Agent Hub)** 的日常完整用法：环境安装、CLI 参数与环境变量、多机 **`tmux`** 与原生 **Rex** 会话管理、**Claude Code**、**OpenAI Codex CLI** 与 **DeepSeek Harness (`dsh`)** 原生日志对接、Git Diff 代码评审，以及远程 Web 应用实时预览。

---

## 1. 环境准备

| 依赖 | 版本要求 | 说明 |
|---|---|---|
| **Node.js** | `>= 22.15.0`（推荐 Node 24） | 直接使用内置 `node:sqlite` 与 `node:zlib` Zstandard，零 C++ 扩展编译负担 |
| **pnpm** | `>= 10` | Monorepo 包管理器 |
| **tmux** | `>= 3.2` | 经典持久化会话容器（`tmux` 与 `Rex` 至少安装其一） |
| **Rex** *（可选）* | `>= 1.0` | 原生 Superlogical Rex 后端（macOS 自动探测 `Rex.app`，默认 `--backend auto` 与 `tmux` 同机并存） |
| **git** | `>= 2.30` | 用于 Git Diff 评审与 Git Worktree 分支隔离 |
| **Agent CLI（可选）** | — | 按需在目标工作机安装并登录：Claude Code（`claude`）、OpenAI Codex CLI（`npm install -g @openai/codex` 后执行 `codex login`）或 DeepSeek Harness（`dsh`） |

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
| `--backend` | `AGENT_HUB_BACKEND` | `auto` | 本地节点会话后端：`auto`（检测到 Rex 时同时启用 Rex + tmux，否则仅 tmux）、`tmux`、`rex` 或 `all` |
| `--rex-server` | `AGENT_HUB_REX_SERVER` | — | 可选的 Rex 服务端主机名或地址（透传给 `rex -S`） |
| `--rex-bin` | `AGENT_HUB_REX_BIN` | 自动探测 | 显式指定 `rex` CLI 路径（macOS 默认自动探测 `Rex.app` 内置二进制） |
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
| `--backend` | `AGENT_HUB_BACKEND` | 会话后端模式：`auto`（默认，检测到 Rex 时同时启用 Rex + tmux）、`tmux`、`rex` 或 `all` |
| `--rex-server` | `AGENT_HUB_REX_SERVER` | 可选的 Rex 服务端主机名或地址（`rex -S`） |
| `--rex-bin` | `AGENT_HUB_REX_BIN` | 显式指定 `rex` CLI 路径（默认自动探测 `PATH` 与 macOS `Rex.app`） |
| `--codex-home` | `CODEX_HOME` | 自定义 Codex 主目录（默认 `~/.codex`），用于定位 `sessions/` rollout 日志 |

---

## 4. 管理 Agent 会话

### 创建新会话
1. 在左侧员工看板（Roster）点击 **New**。
2. 选择目标 **机器（Node）**、**Agent 运行时预设**（`Claude Code`、`DeepSeek Harness (dsh)`、`OpenAI Codex CLI`、`Generic Shell / CLI` 或 `Background Daemon`）以及 **终端后端（Rex / tmux）**（界面会根据所选机器实际启用的后端自动启用或置灰）。
3. 填写会话名、可选显示名称，以及目标机器上的工作目录（`cwd`）：可直接点击输入框右侧的 **「选择目录…」** 在目标机器上浏览目录（支持主目录、上级目录、路径输入跳转，只显示非隐藏子目录），无需手动输入绝对路径；也可继续手动粘贴路径。使用 Codex 预设前，请确保目标机器已安装并登录 Codex CLI（`npm install -g @openai/codex`，`codex --version` 可在该机器 Shell `PATH` 中执行；首次使用请执行 `codex login` 或在 `~/.codex/config.toml` 中配置模型 Provider）。
4. *（可选）* 勾选 **Isolate in a new Git Worktree branch** 并指定新分支名（例如 `agent/feat-oauth`）及基线引用（默认 `HEAD`）。Matrix 会自动执行 `git worktree add -b <branch>`，确保多个并发 Agent 互不污染工作区。

### 接管已有 `tmux` 会话
已连接机器上原本就在运行的 `tmux` 会话会自动出现在看板列表中。点击未纳管会话上的 **Adopt**，即可通过 `tmux` 用户选项（`@agent_hub_managed=1`）将其纳入 Matrix 统一管理，全程不重启、不打断运行中的任务。

### 与本地终端无缝共存（`attach` 而非 `resume`）
Matrix 会为受管会话启用 `window-size latest` 与 `aggressive-resize on`。你可以随时在宿主机本地终端执行 `tmux attach -t <name>` 与 Matrix 网页端同时观察同一会话，手机端与桌面端的视口尺寸不会互相锁死。

---

## 5. `tmux` 配置与日常使用方式

Matrix 在每台被纳管的机器上均以 `tmux` 作为持久化会话容器。下面整理了 `tmux` 的安装、推荐配置、多 Socket 隔离方式及日常协作命令。

### 安装 `tmux`

```bash
# macOS (Homebrew)
brew install tmux

# Ubuntu / Debian
sudo apt update && sudo apt install -y tmux

# Fedora / RHEL
sudo dnf install -y tmux
```

### 推荐 `~/.tmux.conf` 配置

Matrix 创建或接管会话时会自动写入 `window-size latest`、`aggressive-resize on` 以及 `@agent_hub_managed`、`@agent_hub_kind`、`@agent_hub_id` 用户选项。建议在宿主机 `~/.tmux.conf` 中补充以下基础配置，让本地终端与 Web Terminal（`xterm.js`）体验一致：

```tmux
# 开启真彩色与现代终端能力（与 xterm.js 完美兼容）
set -g default-terminal "tmux-256color"
set -ag terminal-overrides ",xterm-256color:RGB"

# 增大历史回滚行数，方便查看长任务输出
set -g history-limit 50000

# 开启鼠标滚轮浏览、面板点击与拖拽
set -g mouse on

# 消除 Esc 按键延迟（Vim / Claude Code / 交互式 CLI 必备）
set -sg escape-time 10

# 多端自适应窗口大小（手机 + 桌面浏览器 + 本地终端并存不互相挤压）
set -g window-size latest
setw -g aggressive-resize on

# 可选：进程意外退出时保留面板现场便于排错
# setw -g remain-on-exit on
```

保存后重新加载配置：

```bash
tmux source-file ~/.tmux.conf
```

### 默认 Socket 与独立 Socket（`--tmux-socket`）

- **默认 Socket（绝大多数场景推荐）**：启动 `hub start` 或 `node start` 时不传 `--tmux-socket`。Matrix 会自动扫描当前系统用户默认 `tmux` 服务下的全部会话，你在本地终端、VS Code 或 SSH 中创建的会话都会自动出现在看板中。
- **独立 Socket（`-L <名称>`）**：若希望把 Matrix 管理的 Agent 会话与你个人的日常 `tmux` 完全隔离开，可在启动 Node 时指定 `--tmux-socket`：
  ```bash
  node packages/cli/dist/index.js node start \
    --hub wss://hub.example.com/ws/node \
    --node-id node_xxxxxxxx \
    --token <secret-token> \
    --tmux-socket matrix
  ```
  之后在本机终端查看或挂载这些隔离会话时，需带上相同的 `-L matrix` 参数：
  ```bash
  tmux -L matrix ls
  tmux -L matrix attach -t <会话名>
  ```

### 本地手动启动 `tmux` 并在 Matrix 中接管

除了在 Web 界面点「新建」，你也可以直接在宿主机或 SSH 终端里启动 `tmux` 会话，Matrix 会在 2 秒内自动发现：

```bash
# 后台启动一个 Claude Code 会话
tmux new-session -d -s feat-auth -c ~/projects/my-repo "claude"

# 或后台启动一个 DeepSeek Harness (dsh) 会话
tmux new-session -d -s perf-tune -c ~/projects/my-repo "dsh"

# 或后台启动一个 OpenAI Codex CLI 会话
tmux new-session -d -s codex-api -c ~/projects/my-repo "codex"

# 或新建交互式 Shell 会话后再在里面手动启动工具
tmux new-session -s debug-api -c ~/projects/my-repo
```

随后在 Matrix 左侧员工看板找到该会话并点击 **接管（Adopt）**，即可标记为受管会话（`@agent_hub_managed=1`）。

### 将普通终端 / iTerm2 中已有的 Claude 对话迁移进 Matrix

直接在 iTerm2、系统终端或 VS Code 终端中启动（未经过 `tmux`）的 `claude` / `dsh` 进程无法被 Matrix 直接接管。如果你想把某个已经在聊的 Claude Code 项目无缝「搬进」Matrix 且保留完整上下文：

1. 获取该对话的 `sessionId`（在 Claude Code 中输入 `/status`，或查看 `~/.claude/sessions/<pid>.json`）。
2. 先退出原来那个不在 `tmux` 里的终端窗口。
3. 在 Matrix 左侧点击 **新建**（或在命令行运行 `tmux new-session`）：
   - **工作目录**：填写原项目目录
   - **启动命令**：填写 `claude --resume <sessionId>`
4. 之后该对话便常驻于 `tmux` 中，随时可在桌面浏览器、手机端和本地 `tmux attach` 之间无缝切换。

> **小贴士 — 避免混入平时手动开的旧 `tmux` 会话**：默认情况下 Matrix 连接系统默认的 `tmux` socket，因此本机已有的所有 `tmux` 会话都会出现在看板里。如果你希望 Matrix 只管理专属的 Agent 会话，启动时传入 `--tmux-socket matrix` 即可与个人 `tmux` 完全隔离（本地查看时对应使用 `tmux -L matrix ls` / `tmux -L matrix attach`）。

### 日常 `tmux` 常用操作速查

| 场景 | 命令 / 快捷键 |
|---|---|
| 查看本机全部会话 | `tmux ls`（独立 socket 则为 `tmux -L <socket> ls`） |
| 本地终端挂载到 Matrix 会话 | `tmux attach -t <会话名>` |
| 脱离本地终端（**保持 Agent 继续运行**） | 按 `Ctrl+b`，松开后再按 `d` |
| 从命令行终止会话 | `tmux kill-session -t <会话名>` |
| 查看 Matrix 写入的会话元数据 | `tmux show-options -t <会话名> \| grep @agent_hub` |

> **注意（系统用户一致）**：`tmux` 的 socket 文件按 Linux/macOS 用户隔离（`/tmp/tmux-<uid>/...`）。请务必使用与你日常运行 `tmux` 及 `~/.claude` / `~/.dsh` **相同的系统用户**启动 `hub` 或 `node` 进程；不要用 `root` 跑 Node 守护进程去管理普通用户的 `tmux` 会话。

### 原生 Rex 1.0+ 后端（`--backend auto|rex|all`）

除 `tmux` 外，Matrix 还原生支持 **Rex**（Superlogical 基于 `libghostty` 的终端与持久化会话服务端），可单独使用或与 `tmux` 同机并存，并充分尊重两者在架构上的差异而非强行对齐：

- **零配置自动探测**：在默认 `--backend auto` 下，Matrix 会自动检查 `PATH` 与 macOS `/Applications/Rex.app/Contents/Helpers/Rex Server.rex/Contents/MacOS/rex`。一旦探测到本机 Rex 服务可达，Matrix 会自动**同时纳管 Rex 与 `tmux`**；也可显式传入 `--backend rex`（纯 Rex，无需安装 `tmux`）或 `--backend tmux`（仅使用 `tmux`）。
- **平铺多面板（Block）级发现**：不同于 `tmux` 的窗口（Window）粒度，Rex 用户常在单个 Tab 内平铺多个终端面板。Matrix 独立纳管每个 `com.superlogical.terminal` block，让同屏平铺的多个 Claude / Codex / `dsh` 对话各自拥有独立的员工卡片、Chat 控制台与 Git Diff 视图。
- **充分利用 Rex 原生能力**：
  - **`rex events --json` 事件推送流**：驱动看板状态近实时刷新，告别纯轮询延迟。
  - **`block call process` / `title` 与 OSC 7501 `program_status`**：直接汇入 Matrix 状态机。
  - **OSC 7577 `program_resume_records`**：自动作为 Terminal Ledger 灾后恢复的兜底续聊命令来源。
  - **真彩色 `Rex VT` 终端流**：通过 `rex capture --format=vt --trim`、`rex send` / `rex send-key` 与 `block call resize` 在 `xterm.js` 中交互，**零 `node-pty` 依赖**；终端顶栏内置一键 **「在 Rex 中聚焦（`rex focus`）」** 按钮，瞬间跳回 `Rex.app` 对应面板。
  - **无密钥持久化**：由于 `rex new --env` 会持久化环境变量，Matrix 绝不通过 `--env` 传递 `AGENT_HUB_HOOK_SECRET`，受管元数据原子保存在 `~/.agent-hub/rex-meta.json`。

#### Rex 常用操作速查

| 场景 | 命令 / 操作 |
|---|---|
| 纯 Rex 模式启动 Hub / Node | `node packages/cli/dist/index.js hub start --backend rex` |
| 指定远程/自定义 Rex 服务或路径 | `--rex-server <主机名或地址> --rex-bin /path/to/rex` |
| 检查本机 Rex 服务状态 | `rex server status --autostart=false` |
| 列出运行中的 Rex 会话 | `rex ls --json` |
| 在桌面 `Rex.app` 中快速定位面板 | 在 Web Terminal 顶栏点击 **在 Rex 中聚焦**（或运行 `rex focus -b <block-id>`） |

---

## 6. 原生 Agent 适配器与日志投影

### Claude Code
Matrix 自动将每个 `tmux` pane 的进程树关联到 `~/.claude/sessions/<pid>.json`，并按字节偏移增量追踪 `~/.claude/projects/<encoded-cwd>/<sessionId>.jsonl`：
- 在 Chat 控制台渲染结构化 Markdown 回复、可折叠 `thinking` 思考块、成对的 `tool_use` / `tool_result` 卡片与实时 Token 用量。
- **实时生命周期 Hooks**：由 Matrix 启动的会话会自动注入 `AGENT_HUB_HOOK_URL` 与 `AGENT_HUB_HOOK_SECRET` 环境变量，指向本机节点的回环 HTTP Hook 接收器（`127.0.0.1:<port>/hooks/claude`）。将 Claude Code 的 HTTP Hooks（`SessionStart`、`UserPromptSubmit`、`PermissionRequest`、`Notification`、`Stop`、`StopFailure`、`SessionEnd`）配置到该地址后，可实现亚秒级状态切换与审批强提醒。

### DeepSeek Harness (`dsh`)
Matrix 自动关联 `dsh` 进程与 `$DSH_HOME/sessions/--<projectKey(cwd)>--/<sessionId>/session*.jsonl.zstd`（同时兼容未压缩 `.jsonl`）：
- 使用 Node 内置 `zlib.zstdDecompressSync` 增量解压拼接的 Zstandard 帧；遇到并发写入导致的半帧/撕裂帧时自动退避重试并回退全量恢复，绝不丢事件或崩溃。
- 将 `turn/start`、`turn/end`、`user/message`、`assistant/message`、`text-chunks`、`reasoning-chunks`、`tool/call`、`tool/result`、`approval/asked`、`approval/decided`、`session/title` 统一映射至 Chat 时间线。

### OpenAI Codex CLI (`codex`)

#### 安装与登录（目标工作机）
Matrix 零配置观测 Codex，只需目标机器（含远程 Node）在 `tmux` 的 `PATH` 中可执行 `codex`：

```bash
npm install -g @openai/codex
codex --version
codex login   # 或按团队/网关要求在 ~/.codex/config.toml 配置模型 Provider
# 在 tmux 中自检（Matrix 启动会话沿用同一环境）
tmux new-session -d -s codex-check 'codex --version'
```

随后在 Web 新建会话时选择 **OpenAI Codex CLI** 预设，或手动在 `tmux` 中启动 `codex` 后点击 **接管（Adopt）**。

#### 常用 `~/.codex/config.toml` 模板
```toml
# 模型与 Provider（API Key 仅放环境变量，不要写入仓库）
model = "gpt-5.1-codex"

# 可选：接入内部/自建网关
# [model_providers.my_gateway]
# name = "My Gateway"
# base_url = "https://gateway.example.com/v1"
# env_key = "OPENAI_API_KEY"
# wire_api = "responses"

approval_policy = "on-request"     # untrusted | on-failure | on-request | never
sandbox_mode = "workspace-write"   # read-only | workspace-write | danger-full-access

[features]
hooks = true  # 仅在启用下方可选 Hooks 时需要
```

Matrix 会自动从 rollout 读取实际生效的 `model`、`approval_policy`、`sandbox_policy` 展示到会话元信息；`--model` / `--sandbox` / `--ask-for-approval` / `--profile` / `--cd` / `--search` 等安全 CLI 参数会保存在 `agentArgs` 中，供 `codex resume` 复用。

#### Matrix 的观测与交互方式
- **发现与 rollout 追踪**：通过 `@agent_hub_kind=codex` 预设或进程树识别（兼容 `generic` / 手动 `Adopt` 会话），按字节增量追踪 `${CODEX_HOME:-~/.codex}/sessions/YYYY/MM/DD/rollout-<timestamp>-<uuid>.jsonl`（兼容 `.jsonl.zst` 压缩、半行/撕裂写入，并过滤子代理/fork 线程）。
- **按会话隔离归属**：新 rollout 会依据 tmux 窗口创建时间与最近提交输入归属到真正发消息的会话，同一 `cwd` 下同时运行多个 Codex 会话时不会串台或回放其他会话历史。
- **时间线投影**：将 `response_item` 的用户/助手消息、`function_call` / `custom_tool_call` / `local_shell_call` 工具调用与输出、`event_msg`（`token_count`、`thread_settings_applied`、`task_started`、`task_complete`、`turn_aborted`，以及存在时的 `stream_error` / `warning`）和 `token_usage_record` 映射为 Chat 卡片；自动过滤 `<environment_context>`、`<user_instructions>`、`AGENTS.md` 等注入文本，并对敏感凭据脱敏。
- **超时重试提示**：Codex 的 `Reconnecting... n/m (elapsed)` 流式重试事件属于瞬态信息，**不会写入 rollout JSONL**。Matrix 会从 tmux 面板的实时 TUI 状态抓取并投影为 Chat 中的黄色 `system_notice`（例如 `Reconnecting... 2/5 (35s) · Request timed out`），在重试后收到助手回复时追加 `Connection restored — Codex responded after retrying.` 提示；若频繁超时，请检查工作机网络/代理或 `~/.codex/config.toml` 的 Provider 配置。
- **输入与启动兼容**：启动预设命令前等待 shell 提示符稳定（避免慢速 `.zshrc` 吞掉 `codex`），发送中文/长文本时等待 TUI 处理完再回车（避免被当作粘贴而留在输入框），多行提示词使用括号粘贴，保证不提前提交。
- **续聊与恢复中心**：自动生成 `codex resume '<thread-id>'`；Matrix 也会解析启动命令中的 `resume <uuid>`，即使旧 rollout 早于新窗口创建时间也会正确绑定并回放该线程历史。
- **可选 Codex Hooks**：由 Matrix 启动的会话会自动注入 `AGENT_HUB_CODEX_HOOK_URL` 与 `AGENT_HUB_HOOK_SECRET`，并提供 `node packages/cli/dist/index.js hook codex` 转发命令。在 `~/.codex/config.toml` 中按需加入（并在 Codex `/hooks` 中信任一次）：
  ```toml
  [features]
  hooks = true

  [[hooks.PermissionRequest]]
  [[hooks.PermissionRequest.hooks]]
  type = "command"
  command = ["node", "/abs/path/matrix/packages/cli/dist/index.js", "hook", "codex"]
  ```
  同理可为 `UserPromptSubmit`、`PreToolUse`、`PostToolUse`、`Stop`、`SessionEnd` 添加相同 `command` hook。启用后可获得亚秒级 `waiting_approval` 审批卡片与状态切换；未配置时时间线、工具调用、用量与重试提示仍零配置可用。
- **自定义 Codex 主目录**：启动节点时传入 `--codex-home <dir>` 或设置 `CODEX_HOME`，Matrix 会从该目录的 `sessions/` 解析 rollout。

### Generic CLI 与后台守护进程
对于任意 Shell、测试脚本或长驻服务，Matrix 通过 `tmux capture-pane` 定时抓取最近输出、清洗 ANSI 转义序列、依据输出活跃度自动判定 `running` / `idle` / `error`，并提供完整的实时 Web 终端控制。

---

## 7. 工作区三大视图与界面偏好

### 中英文切换与配色主题
- 在登录页右上角、工作区顶栏或移动端左侧看板顶栏，可随时一键切换 **简体中文（`中文`）** 与 **English（`EN`）**。
- 内置 4 套配色主题：**极夜蓝（Midnight Sky）**、**矩阵绿（Matrix Emerald）**、**星云紫（Nebula Violet）**、**清爽白（Daylight）**，切换时页面与 `xterm.js` 实时终端配色会同步更新（无需断连 `tmux`），并自动持久化到浏览器 `localStorage`。

<table>
  <tr>
    <td width="50%">
      <img src="./images/theme-matrix-zh.png" alt="矩阵绿主题与简体中文界面" />
      <p align="center"><sub>矩阵绿（Matrix Emerald）· 简体中文</sub></p>
    </td>
    <td width="50%">
      <img src="./images/theme-daylight.png" alt="清爽白主题" />
      <p align="center"><sub>清爽白（Daylight）· English</sub></p>
    </td>
  </tr>
</table>

### Chat Console（结构化对话）
- 安全发送单行或多行提示词（多行文本自动使用 `tmux load-buffer` + `paste-buffer -p` 括号粘贴模式，保留换行且不会误触发提前提交）。
- 当 Agent 等待权限确认时，顶部弹出内联 **批准 / 拒绝** 审批条；如需紧急终止当前回合，点击 **中断**（发送 `Ctrl+C`）。

![结构化对话控制台](./images/workspace-chat.png)

### Web Terminal（实时终端）
- 基于 `@xterm/xterm` 直连 `tmux attach-session` 的真实 PTY 终端。
- 关闭浏览器标签页或刷新页面仅断开浏览器的 attach 客户端，`tmux` 内的 Agent 持续运行。
- 手机端底部提供一键快捷条：`Ctrl+C`、`Esc`、`Tab`、`↑`、`↓`、`Enter`、`y`、`n`。

![xterm.js 实时 Web 终端](./images/workspace-terminal.png)

### Review & Files（评审、文件与实时预览）
1. **Changed Files（Git Diff）**：切入 Review 标签时自动刷新变更列表。可查看暂存、未暂存与未跟踪文件的统一 Diff，填写审查意见后点击 **发送到对话（Send to Chat）**，自动携带文件路径上下文回填到对话输入框。
2. **File Explorer（文件浏览器）**：在会话 `cwd` 内浏览目录并预览源码、Markdown、图片或沙箱隔离文件；`realpathSync` 强制拦截 `../` 路径穿越与逃出 `cwd` 的符号链接。
3. **Live Preview（实时 Web 预览）**：自动发现目标工作机上监听中的 localhost TCP 端口（也支持手动放行 `1024..65535` 端口），通过 `/preview/:nodeId/:port/` 嵌入预览远程开发服务器（原生支持 Vite / Next.js WebSocket HMR）。

![Git Diff 代码评审与一键回传对话](./images/workspace-diff.png)

---

## 8. 手机扫码访问（Mobile QR Access）

无需在手机上手动输入地址或密码，扫码即可接管正在运行的 Agent：

1. **确保手机可以访问 Hub 网络地址**：
   - **同一 Wi-Fi 局域网 / Tailscale**：以 `--host 0.0.0.0` 启动 Hub：
     ```bash
     node packages/cli/dist/index.js hub start --host 0.0.0.0 --port 7777
     ```
   - **公网 HTTPS（Caddy / Cloudflare Tunnel / Tailscale Funnel）**：保持 `--host 127.0.0.1`，通过你的 HTTPS 域名访问桌面端（或在扫码弹窗的 **自定义 / 公网 HTTPS 地址** 中填入域名，系统会自动记忆）。
2. 在桌面端顶栏点击 **手机扫码（Phone QR）**。
3. 按需切换两种扫码模式：
   - **一键免密登录** *（默认）*：签发一个 **120 秒一次性有效** 的登录令牌并放在 URL Hash 中（`/#mobile_token=...&session=...`）。手机打开后自动兑换 `HttpOnly; SameSite=Strict` 会话 Cookie，并立刻清除浏览器地址栏与历史记录中的 Hash；由于 URL Hash 不会发往服务器或反代，令牌绝不会写入服务端访问日志。
   - **仅打开地址**：仅编码 Hub 访问地址（可选附带当前会话跳转），手机端使用常规账号密码登录。
4. *（可选）* 勾选 **直达当前会话**，扫码后手机会直接进入你桌面正在查看的那个 Agent 对话。

<table>
  <tr>
    <td width="54%">
      <img src="./images/mobile-qr-access.png" alt="桌面端手机扫码弹窗" />
      <p align="center"><sub>桌面端 <strong>手机扫码</strong> 弹窗（自动识别局域网 / Tailscale / 公网地址）</sub></p>
    </td>
    <td width="23%">
      <img src="./images/mobile-roster.png" alt="手机端员工看板" />
      <p align="center"><sub>手机端员工看板</sub></p>
    </td>
    <td width="23%">
      <img src="./images/mobile-chat.png" alt="手机端对话与一键审批" />
      <p align="center"><sub>手机端对话与审批</sub></p>
    </td>
  </tr>
</table>

> **本地回环提示**：若 Hub 启动时仅监听 `127.0.0.1` 且未配置公网反代域名，弹窗会自动检测并给出提示及一键复制的 `--host 0.0.0.0` 重启命令。

### 手机连接常见问题排查
- **电脑开启了 VPN / 代理存在多张网卡**：Matrix 会自动过滤 Clash / Surge 的 `198.18.0.0/15` Fake-IP 等虚拟网卡噪音，并在手机扫码弹窗中**默认优先选择可达的 Tailscale 地址**（`100.x.y.z:7777`），方便手机无论是否在同一 Wi-Fi，只要处于同一 tailnet 即可扫码直连；弹窗仍保留 Wi-Fi/局域网等候选地址芯片，可随时手动切换。
- **手机扫码后提示「无法访问」**：请依次确认（1）Hub 是以 `--host 0.0.0.0` 启动的；（2）手机与电脑在同一 Wi-Fi 且路由器未开启「AP 隔离 / 访客网络」，或手机已连接同一 Tailscale tailnet；（3）宿主机防火墙放行了 `7777` 端口。
- **添加到手机桌面（PWA 体验）**：在 iOS Safari 点「分享 → 添加到主屏幕」或在 Android Chrome 点「安装应用」，即可像原生 App 一样全屏使用。

### 移动端 App（扫码连接 · Tailscale 友好）

Matrix 提供基于 Capacitor 的 iOS / Android 原生壳（`packages/mobile`），复用现有 Web 控制台，并补充原生相机扫码、已保存 Hub 列表、Android 硬件返回键、状态栏主题同步、深链接 `matrix://pair` 与安全区适配。

#### 构建与运行

```bash
pnpm install && pnpm build
cd packages/mobile
npx cap sync
npx cap open ios      # 在 Xcode 选择模拟器 / 真机运行
npx cap open android  # 在 Android Studio 运行
```

> iOS 工程使用 Swift Package Manager，无需安装 CocoaPods；真机运行前请在 Xcode 配置你的开发签名 Team。

#### 扫码连接步骤（含 Tailscale）

1. 确认电脑与手机已登录同一个 **Tailscale tailnet**（或处于同一 Wi-Fi）。Hub 需以 `--host 0.0.0.0` 启动：
   ```bash
   node packages/cli/dist/index.js hub start --host 0.0.0.0 --port 7777
   ```
2. 在电脑端点击顶栏 **手机扫码**。弹窗会自动优先选中可达的 Tailscale 地址（`http://100.x.y.z:7777`），二维码内容直接指向该地址；也可点击候选芯片切换到局域网地址或填写自定义 HTTPS 域名。
3. 打开 Matrix App，点击 **打开相机扫码** 扫描二维码。App 会自动完成：解析配对信息 → 请求 `/api/health` 探活 → 保存到「已保存的 Hub」→ 在 App 内 WebView 打开 Hub 并通过一次性 `mobile_token` 免密登录（若二维码包含当前会话则直达该会话）。
4. 下次打开 App 时，直接点击「已保存的 Hub」中的条目即可一键重连；Tailscale 地址会显示 `Tailscale` 徽标。

#### Tailscale 连接说明

- **无需公网 IP / 端口映射**：Tailscale 传输层由 WireGuard 端到端加密，手机即使在蜂窝网络或异地 Wi-Fi，只要 Tailscale 在线即可直接访问电脑的 `100.x.y.z:7777`。
- **推荐 HTTPS / MagicDNS**：在 Hub 机器运行 `tailscale serve --bg 7777`，然后在「手机扫码」弹窗的「自定义 / 公网 HTTPS 域名」填入 `https://<机器名>.<tailnet>.ts.net` 后重新生成二维码；App 也支持在手动地址中输入 `https://<host>.ts.net`。
- **若 Hub 仅监听 `127.0.0.1`**：Tailscale 无法直连 `7777`，请改用 `--host 0.0.0.0` 或使用上述 `tailscale serve`。若手机无法连通，请先在手机浏览器中测试 `http://100.x.y.z:7777/api/health` 确认 Tailscale 路线可达。
- **权限提示**：iOS 首次访问局域网地址会弹出「本地网络」权限请求，请选择允许；首次扫码时 iOS / Android 会请求相机权限。

---

## 9. 接入远程工作机（含 Tailscale 配对指南）

### 方式一：在 Web 页面「已连接机器（Nodes）」一键生成（推荐）

1. 点击左侧边栏顶部的 **服务器图标** 打开 **「已连接机器（Nodes）」** 弹窗。
2. 输入新远程机器名称（如 `gpu-box`），点击 **「生成配对凭证」**；若已有远程节点忘记或需要轮换旧令牌，也可直接点击该机器右侧的 **「重发凭证」**（旧令牌会立即失效）。
3. 弹窗会自动检测当前 Hub 的可达地址（**优先自动选中 Tailscale `100.x.y.z` 地址**，同时提供 Wi-Fi/局域网地址切换及自定义 `wss://` 输入框；如果 Hub 仅绑定在 `127.0.0.1`，也会自动弹出提示并提供 `--host 0.0.0.0` 重启命令）。
4. 凭证卡片会直接生成可一键复制粘贴的 `agent-node` 启动命令，支持在 **「快速启动（前台）」** 与 **「后台常驻（.env 推荐，避免 Token 暴露在 `ps` 中）」** 两种模式间切换，并附带 `curl /api/health` 连通性测试命令。
5. 将复制的命令粘贴到已完成 `pnpm build` 的远程工作机 `matrix` 目录中执行，看到 `connected to Hub` 后，页面「已连接机器」列表中的对应节点会自动变为绿色在线，其上的全部 `tmux` 窗口随即接入看板。

### 方式二：通过命令行（CLI）生成配对凭证

若 Hub 运行在无图形界面的服务器环境中，也可以直接用 CLI 签发：

1. 在 Hub 侧生成配对凭据：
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

### 通过 Tailscale 快速配对（无需公网域名与端口映射）

当 Hub 与远程工作机位于同一个 Tailscale tailnet 时，Tailscale 传输层本身已由 WireGuard 全程加密，远程工作机**无需开放任何入站端口**，直接主动连回 Hub 即可：

1. **Hub 侧确保监听在 `0.0.0.0`（或 Tailscale IP）并在页面生成凭证**：
   ```bash
   node packages/cli/dist/index.js hub start --host 0.0.0.0 --port 7777
   ```
   打开 Web 界面左上角 **「已连接机器（Nodes）」** → 输入远程机器名（如 `gpu-box`）→ 点击 **「生成配对凭证」**，界面会自动识别并预填本机的 Tailscale 地址（`ws://100.x.y.z:7777/ws/node`），直接一键复制启动命令即可（也可在终端运行 `tailscale ip -4` 核对）。

2. **远程工作机安装并验证连通性**：
   ```bash
   git clone https://github.com/jtyjty99999/matrix.git
   cd matrix
   pnpm install && pnpm build

   # 测试远程机器通过 Tailscale 访问 Hub（可直接复制弹窗里的测试命令）
   curl -fsS http://<Hub的Tailscale-IP>:7777/api/health
   # 正常返回：{"success":true,"data":{"status":"ok",...}}
   ```

3. **在远程工作机粘贴并运行从弹窗复制的 `agent-node` 启动命令**：
   - 前台测试模式：
     ```bash
     node packages/cli/dist/index.js node start \
       --hub ws://<Hub的Tailscale-IP>:7777/ws/node \
       --node-id node_xxxxxxxx \
       --token <第1步生成的token> \
       --name gpu-box
     ```
   - 后台常驻模式（推荐 · 在弹窗切换至「后台常驻（.env 推荐）」直接复制，不暴露 Token 到 `ps`）：
     ```bash
     cat <<'EOF' > ~/.agent-hub-node.env
     AGENT_HUB_WS_URL=ws://<Hub的Tailscale-IP>:7777/ws/node
     AGENT_NODE_ID=node_xxxxxxxx
     AGENT_NODE_TOKEN=<你的token>
     EOF
     chmod 600 ~/.agent-hub-node.env

     set -a && source ~/.agent-hub-node.env && set +a
     nohup node packages/cli/dist/index.js node start --name gpu-box > /tmp/matrix-node.log 2>&1 < /dev/null &
     ```
   看到 `[agent-node:node_xxxxxxxx] connected to Hub` 即表示接入成功，浏览器左侧看板会立即展示该远程节点及其上的全部 `tmux` 窗口。

4. **常见注意事项**：
   - **可选 `wss://` 域名**：如果希望使用 HTTPS/WSS，可在 Hub 侧运行 `tailscale serve --bg 7777`，并在「已连接机器」弹窗的 Hub 地址输入框填写 `wss://<Hub的MagicDNS域名>/ws/node` 后再复制命令。
   - **使用日常普通用户启动（不要用 `sudo` / `root`）**：`tmux` socket 与 `~/.claude`、`~/.dsh` 均按系统用户隔离，必须使用运行 Agent 与 `tmux` 的同一系统用户启动 `node start`。
   - **连通性排查**：若 `curl http://<Hub的Tailscale-IP>:7777/api/health` 不通，请确认 Hub 未绑定在 `127.0.0.1`、本机防火墙允许 `node` 接收 TCP `7777` 连接，以及 Tailscale ACL 放行了两台设备之间的通信。

---

## 10. 终端任务持久化与重启后按需恢复

Matrix 会以 **`tmux window`（窗口）级粒度** 将所有终端任务持续持久化到 Hub SQLite 账本（`terminal_records`）。当本机或远程工作机重启、`tmux` 消失后，无需凭记忆回想之前开了哪些目录、跑过什么命令、对应哪个 Agent 对话——打开 Matrix 即可一览上次现场并按需挑选恢复。

### 零配置自动持久化的元信息
- **目录与任务归类**：工作目录（`cwd`）、Git 分支（直接读取 `.git/HEAD`，兼容 worktree）、`tmux` session 与 window 名称、自定义标题、分组（Group）、备注与置顶收藏状态。
- **命令历史与重启前现场快照**：
  - 自动从进程树捕获前台命令（开发服务、LLM 推理服务、构建测试、Agent 进程）以及通过 Matrix 创建/下发的命令。
  - 自动采集清洗后的末尾 20 行输出快照与曾监听的本地端口。
  - 所有命令与输出快照落盘前都会经过敏感凭据脱敏（自动屏蔽 `*_KEY=`、`*_TOKEN=`、`*_SECRET=`、`PASSWORD=`、`Bearer ...`、`--token`、`sk-...`、`ghp_...`）。
- **Agent 一键续聊信息**：自动记录 Claude Code（`claude --resume '<id>'`）、OpenAI Codex CLI（`codex resume '<id>'`）与 DeepSeek Harness（`dsh --profile '<profile>' --resume '<id>'`）的会话 ID 与安全参数。

### 重启生命周期与按需重建流程
1. **重启前日常整理**：随时在左侧看板切换 **按机器 / 按分组** 视图，点击卡片或顶栏铅笔图标编辑自定义标题、分组、备注与收藏。
2. **机器重启后**：节点重新上线并上报最新窗口后，已消失的窗口会从 `live` 平滑转为 **`recoverable`（可恢复）**，绝不静默丢失。
3. **按需精准恢复**：点击左侧顶栏 **恢复中心** 或空工作区的 **「上次运行现场已保存」** 卡片：
   - 可按机器、分组、任务类型、收藏或全文检索目录/命令历史，展开查看重启前的最近命令与末尾终端输出。
   - **单条恢复（安全优先）**：
     - **Claude Code / Codex / `dsh` 任务**：主按钮 **恢复 Agent 对话**（在原目录重建 window 并自动 `--resume` / `codex resume` 续聊），同时提供 **仅开目录终端**、**编辑后恢复** 与 **复制命令**。
     - **开发服务 / 普通终端**：默认主按钮为 **仅开目录终端**（避免盲目自动拉起服务导致端口冲突或显存打满），需要时可点 **重跑上次命令** 或从历史命令列表任选一条执行。
   - **批量勾选按需恢复**：只勾选当下需要的窗口，支持选择 **按原 tmux session 合并为多 window**（默认）或 **各自新建独立 tmux session**；非 Agent 终端的自动重跑开关默认关闭。
   - 恢复创建的新 window 会写入 `@agent_hub_record_id`，自动与原档案重新绑定回 `live`，完整保留历史分组、备注与命令记录且不产生重复项。

### 可选增强：瞬时短命令 Shell Hook（`zsh` / `bash`）
默认零配置已可完整记录所有常驻进程与通过 Matrix 执行的命令。若希望连 `git status`、`curl` 等毫秒级本地交互命令也按窗口精确归档，Matrix 已为受管窗口自动注入 `AGENT_HUB_SHELL_HOOK_URL` 与 `AGENT_HUB_HOOK_SECRET`，只需在 `~/.zshrc` 中追加以下可选片段：

```zsh
# 可选：Matrix 本地回环 Shell 命令采集 Hook（带随机密钥鉴权）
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

