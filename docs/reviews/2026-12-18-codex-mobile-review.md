# Code Review 与重构方案（2026-12-17 ~ 2026-12-18 变更）

> **审查范围**：`1eb4c9b` → `e611145`（共 8 个提交，涵盖移动端 Capacitor App、OpenAI Codex CLI 原生适配、节点目录选择器及连续 4 轮线上修补）  
> **审查日期**：2026-12-18  
> **执行计划**：分 Phase 1（止血修复）与 Phase 2（核心模块瘦身与职责归位）立即实施，Phase 3 纳入 Roadmap 后续演进。

---

## 1. 整体诊断

近两日的功能主干已跑通，但因多轮“按症状打补丁”，留下了明显的安全边界缺陷、并发/状态机 Bug、性能退化与单文件膨胀：

1. **Codex 适配打了 5 轮补丁**（`a5295c7` → `7c31dcb` → `1c4cd75` → `5f7b61b` → `e611145`），引入跨目录 rollout 抢占、审批弹窗误匹配历史滚屏、重启后漏检审批、同屏多次 `tmux capture-pane` 及同步递归扫盘等问题；
2. **移动端（`65c8838`）存在真机闭环与安全隐患**：冷启动深链接重定向死循环、`allowNavigation: ['*']` 暴露原生桥给外链、Web 主包因静态引入 `html5-qrcode` 暴涨 +43%（`845 kB` → `1.21 MB`）、Web 内扫码不写入已保存 Hub；
3. **工程规范失守**：`runtime.ts`（1,361 行）、`codex-parser.ts`（949 行）、`adapters.test.ts`（1,339 行）均大幅超过 800 行上限；Claude/Codex Hook 逻辑高度重复；`e611145` 使用 `git add -A` 混入了无关站点与文档改动。

---

## 2. 问题清单（按严重程度）

### CRITICAL

| 编号 | 位置 | 缺陷描述 | 修复目标 |
|---|---|---|---|
| **C1** | `packages/mobile/capacitor.config.ts:9`<br>`packages/mobile/ios/App/App/Info.plist:31` | `allowNavigation: ['*']` + 全局 `NSAllowsArbitraryLoadsInWebContent`：用户在 Chat/Preview 点击外部链接会使 WebView 跳至任意第三方域名并注入 Capacitor 原生桥 | 在原生壳/Web 侧收敛外链导航（非当前 Hub Origin 改用系统浏览器打开），iOS ATS 仅保留本地网络需求 |
| **C2** | `packages/mobile/src/main.ts:325`<br>`packages/web/src/native/mobile-native.ts:123`<br>`packages/web/src/native/useNativeShell.ts:44` | 冷启动 `matrix://pair?...` 深链接死循环：本地壳消费 `getLaunchUrl()` 跳转到 Hub 后，远程 `useNativeShell` 再次读取同一个未清空的 `getLaunchUrl()` 并重复 `location.replace`，直接烧毁单次 `mobile_token` 并无限重载 | 远程 `useNativeShell` 仅监听热启动 `appUrlOpen`（或记录已消费的 launch URL 指纹去重），禁止二次重定向 |
| **C3** | `packages/node/src/adapters/codex-parser.ts:886`<br>`packages/node/src/runtime.ts:1212` | Codex 审批检测三大 Bug：① `findIndex` 从 80 行顶部匹配且不校验激活菜单，会永久误报历史滚动输出；② `!state.activeWork` 导致 `agent-node` 重启后漏检已卡住的审批弹窗；③ `approve` 立刻清空 `pendingApprovalIds` 导致下轮轮询重复弹窗 | 改为从屏幕底部向上匹配并校验底部激活菜单 + `stripAnsi`；移除 `!state.activeWork` 门控；增加 `recentlyResolved` 防抖窗口（6s）；将 TUI 检查收口到独立 `codex-tui-inspector.ts` |

### HIGH

| 编号 | 位置 | 缺陷描述 | 修复目标 |
|---|---|---|---|
| **H1** | `packages/node/src/adapters/codex-adapter.ts:286` | `isRolloutOwner` 在 `this.states` 中跨所有 `cwd` 比较 `pendingAt`/`windowCreatedAtMs`，会导致两个不同项目的 Codex 会话互相阻止绑定 rollout | `CodexTailState` 记录规范化 `cwd`，`isRolloutOwner` 仅在同 `cwd` 未绑定会话间竞争 |
| **H2** | `packages/web/src/native/mobile-native.ts:2-7` | 顶层静态导入 `@capacitor/barcode-scanner` 把 `html5-qrcode`（~366 kB）打进普通桌面/移动 Web 主包（+43%） | 改为运行时检测 `window.Capacitor?.isNativePlatform?.()` 后动态 `import()` 原生插件，Web 主包降回 `~850 kB` |
| **H3** | `packages/node/src/adapters/codex-rollout.ts:62`<br>`packages/node/src/adapters/codex-adapter.ts:173`<br>`packages/node/src/runtime.ts:720,1227` | ① 未绑定 Codex 会话每 2s 同步遍历 `~/.codex/sessions` 读 60 个文件阻塞事件循环；② 同一 pane 每轮最多 spawn 3 次 `tmux capture-pane`；③ retry 与 approval 抓屏逻辑割裂 | ① `rollout` 定位缓存 `(filePath, mtimeMs) → meta` 避免重复打开未变文件；② 每轮每个 pane 最多抓一次屏并共享给适配器与快照器；③ retry + approval 统一归位至 `codex-tui-inspector.ts` |
| **H4** | `packages/node/src/adapters/codex-parser.ts:253,409,540` | ① 0.178 数组 `input_text` 内嵌 JSON 字符串（如 `{"chunk_id":...,"output":"...\u001b[..."}`）未解包且未剥离 ANSI；② 消息 ID 未优先使用 `payload.id`；③ `usage_summary` ID 仅哈希 token 数值导致跨回合误覆盖 | 解包数组元素中的内嵌 JSON `output`/`exit_code` 并 `stripAnsi`；消息 ID 优先用 `payload.id`；usage 去重纳入 `turn_id`/`response_id` |
| **H5** | `packages/node/src/workspace/dir-browser.ts:44`<br>`packages/hub/src/routes/api.ts:389` | `fs.dirs` 无根目录边界限制，可遍历节点全盘任意目录并跟随越界软链；串行 `await fs.stat` 易受慢挂载影响 | 增加可配置 `browseRoots`（默认限定在 `$HOME` 内，支持 `--browse-root` 自定义或显式放开）；限制并发 stat 并校验软链目标仍在允许根内 |
| **H6** | `packages/web/src/native/mobile-native.ts:58` | 远程 Web 内扫码切换 Hub 跳过 `/api/health` 探活且未同步写入 `@capacitor/preferences` 的 `HubStore` | 复用探活与 `HUBS_STORAGE_KEY` 写入逻辑，确保 App 内任意入口扫码都写入「已保存的 Hub」 |

