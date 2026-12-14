# 设计方案：Matrix 本地桌面客户端（Desktop App with Floating Summon Widget）

> **状态**：Roadmap 规划中（Proposed）  
> **目标版本**：`v0.2+`  
> **定位**：为 Matrix (Agent Hub) 提供本地桌面客户端，以 **桌面悬浮球 / 悬浮胶囊（Floating Orb）** 常驻桌面，点击或全局快捷键一键唤起主工作区窗口；同时接管本机 Hub 守护进程生命周期，实现「双击即用、不打开浏览器也能随时监控与唤起 Agent」。

---

## 1. 产品目标与核心体验

### 1.1 解决什么问题
当前 Matrix 通过浏览器访问 `http://127.0.0.1:7777`（或远程 Hub 域名），存在三个桌面场景缺口：
1. **入口太深**：浏览器标签页容易被淹没；想快速查看是否有 Agent 等待审批、或临时给 Agent 发一句指令，需要切标签或重新打开 URL。
2. **本地 Hub 需要手动启动**：每次重启电脑后都要手动运行 `agent-hub hub start` 并保持终端窗口存活。
3. **缺少系统级唤醒与提醒**：没有全局热键、系统托盘、原生通知、Dock 角标，手机端扫码/IM 通知之外缺少桌面原生触达。

### 1.2 核心体验（一句话）
> **桌面上常驻一个半透明悬浮球/胶囊，实时显示 Agent 聚合状态；点一下（或按全局热键）立即在屏幕中央/悬浮球旁唤起 Matrix 主窗口；再点一下或按 `Esc` 收起回悬浮态。右键悬浮球可快速操作，系统托盘常驻兜底。**

### 1.3 三种窗口形态

| 形态 | 说明 | 关键交互 |
|---|---|---|
| **1. 悬浮球 / 悬浮胶囊（Floating Orb）** | 透明无边框、始终置顶的小窗口（圆形 `56×56` 或胶囊 `168×44` 两种样式可切换），可自由拖拽并吸附屏幕左右/四角边缘，记忆多显示器位置 | **左键单击**：唤起/隐藏主工作区窗口（默认在悬浮球附近或当前显示器居中弹出）<br>**右键 / 长按**：快捷菜单（新建会话、查看待审批列表、隐藏悬浮球、静音提醒、打开设置、退出）<br>**拖拽**：移动，松手自动吸附并持久化坐标<br>**状态可视化**：环形呼吸灯 + 数字角标（运行中 / 等待审批 / 错误） |
| **2. 主工作区窗口（Main Workspace Window）** | 完整复用现有 Matrix Web UI（Roster、Chat、Terminal、Diff/Files、Preview、Recovery Center、Nodes） | 点击悬浮球 / 全局热键显示/隐藏；默认「失焦即隐藏（可关闭）」类似 Spotlight 面板体验；可切换为常规独立窗口常驻；无边框或隐藏标题栏内嵌交通灯按钮；`Esc` 收起 |
| **3. 系统托盘 / 菜单栏图标（Tray）** | 操作系统托盘/菜单栏常驻图标 | 显示 Hub 运行状态，菜单含：打开主窗口、显示/隐藏悬浮球、待审批会话列表直达、开机自启开关、Hub 连接模式（本地/远程）、退出 |

---

## 2. 悬浮球状态回流设计（Live Attention）

主窗口隐藏时，桌面壳仍在后台保持与 Hub 的 WebSocket 连接，实时汇总全机队状态到悬浮球：

- **状态聚合纯函数**（放入 `@agent-hub/shared`，可单测）：
  `summarizeFleetAttention(sessions)` →
  ```ts
  {
    attentionCount: number;   // waiting_approval + error 数量
    waitingApproval: number;
    errorCount: number;
    runningCount: number;
    worstStatus: 'error' | 'waiting_approval' | 'running' | 'idle' | 'none';
  }
  ```
- **视觉反馈**：
  - `waiting_approval`：琥珀色脉冲光环 + 角标数字；点击悬浮球直接进入待审批筛选/首个待审批会话；
  - `error`：红色角标；
  - 仅 `running`：绿色细环；
  - 全部 `idle` 或无会话：低存在感半透明灰/品牌色。
- **悬停预览（可选）**：鼠标悬停悬浮球 300ms 展开迷你卡片，列出正在等待审批或运行中的前 3 条会话（任务名 + 节点 + 状态），点击直达。
- **通知去重**：仅当状态从非 `waiting_approval` 变为 `waiting_approval` 时触发一次原生系统通知（带「查看」「批准/拒绝」快捷按钮），避免轮询抖动重复轰炸。

