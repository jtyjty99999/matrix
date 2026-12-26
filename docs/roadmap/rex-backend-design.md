# 设计方案：可插拔终端后端与 Rex 支持（Pluggable Session Backends & Rex Driver）

> **状态**：Phase 0 & Phase 1 已实现（`SessionBackendDriver` / `TerminalStreamDriver` 抽象、`RexDriver` 对接 Rex 1.0.1 API rev 31、`RexTerminalStreamDriver` VT 实时渲染、`CompositeBackendDriver` 支持 `--backend auto|tmux|rex|all`）；Phase 2 原生 `data.connect` Socket 流待演进  
> **目标版本**：`v0.2+`  
> **背景**：有用户反馈希望不强依赖 `tmux`，尝试基于 **Rex**（Superlogical 基于 `libghostty` 打造的持久化终端与会话服务端）作为 Matrix 的底层会话容器。本方案定义 `@agent-hub/node` 的可插拔后端抽象与 `RexDriver` 分阶段落地路径。

---

## 1. 核心定位：可插拔 Backend，而非硬替换 `tmux`

Matrix 对 `tmux` 的直接耦合仅集中在 `@agent-hub/node` 的 3 处：
- `packages/node/src/tmux/driver.ts`（会话/窗口发现、创建、元数据、`sendInput` / `sendKey`、`capturePane`）
- `packages/node/src/pty/manager.ts`（基于 `node-pty` 启动 `tmux attach-session` 向浏览器 `xterm.js` 传输流）
- `packages/node/src/runtime.ts` 与 `packages/node/src/adapters/generic-adapter.ts`（驱动轮询与快照抓取）

其余核心能力——**Claude Code / DeepSeek Harness (`dsh`) 日志适配器、进程树、`CommandTracker`、Git Diff / File Explorer / Live Preview、Hub SQLite 终端账本与灾后恢复中心、Web 前端**——均天然不依赖 `tmux`。

因此，最佳方案是抽出可插拔后端层，通过启动参数选择：

```bash
agent-node start --backend auto|tmux|rex [--rex-server unix:///...] [--tmux-socket matrix]
```

- **`tmux`（默认）**：全开源、Linux 服务器 / Docker / CI 普适性最好，继续作为零门槛默认后端。
- **`rex`**：面向已使用 Rex 作为主力终端与持久化 Server 的用户，充分利用其 `--json` CLI、`rex events` 推送事件流与原生程序状态。
- **`auto`（可选）**：自动探测本机后端（探测 Rex 时强制携带 `--autostart=false`，绝不误拉起后台 Rex Server）；后续可扩展 `CompositeBackend` 同机并管 `tmux` 与 `rex`。

---

## 2. 概念模型映射（Matrix ↔ `tmux` ↔ `Rex`）

Rex 的层级模型（`server → sessions → windows(tabs) → blocks(panes)`）与 Matrix 的 Window 级持久化档案模型高度对齐：

| Matrix 概念 | `tmux` 后端 | `Rex` 后端 | 说明 |
|---|---|---|---|
| **Backend Server** | `tmux -L <socket>` | `rex -S <endpoint>` (`REX_SERVER`) | 支持本地 Unix Socket、SSH 或 Tailscale HTTPS |
| **Session 分组** | `tmux session` (`$0`, name) | `rex session` (`-s`, ID / label) | 默认作为 Roster 的 `groupName` |
| **任务主实体** | `tmux window` (`@1`) | `rex window` (`-w`, tab) + 活跃 `block` (`-b`, pane) | 与现有 `byTmuxWindow` 选取 `active pane` 的逻辑一致 |
| **进程树入口 PID** | `#{pane_pid}` | `rex block inspect --json` / `rex block call -b <id> process` | 直接复用现有 `proc-tree.ts` → Claude / `dsh` 适配器 |
| **元数据标记** | `@agent_hub_managed` / `@agent_hub_kind` / `@agent_hub_record_id` | Node 本地索引 + 环境变量注入 + Hub 账本回退匹配 | Rex 无自定义 window option，见第 3.2 节 |
| **文本与按键注入** | `send-keys -l` / `load-buffer` + `paste-buffer -p` | `rex send <text>`（多行走 stdin 原样传输）+ `rex send-key enter\|ctrl+c` | 避免 Shell 转义与多行误提交 |
| **屏幕快照采集** | `tmux capture-pane -p -S -N` | `rex capture --trim`（可选 `--format=html`） | 复用 `GenericAdapter` 与灾后 `lastOutputSnapshot` |
| **状态变更发现** | 2 秒周期轮询 `list-panes` | **`rex events --json` 推送事件流** + 低频兜底对账 | 状态同步延迟由 2s 降至百毫秒级 |