### MEDIUM

| 编号 | 位置 | 缺陷描述 | 修复目标 |
|---|---|---|---|
| **M1** | `runtime.ts` (1361 行) / `codex-parser.ts` (949 行) / `adapters.test.ts` (1339 行) | 严重超过 800 行文件红线，职责混杂 | 拆分 `hook-router.ts`、`codex-tui-inspector.ts`、`codex-adapter.test.ts` 等高内聚模块 |
| **M2** | `runtime.ts:962,1051`<br>`codex-parser.ts:37` | `handleHookEvent` 与 `handleCodexHookEvent` 大量重复；`CodexTailState.approvalByRequestId` 为死代码 | 抽离统一 Hook 路由器；删除死代码 |
| **M3** | `packages/node/src/tmux/driver.ts:345` | 所有短 ASCII 命令都被强加 200ms 延迟，而短 CJK 文本仍走 `send-keys -l` 易被 TUI 丢键 | 含非 ASCII/CJK 或多行/长文本统一走 `load-buffer` + `paste-buffer -p` + 200ms settle；短纯 ASCII 保持 40ms 快速路径 |
| **M4** | `CreateSessionModal.tsx` / `DirectoryPickerModal.tsx` | 切节点不清理旧 `cwd`；刷新按钮 tooltip 文案错误（误用 `browseLoading`） | 切换 `nodeId` 时清空来自其他机器的旧 `cwd`；修复刷新按钮文案 |

---

## 3. 执行进度追踪

- [x] **文档归档**：保存本 Review 与重构方案至 `docs/reviews/2026-12-18-codex-mobile-review.md`
- [x] **Phase 1（止血修复）**：C1 / C2 / C3 / H1 / H2 / H4 / H5 / H6 / M4
  - Web 主包体积从 `1,211.51 kB`（gzip `346.11 kB`）降至 `863.84 kB`（gzip `241.12 kB`），`html5-qrcode`（`337 kB`）拆出为原生扫码按需 chunk；
  - 修复冷启动 `matrix://pair` 深链接死循环、原生外链防越界劫持、Web 内扫码探活 + 写 `HubStore`；
  - 修复 Codex 审批检测底部锚定 + 重启不漏检 + 6s 防抖、跨 `cwd` rollout 隔离、0.178 嵌套 JSON/ANSI 工具输出解包、按 `turn_id` 去重用量；
  - 收紧 `fs.dirs` 目录浏览边界（默认限定 `$HOME`，支持 `--browse-root` / `AGENT_NODE_BROWSE_ROOTS`）并修复切换节点清空旧 `cwd` 及刷新按钮 tooltip。
- [x] **Phase 2（模块瘦身与职责归位）**：H3 / M1 / M2 / M3
  - `packages/node/src/runtime.ts`：`1,361` 行 → `787` 行（抽离 `runtime-rpc.ts` `337` 行与 `hooks/hook-router.ts` `234` 行）；
  - `packages/node/src/adapters/codex-parser.ts`：`949` 行 → `686` 行（抽离 `codex-tui-inspector.ts` `333` 行与 `codex-sanitize.ts` `245` 行）；
  - `CodexAdapter` 单次 `capturePane` 复用至 `CommandTracker` 快照；`codex-rollout.ts` 增加有界 `(mtimeMs, size)` 首行元数据缓存；
  - `TmuxDriver.sendInput` 对非 ASCII/CJK 与多行统一走 bracketed paste + 200ms settle，纯 ASCII 短命令恢复 40ms 快速路径；
  - 拆分 `adapters.test.ts`（`1,339` 行 → `372` 行 + `codex-adapter.test.ts` + `codex-tui-inspector.test.ts` + `hook-router.test.ts`），全量 `37` 个测试文件 / `160` 个用例通过。
- [ ] **Phase 3（Roadmap 后续）**：CI Android SDK 校验、移动端常驻切 Hub 入口、`codex app-server` 原生托管协议