---

## 3. Hub 运行模式与生命周期管理

桌面客户端支持两种连接模式，可在托盘菜单/设置中切换：

### 3.1 本地内置 Hub 模式（Local Hub · 默认）
- 桌面壳内置 **Hub Supervisor** 负责启动/守护本机 Hub：
  - 启动顺序：检测配置端口（默认 `127.0.0.1:7777`，若被占用则自动探测空闲端口并记住）是否已有 Matrix Hub（请求 `/api/health`）：
    - 已有兼容 Hub → 直接复用接入，不重复拉起；
    - 否则以子进程方式启动 `agent-hub hub start --host 127.0.0.1 --port <port>`（优先使用应用内置的 Hub 入口，避免要求用户全局装 CLI/Node）；
  - 健康巡检（每 5s `/api/health`）；异常退出按指数退避自动重启，重启失败通过通知/托盘红点提示并给出日志入口；
  - 应用退出时优雅发送 SIGTERM 并等待 Hub 清理（`tmux` / `terminal_records` 本身独立持久化，不受影响）。
- 首次启动引导：若检测到尚未初始化管理员（`~/.agent-hub/hub.sqlite` 不存在），弹出本地初始化页（用户名 / 密码）自动完成 `agent-hub init` 并登录。

### 3.2 远程 Hub 模式（Remote Hub）
- 直接连接远程 Hub 地址（如 Tailscale `http://100.x.y.z:7777` 或公网 `https://hub.example.com`），复用现有账号密码登录与 Cookie 会话；支持保存多个 Hub Profile 快速切换（例如「本机」 /「公司 GPU 集群」）。
- 桌面端状态同步与悬浮球聚合能力完全一致，只是遥测来自远程 Hub。

---

## 4. 技术选型

### 4.1 框架对比

| 维度 | **Electron（推荐 Phase 1）** | Tauri v2（备选） |
|---|---|---|
| 团队技术栈匹配 | 全 TypeScript，无新增语言/工具链 | 需引入 Rust 工具链与多平台交叉编译 |
| Hub 运行时依赖 | 内置 Node 运行时，可直接 `utilityProcess.fork` 运行 Hub 编译产物，无需用户另装 Node | WebView 外壳不含 Node，需依赖系统 Node 或额外打包 Node SEA 二进制（~80MB，体积优势缩水） |
| 透明/置顶悬浮窗 | `BrowserWindow({ transparent, frame:false, alwaysOnTop, skipTaskbar })` 成熟稳定 | 支持，但 Linux Wayland 透明窗/输入区域有已知限制 |
| 渲染一致性 | 内置 Chromium，与现有 Web UI（xterm.js / Tailwind v4）零差异 | 依赖系统 WebView（macOS WKWebView / Windows WebView2 / Linux WebKitGTK），需额外兼容测试 |
| 包体与内存 | 安装包 ~120–160MB，常驻约 150–250MB | 壳 ~10–15MB、内存 ~40–80MB（依赖系统 WebView） |
| 自动更新/签名公证 | `electron-updater` + `electron-builder` 生态成熟 | `tauri-plugin-updater` 同样成熟，但需 Rust 签名流水线 |

**结论**：**Phase 1 采用 Electron**（最快落地、复用 TS Monorepo 与 Hub Node 运行时、透明悬浮窗与 xterm.js 兼容性最稳）。要求 Electron 版本内置的 Node 满足 Matrix 依赖的 `node:sqlite`（WAL）与 `node:zlib` Zstandard（Node `>=22.15`，优先 Node 24），启动时做能力自检。若后续对常驻内存/包体有强诉求，再评估 Tauri v2 轻量外壳。

### 4.2 关键实现架构

```text
packages/desktop (@agent-hub/desktop, Electron)
├── src/main/
│   ├── app.ts                 # 单实例锁、生命周期、协议注册 (matrix://)
│   ├── windows/orb-window.ts  # 透明无边框置顶悬浮球窗口（多屏坐标持久化、边缘吸附）
│   ├── windows/main-window.ts # 主工作区窗口（加载 Hub URL、失焦隐藏/常驻模式切换）
│   ├── tray/tray.ts           # 托盘/菜单栏图标与菜单、Dock 角标
│   ├── hub/hub-supervisor.ts  # 本地 Hub 探测、拉起、健康检查、退避重启、优雅退出
│   ├── notifications/         # 后台 WS 订阅 + 状态跃迁通知去重
│   ├── settings/store.ts      # 偏好（悬浮球位置/样式、热键、自启、Hub Profile），密钥走 safeStorage
│   └── ipc.ts                 # Zod 校验的 IPC 通道
├── src/preload/
│   └── desktop-preload.ts     # contextBridge 暴露 window.matrixDesktop 最小 API
├── src/renderer/
│   └── orb/                   # 悬浮球透明页面（独立 Vite 入口 orb.html）
└── electron-builder.yml       # dmg / nsis / AppImage 打包与自动更新配置
```