---

## 3. 四个核心技术难点与设计解法

### 3.1 难点 1（最关键）：Rex CLI 无 `rex attach`，Web Terminal (`xterm.js`) 怎么实现？

现有 `PtyManager` 依赖 `node-pty` 运行 `tmux attach-session` 来向浏览器传输原始 VT 字节流。但 Rex 本身是终端客户端，官方 `rex` CLI 不提供 `rex attach` 子命令。

**解法：抽象 `TerminalStreamDriver`，分两阶段落地：**

1. **Phase 1（MVP · 零协议逆向风险，快速可用）**：
   - **Chat 控制台 100% 完整**：Claude Code / `dsh` 原生日志流、审批条、多行 Prompt（`rex send`）、中断（`rex send-key ctrl+c`）、Git Diff / 文件浏览器 / Live Preview / 灾后恢复中心均不依赖 `attach`，全部原生可用。
   - **Web Terminal 采用「快照交互模式（`RexSnapshotStreamDriver`）」**：
     - 由 `rex events --json` 驱动（配合 ~300ms 节流）调用 `rex capture --trim` 刷新屏幕内容到 `xterm.js`；
     - 浏览器键盘输入与移动端快捷栏（`Ctrl+C`、`Esc`、`↑`、`↓`、`Enter` 等）通过 `rex send` / `rex send-key` 转发；
     - 本地桌面场景额外提供 **「在 Rex 中聚焦（`rex focus -b <id>`）」** 快捷按钮。
2. **Phase 2（完整体 · 原生双向 Web Terminal）**：
   - 实现 **`RexSocketStreamDriver`**：使用 Node `net.createConnection` 直连 Rex Server Unix Socket / Server API（参考 `wendo rex attach` 桥接器与 `rcarmo/rexweb` 协议适配思路）：
     - 订阅指定 `blockId` 的 PTY 输出流、同步 `resize(cols, rows)`、转发原始按键字节流、断开仅 detach client 不杀 block；
   - **额外收益**：此模式下不再依赖 `node-pty` 原生 C++ 预编译产物（绕开 macOS `spawn-helper` 权限与跨平台 ABI 编译痛点）。
   - 通过 `SessionMeta.terminalMode: 'native' | 'snapshot'` 让前端明确展示当前模式。

### 3.2 难点 2：无 `@agent_hub_*` 自定义选项，接管状态与灾后绑定如何持久化？

Rex 不提供类似 `tmux` 的任意 K/V window options 与 hooks。

**解法：三层无侵入元数据绑定**
1. **Node 本地元数据索引（`~/.agent-hub/node-backend-meta.json`）**：
   - 以 `blockId` / `windowId` 为键原子写入 `{ managed, agentKind, hubSessionId, recordId, groupName, updatedAt }`，定期清理已消失的 ID。
2. **启动/恢复时环境变量注入**：
   - 注入 `AGENT_HUB_RECORD_ID`、`AGENT_HUB_SESSION_ID`、`AGENT_HUB_HOOK_URL`、`AGENT_HUB_SHELL_HOOK_URL`、`AGENT_HUB_HOOK_SECRET`，完整复用 Claude HTTP Hooks 与 Shell `preexec` Hook。
3. **复用 Hub `TerminalLedgerService` 三级回退匹配**：
   - ① `meta.recordId` → ② `nodeId + externalSessionId` → ③ `nodeId + sessionName + windowName + cwd`，即使本地索引丢失也不会产生重复档案。

### 3.3 难点 3：发挥 Rex 的原生增强能力

1. **事件流低延迟同步**：后台监听 `rex events --json`（断线指数退避重连），收到 session/window/block 变更即刻触发 `pollOnce()`，辅以 5~10 秒低频对账。
2. **原生程序状态信号**：调用 `rex block call -b <id> process` 获取 `idle` / `working` / `blocked` / `finished`（及 OSC 7501 状态），映射为 Matrix `StatusSignal`，提升非 Claude/dsh Agent 与通用 CLI 的状态准确度。
3. **关机持久化互补**：`rex server stop`（不带 `--discard`）保存会话布局，配合 Matrix 的跨机 Terminal Ledger（命令历史 + Agent `--resume`）形成双保险。

### 3.4 难点 4：生态与运维风险控制