- **主窗口认证零改造**：主窗口直接加载 Hub 同源地址（`http://127.0.0.1:<port>/`），现有 `HttpOnly; SameSite=Strict` Cookie 登录与移动端扫码逻辑天然可用，无需改 Hub 鉴权模型；远程模式直接加载远程 Hub HTTPS 地址。
- **悬浮球数据流**：桌面主进程（或隐藏的 background renderer）持有一条已登录的 Hub WebSocket / REST 状态通道；状态变化通过 IPC 推送给悬浮球透明窗口渲染（不依赖悬浮球页面直接跨域访问 Hub）。
- **复用 Web 代码**：`packages/web` 新增轻量入口 `orb.html` + `OrbApp.tsx`（或直接放在 `packages/desktop/src/renderer/orb`），复用主题色与 `@agent-hub/shared` 的 `summarizeFleetAttention`；主窗口直接复用现有 `packages/web` 完整产物。
- **Hub 复用**：`packages/desktop` 通过 `utilityProcess.fork` 启动 `packages/cli` 的 Hub 入口（或裁剪后的 hub 启动函数），与现有 SQLite / WS 服务完全一致。

---

## 5. 原生系统能力清单

| 能力 | 说明 |
|---|---|
| **全局快捷键** | 默认 `⌥Space`（macOS）/ `Alt+Space`（Windows/Linux），可自定义；切换主窗口显示/隐藏 |
| **点击悬浮球唤起** | 单击切换主窗口；右键/长按快捷菜单；悬停显示待审批预览 |
| **拖拽与边缘吸附** | 悬浮球支持拖拽、多显示器与全屏 Space 记忆坐标、贴边自动吸附、透明度可调 |
| **窗口失焦自动收起（可选）** | 「Focus Panel 模式」：点击应用外区域自动隐藏主窗，再次点悬浮球瞬间恢复；也可切换为普通独立窗口常驻 |
| **系统通知** | 原生通知（`waiting_approval` / `error` / 任务完成），支持点击直达对应会话；可一键静音 |
| **Dock / 任务栏角标** | 显示待处理（等待审批 + 错误）数量 |
| **开机自启** | 托盘菜单一键开关；macOS 登录项 / Windows 启动项 / Linux `.desktop` autostart |
| **单实例锁** | 重复启动时唤起已有实例主窗口 |
| **深链接协议** | `matrix://session/<sessionId>`，后续可被 IM 桥接、通知、外部工具直接唤起 |
| **自动更新** | `electron-updater` 增量更新 + 签名校验；支持稳定 / Beta 通道 |
| **系统托盘兜底** | 关闭主窗口不退出应用；托盘菜单可随时重新显示悬浮球或退出 |

---

## 6. 安全设计

- Electron `contextIsolation: true`、`nodeIntegration: false`、`sandbox: true`；主窗口与悬浮球窗口使用不同 preload 最小权限集。
- 所有 IPC 消息使用 Zod Schema 校验；禁止渲染进程任意指定文件路径或执行命令。
- `will-navigate` / `setWindowOpenHandler` 白名单仅允许 Hub 源（本地 loopback 或已配置远程 Hub），外链一律交给系统默认浏览器打开。
- 远程 Hub 地址仅允许 `https://`（以及 `http://127.0.0.1` / `http://localhost` / Tailscale `100.64.0.0/10` 局域明文提示）；保存的 Token 使用 OS Keychain / `safeStorage` 加密。
- 自动更新必须校验签名；打包产物执行 macOS notarization 与 Windows 代码签名。

---

## 7. Monorepo 改造范围

| 包 | 改动 |
|---|---|
| **新建 `packages/desktop`** (`@agent-hub/desktop`) | Electron 主进程 / preload / 悬浮球 renderer / Hub Supervisor / Tray / 通知 / 打包配置 |
| `packages/shared` | 新增 `summarizeFleetAttention` 等纯函数与桌面偏好 Schema（复用 Zod 校验） |
| `packages/web` | 抽离可复用的主题 tokens；新增轻量 `OrbApp` 组件（或独立 orb 入口）；检测 `window.matrixDesktop` 时适配无边框标题栏与 `Esc` 收起逻辑 |
| `packages/cli` | 暴露可供 Electron `utilityProcess` 直接调用的 Hub 启动入口（保持现有 CLI 行为不变） |
| 根目录 / CI | 新增 `pnpm --filter @agent-hub/desktop build/package` 脚本与多平台打包流水线 |

---

## 8. 分阶段实施路线

### Phase 1 — macOS/Windows 基础桌面壳 + 悬浮球唤起（MVP）
1. `packages/desktop` 脚手架（Electron + electron-vite + electron-builder）；
2. Hub Supervisor（本地端口探测、拉起内置 Hub、health 巡检、优雅退出、首次初始化引导）；
3. 主窗口加载 Hub Web UI + 托盘图标 + 单实例锁；
4. **透明置顶悬浮球窗口**：显示聚合状态角标、可拖拽吸附并记忆位置、**左键点击切换主窗口显示/隐藏**、右键菜单；
5. 全局快捷键切换主窗口；`Esc` 或失焦收起（可配置）；
6. 单元测试（`summarizeFleetAttention`、Hub Supervisor 状态机、悬浮球坐标吸附纯函数）+ Playwright Electron E2E（启动→悬浮球可见→点击唤起主窗→再次点击隐藏）。

### Phase 2 — 原生体验补齐与跨平台发布
1. 原生系统通知（等待审批/错误，点击直达会话）+ Dock/任务栏角标 + 静音开关；
2. 登录自启、自动更新、深链接 `matrix://`；
3. 远程 Hub Profile 管理与切换、登录态复用；
4. Windows NSIS / Linux AppImage·deb 打包与 CI 签名、macOS 公证；
5. 悬浮球悬停迷你预览卡片（待审批/运行中前 3 条会话）。

### Phase 3 — 轻量交互增强（可选）
1. 悬浮胶囊「迷你任务条」模式：直接展开最近会话列表并支持快速发送简短指令 / 一键批准；
2. 可选「置顶小窗（Always-on-top Peek Panel）」：无需打开全屏主窗即可看某单个会话的 Chat/终端摘要；
3. 评估 Tauri v2 轻量壳替换可行性（如常驻内存或安装包体成为主要反馈）。

---

## 9. 风险与缓解

| 风险 | 缓解 |
|---|---|
| Electron 内置 Node 版本不满足 `node:sqlite` / zstd 要求 | 锁定 Electron 版本（Node ≥22.15 / 优先 24），启动档做 `node:sqlite` 能力自检并提示升级 |
| 透明置顶悬浮球在 macOS 全屏 Space / 多显示器行为不一致 | 提供「在所有桌面显示 / 仅当前桌面」开关，持久化每屏坐标；针对多屏写自动化与手工验收清单 |
| `7777` 端口被占用或已有旧 Hub 实例 | 先 `/api/health` 探测复用，冲突时自动选择空闲端口；明确区分「复用现有 Hub」与「拉起内置 Hub」 |
| 后台常驻内存占用偏高 | 主窗口默认销毁/隐藏时释放 xterm 缓冲（与 Web 端现有断连逻辑一致）；悬浮球窗口极轻量；提供「退出而非最小化到托盘」选项 |
| 自动更新失败导致不可用 | 双通道（stable/beta）、签名校验、失败自动回滚/保留旧版本并提示手动下载 |
| 跨平台签名与公证成本 | Phase 1 先 macOS 本地/自签分发验证体验，Phase 2 接入 CI 证书签名与公证 |

---

## 10. 验收标准

- 安装并启动桌面端后：桌面出现半透明悬浮球；**单击悬浮球可立刻唤起主工作区窗口，再次单击收起**；拖拽后位置在重启应用及多显示器切换后保持。
- 全局快捷键可在任意应用前台一键唤起/隐藏主窗口。
- 未手动运行 CLI 时，桌面端自动拉起本机 Hub 并正常展示会话；退出桌面端时正确回收 Hub 子进程；已有外部 Hub 运行时自动复用不冲突。
- 任一 Agent 进入 `waiting_approval` 时，悬浮球出现醒目角标并弹出一次系统通知，点击通知直达该会话。
- 主窗口隐藏期间 WebSocket 保持连接，重新唤起时状态为最新且无需重新登录。
- 所有新增纯函数与状态机单测覆盖率 ≥80%，Electron E2E 覆盖悬浮球唤起主链路。