1. **闭源 + Beta 期接口变动**：启动时运行 `rex version` 与 `rex server status --autostart=false` 检查 CLI 版本与 API revision；所有 `--json` 解析使用 Zod 宽松 Schema，解析失败给出清晰升级指引而非崩溃。
2. **探测不误启 Server**：全部只读探测必须带 `--autostart=false`。
3. **Linux 远程机驻留**：文档明确指引执行 `rex server install`（配置 systemd user unit + `loginctl enable-linger`），远程切 session 需开启 Rex 的 Remote Control 设置。

---

## 4. 核心接口与代码改动设计

### 4.1 `SessionBackendDriver`（`packages/node/src/backend/types.ts`）

```typescript
export type SessionBackendKind = 'tmux' | 'rex';

export interface BackendCapabilities {
  readonly interactivePty: 'native' | 'snapshot';
  readonly nativeEvents: boolean;
  readonly nativeProcessState: boolean;
  readonly supportsWindowOptions: boolean;
}

export interface DiscoveredUnit {
  readonly backend: SessionBackendKind;
  readonly sessionId: string;       // tmux: $0 | rex: session UUID
  readonly sessionName: string;     // tmux: session_name | rex: session label
  readonly sessionCreatedSec: number;
  readonly windowId: string;        // tmux: @1 | rex: window UUID
  readonly windowIndex: number;
  readonly windowName: string;
  readonly windowActive: boolean;
  readonly unitId: string;          // tmux: pane_id (%3) | rex: block UUID
  readonly unitPid: number;
  readonly cwd: string;
  readonly currentCommand: string;
  readonly active: boolean;
  readonly dead: boolean;
  readonly title: string;
  readonly managed: boolean;
  readonly agentKindHint: AgentKind | null;
  readonly hubSessionIdHint: string | null;
  readonly recordIdHint: string | null;
  readonly nativeState?: 'idle' | 'working' | 'blocked' | 'finished';
}

export interface SessionBackendDriver {
  readonly kind: SessionBackendKind;
  readonly capabilities: BackendCapabilities;

  getVersion(): Promise<string | null>;
  listUnits(): Promise<readonly DiscoveredUnit[]>;
  hasSession(target: string): Promise<boolean>;
  createOrAttachWindow(
    input: CreateSessionInput,
    options?: CreateUnitOptions,
  ): Promise<CreatedUnit>;
  adoptUnit(target: string, managed: boolean, agentKind?: AgentKind): Promise<void>;
  focusUnit?(unitId: string): Promise<void>;
  renameSession(target: string, newName: string): Promise<void>;
  killWindow(windowId: string): Promise<void>;
  killSession(target: string): Promise<void>;
  sendInput(unitId: string, text: string, submit?: boolean): Promise<void>;
  sendKey(unitId: string, key: string): Promise<void>;
  captureOutput(unitId: string, lines?: number): Promise<string>;
  subscribeEvents?(onEvent: () => void): () => void;
}
```

### 4.2 `TerminalStreamDriver`（`packages/node/src/pty/types.ts`）

```typescript
export interface AttachStreamOptions {
  readonly streamId: number;
  readonly sessionId: string;
  readonly windowId?: string;
  readonly unitId?: string;
  readonly cols: number;
  readonly rows: number;
  readonly onData: (chunk: Uint8Array) => void;
  readonly onClose: (reason: string) => void;
}

export interface TerminalStreamDriver {
  readonly mode: 'native' | 'snapshot';
  attach(options: AttachStreamOptions): void;
  write(streamId: number, data: Uint8Array): void;
  resize(streamId: number, cols: number, rows: number): void;
  close(streamId: number): void;
  closeAll(): void;
  activeCount(): number;
}
```

### 4.3 `RexDriver` 实现要点（`packages/node/src/backend/rex-driver.ts`）

- 所有 CLI 调用一律使用 `execFileAsync('rex', [...serverArgs, '--autostart=false', ...args])`，禁止 shell 拼接。
- `listUnits()`：`rex ls --json` → 限流并发 `rex session inspect <id> --json` / `rex block ls --json` → 合并 `NodeBackendMetaStore` → 可选查询 `rex block call -b <id> process`。
- `sendKey()`：将 Matrix 内部按键常量（`C-c`、`Enter`、`Escape`、`Up`、`Down`、`Tab`）映射为 Rex 按键名（`ctrl+c`、`enter`、`escape`、`up`、`down`、`tab`）。
- `createOrAttachWindow()`：复用抽离后的 `backend/worktree.ts`；已存在 session 时调 `rex window new`，否则调 `rex session new`，写入本地元信息后通过 `rex send` + `rex send-key enter` 发送启动命令。

### 4.4 Shared / Hub / Web 最小向后兼容改动

- 数据库与 Wire 协议保留现有 `tmuxName` / `tmuxSessionId` 字段不破坏兼容；
- 增量增加：
  - `NodeSummary.backend?: 'tmux' | 'rex'`
  - `SessionMeta.backend?: 'tmux' | 'rex'` 与 `SessionMeta.terminalMode?: 'native' | 'snapshot'`
  - `StreamOpenParamsSchema` 的 `pty` 分支增加可选 `unitId?: string`
- Web 端：
  - `NodesModal` 展示节点后端徽标，生成 `agent-node` 命令时支持切换 `--backend rex`；
  - `WebTerminal` 在 `terminalMode === 'snapshot'` 时展示轻量提示条与可选「在 Rex 中聚焦」按钮。

---

## 5. 五大核心能力兼容矩阵

| Matrix 功能模块 | Phase 1（CLI + 快照终端） | Phase 2（+ Rex Socket 直连） |
|---|---|---|
| 多机节点接入 / Tailscale 配对 | 完全支持 | 完全支持 |
| 员工看板 & 状态识别 | **优于 tmux**（`rex events` + 原生状态） | **优于 tmux** |
| Chat 控制台（Claude Code / `dsh`） | 完全支持 | 完全支持 |
| 多行 Prompt / 审批 / 中断 | 完全支持 | 完全支持 |
| Git Diff / 文件浏览 / 端口预览 | 完全支持 | 完全支持 |
| 终端账本 & 重启后按需恢复 | 完全支持 | 完全支持 |
| Web Terminal (`xterm.js`) | 快照交互模式 | **原生全双工流（免 `node-pty`）** |

---

## 6. 分阶段实施路线

1. **Phase 0 — 驱动层解耦（零行为变化，约 0.5 天）**
   - 抽出 `SessionBackendDriver`、`TerminalStreamDriver`、`backend/worktree.ts`、`NodeBackendMetaStore`；
   - `TmuxDriver` 与 `PtyManager` 适配为默认实现，保证现有测试 100% 通过。
2. **Phase 1 — Rex CLI 后端 MVP（约 1.5~2 天）**
   - 实现 `RexDriver` 与 `RexSnapshotStreamDriver`，补充 CLI `--backend rex|tmux|auto` 与 `--rex-server` 参数；
   - 基于真实 `rex --json` fixture 完成 ≥80% 单元测试覆盖率，并更新 Web `NodesModal` / `WebTerminal` 与中英文使用文档。
3. **Phase 2 — 原生 Rex Socket 实时终端（约 2~3 天）**
   - 锁定稳定版 Rex Server Unix Socket 协议修订号，实现 `RexSocketStreamDriver`，提供与 `tmux attach` 同等级的真双向流与自适应 resize。
4. **Phase 3（可选）— 开源兼容协议备选**
   - 按社区需求评估兼容开源 `rexweb` 协议端口，为不愿依赖闭源二进制的环境提供替代路径。

---

## 7. 参考资料

- [Rex CLI Quick Reference (mizchi/skills)](https://github.com/mizchi/skills/blob/fe0655eef133d71839251aecf8fd13ca6a9eeb80/rex/references/cli.md)
- [Rex Cheat Sheet: Shortcuts, CLI, Config, and Sessions (Moshi)](https://getmoshi.app/articles/rex-cheatsheet)
- [Rex terminal on Android and iPhone, over SSH (Lirafy)](https://lirafy.dev/en/blog/rex-terminal-on-android)
- [Trying Out the Beta Version of Superlogical's Rex (DevelopersIO)](https://devio2025-ecs-main-v3.developers.io/en/articles/reona-superlogical-rex-beta-try/)
- [workmux — Rex Backend Guide (`raine/workmux`)](https://github.com/raine/workmux/blob/e76bb06daa21098c37412c003bf25320165b3e03/docs/src/content/docs/guide/rex.mdx)
- [Fleetlayer — Supported Session Managers (`fleetlayer/fleetlayer`)](https://github.com/fleetlayer/fleetlayer/blob/c1febaade924ad8510cf4492f580b10cb56f31bb/docs/requirements.md)
- [rexweb — Independent Rex-compatible Web Terminal Server (`rcarmo/rexweb`)](https://github.com/rcarmo/rexweb)
