# 技术设计：OpenAI Codex CLI 原生支持（Codex Native Adapter）

> **状态**：Phase 0 / 1 / 2 已实现（rollout JSONL 适配、恢复命令、可选 Hooks 桥接）；Phase 3 `codex app-server` 托管模式待实现  
> **目标版本**：`v0.2+`  
> **目标**：让 Matrix 像原生支持 **Claude Code** 与 **DeepSeek Harness (`dsh`)** 一样，原生支持 **OpenAI Codex CLI (`codex`)**：自动发现 Codex 会话、渲染结构化 Chat 时间线（消息 / 工具调用 / 审批 / Token 用量）、状态识别、审批交互、以及重启后的 `codex resume` 一键续聊。

---

## 1. Codex CLI 运行模型与可观测面（2026 调研结论）

Codex CLI 是 Rust 编写的终端 Agent（npm `@openai/codex`，2026 年版本约 `0.14x ~ 0.16x`，迭代较快），与 Claude Code 类似，它同时提供三个可用于 Matrix 集成的观测/控制接口：

### 1.1 磁盘持久化：Rollout JSONL（零配置结构化日志）

- **路径**：`${CODEX_HOME:-~/.codex}/sessions/YYYY/MM/DD/rollout-<timestamp>-<uuid>.jsonl`
  - 每个 thread/session 一个文件，UUID（UUIDv7）即 `thread_id`；
  - 归档副本位于 `~/.codex/archived_sessions/`；
  - 超过 7 天后后台 worker 会 zstd 压缩为 `rollout-*.jsonl.zst`（追加前会物化回明文）。
- **现代行信封（约 ≥ v0.44）**：
  ```json
  { "timestamp": "2026-04-20T16:44:37.772Z", "type": "<RolloutItem>", "payload": { ... } }
  ```
  主要 `type`：
  | type | 关键 payload 字段 | 用途 |
  |---|---|---|
  | `session_meta`（首行） | `id`（thread UUID）、`cwd`、`originator`、`source`（`cli`/`exec`/`vscode`/`mcp` 或 `{subagent:...}`）、`cli_version`、`model_provider`、`git.branch`、`parent_thread_id`/`forked_from_id` | 绑定 thread ID、cwd、主/子线程识别、版本探测 |
  | `turn_context` | `turn_id`、`cwd`、`model`、`approval_policy`、`sandbox_policy` | 模型/沙箱/审批策略、turn 边界 |
  | `response_item` | `message`（`role` + `content[]`: `input_text`/`output_text`/`input_image`）；`reasoning`（仅 `encrypted_content`）；`function_call`（`name`、`arguments` JSON 字符串、`call_id`，如 `exec_command`/`shell`/`apply_patch`/MCP 工具）；`local_shell_call`（`action.command`）；`custom_tool_call`（`apply_patch`）；`function_call_output`/`custom_tool_call_output`（`call_id` + `output`，可为纯文本或 JSON 字符串 `{output, metadata:{exit_code}}`） | **Chat 时间线主数据源**（Responses API 协议日志） |
  | `event_msg` | `task_started`、`task_complete`、`turn_aborted`、`user_message`、`agent_message`（带 `phase`: `commentary`/`final_answer`）、`token_count`（`info.last_token_usage`: `input_tokens`/`cached_input_tokens`/`output_tokens`/`reasoning_output_tokens`）、`exec_command_end`、`mcp_tool_call_begin`/`end`、`agent_reasoning` | 生命周期 / Token 用量 / 去重辅助 |
  | 其他 | `compacted`、`session_state`、`token_usage_record`、`retained_context`、`realtime_item` 等（随版本增加） | 未知类型必须宽容忽略 |

- **关键注意点**：
  1. `response_item.message` 与 `event_msg.user_message` / `agent_message` **内容重复**：需只选一条主数据源（本设计以 `response_item` 为时间线主数据源，`event_msg` 只取 `task_*` 生命周期、`turn_aborted`、`token_count` 等独有信息），避免双份消息；
  2. `reasoning` 只有 `encrypted_content`，**没有明文思考内容**，不能伪造 thinking；仅在 `event_msg.agent_reasoning` 存在明文摘要时展示；
  3. 文件为追加写，末尾可能处于**半行/撕裂行**状态，必须容忍解析失败并等待下次轮询；
  4. 旧版（约 2025-08 及更早）可能是首行裸 meta + 无 timestamp 行，需要兼容或优雅降级；
  5. `turn_context.cwd` 可能在中途变化，项目归属应优先取 `session_meta.cwd`；
  6. rollout 中**不保存标题**，标题需从首条用户消息截断派生（或后续通过 app-server `thread/name` 事件获取）。

### 1.2 交互式 Hooks / Notify（可选增强，用于亚秒级状态与审批提醒）

- **`~/.codex/config.toml` 的 `notify`**：执行一个 argv 数组，传入单个 JSON 事件参数；但官方仅稳定触发 `agent-turn-complete`，且项目级 `.codex/config.toml` **不允许**设置 `notify`（只能全局配置）。
- **生命周期 Hooks**（`[features] hooks = true`，新版本已默认开启；定义在 `hooks.json` 或 `config.toml` 的 `[[hooks.<Event>]]`）：
  - 事件：`SessionStart`、`UserPromptSubmit`、`PreToolUse`、`PermissionRequest`、`PostToolUse`、`PreCompact`、`PostCompact`、`SubagentStart`、`SubagentStop`、`Stop`、`SessionEnd`；
  - 处理器类型：`command`（**stdin 接收 JSON**）或 `mcp_tool`；
  - 信任模型：项目级 hooks 仅在受信目录生效，全局 command hooks 需要用户在 `/hooks` 中审批信任；
  - **限制**：`PermissionRequest` 等 hook 只能**通知**即将审批，不能在外部替用户完成审批（社区 tracking issue #11808）；外部审批需要终端按键或 app-server 协议。

### 1.3 `codex app-server`（JSON-RPC lite over JSONL，Phase 3 托管模式）

- 启动：`codex app-server`（stdio JSONL 默认），也支持 `--listen unix://<path>` / WebSocket（实验性）。
- 协议：**JSON-RPC lite**（消息不带 `"jsonrpc":"2.0"`），newline-delimited JSON。
- 握手：`initialize { clientInfo: { name, title, version } }` → 收到 result → 发送 `initialized` 通知。
- 核心方法：
  - Thread：`thread/start`、`thread/resume`、`thread/fork`、`thread/list`、`thread/read`、`thread/archive`、`thread/rollback`；
  - Turn：`turn/start`、`turn/steer`、`turn/interrupt`；
  - 其他：`command/exec`、`review/start`、`skills/list`。
- 服务端通知：
  - `thread/started`、`thread/status/changed`（`status.type`: `idle` | `systemError`，`activeFlags`: `waitingOnApproval` / `waitingOnUserInput`）、`turn/started`、`item/started`、`item/agentMessage/delta`、`item/completed`、`turn/completed`（`turn.status`: completed/interrupted/failed，含 usage）、`turn/diff/updated`、`turn/plan/updated`、`error`、`serverRequest/resolved`；
  - Item 类型：`userMessage`、`agentMessage`、`commandExecution`、`fileChange`、`mcpToolCall`、`webSearch`、`reasoning`、`plan` 等。
- 服务端反向请求（审批 / 追问）：
  - `item/commandExecution/requestApproval`、`item/fileChange/requestApproval`（返回 `{"decision":"accept"|"acceptForSession"|"decline"|"cancel"}`）；
  - `item/tool/requestUserInput`（返回 `{"answers": {"<questionId>": {"answers": ["..."]}}}`）；
  - 请求携带 `threadId` / `turnId` / `itemId`，请求 ID 按连接独立。
- 版本参考：app-server 常规下限约 `0.144.0`，`codex resume --remote` 原生 TUI attach 约需 `0.153.4+`。
- **已知坑**：`thread/start` 会先返回 planned rollout 路径，但首个 `turn/start` 完成前 rollout 文件并不存在，此时 `thread/resume` 会报 `no rollout found for thread id ...`。

---

## 2. Matrix 现有适配器架构回顾

Matrix 的 Agent 适配器位于 `packages/node/src/adapters/`，`NodeRuntime` 每 2 秒轮询一次：

1. 通过 `proc-tree.ts` 拿到 pane 进程树 `descendants`；
2. 依次调用 `ClaudeAdapter`、`DshAdapter`、`GenericAdapter` 的 `poll(sessionId, pane, descendants)`，返回 `AdapterPollResult`：
   - `{ matched, agentKind, externalSessionId, title, permissionMode, agentProfile, agentArgs, usage, newItems, statusSignals, lastSnippet }`；
3. `statusSignals` 喂给 `applyStatusSignal` 状态机（`work_started` / `work_finished` / `approval_requested` / `approval_resolved` / `error_occurred` …）；
4. `newItems` 合并进 `TimelineItem`（`user_message` / `assistant_text` / `thinking` / `tool_call` / `approval_request` / `system_notice` / `usage_summary`）；
5. `TerminalLedgerService` 与 `buildAgentResumeCommand()`（`packages/shared/src/domain/record.ts`）负责灾后持久化与恢复命令生成；
6. 目前 `AgentKind` 仅 `claude | dsh | generic | daemon`（`packages/shared/src/domain/session.ts`），并在 `runtime.ts` 有多处内联 `z.enum(...)`。

Codex 的主干适配路径与 Claude / dsh 高度一致：**进程树识别 → 定位 rollout 文件 → 增量 tail JSONL → 映射 TimelineItem / StatusSignal / TokenUsage → 恢复命令 `codex resume <threadId>`**。

---

## 3. 总体方案：双模式、分阶段

| 模式 | 机制 | 优点 | 局限 | 对应阶段 |
|---|---|---|---|---|
| **A. Attach / Observe（默认，零配置）** | 用户在 `tmux` 中正常运行普通 `codex` TUI；Matrix 通过进程树 + 增量 tail `~/.codex/sessions/**.jsonl` + 可选 hooks 观测 | 与本地终端/Web Terminal 完全共存；不改变用户使用习惯；复用现有 PTY/发送输入/中断能力 | `reasoning` 加密不可见；审批只能通过终端按键；流式文本按 item 完成后出现 | **Phase 1（核心）** + Phase 2（hooks） |
| **B. Managed App-Server（托管增强）** | Matrix 通过 `codex app-server`（stdio JSONL）创建/恢复 thread 并驱动 `turn/start`，直接接收 item 流与审批反向请求 | 实时 token 流、确定性审批（`acceptForSession` 等）、plan/diff 事件、可靠中断 | 与普通 TUI 并存需额外处理；协议版本快速演进；无法直接看到原生 TUI 画面 | **Phase 3（可选增强）** |

推荐先把 **Mode A（Phase 0 + 1 + 2）** 做到与 Claude / dsh 同等体验（推荐 80% 使用场景已覆盖），再评估 Mode B。

---

## 4. 详细设计（Phase 1：Codex Adapter 核心）

### 4.1 领域模型与 UI 扩展（`packages/shared` + `packages/web`）

- `AgentKindSchema` 增加 `'codex'`：`z.enum(['claude', 'dsh', 'codex', 'generic', 'daemon'])`；
- 新增/扩展元信息（增量、全可选，向后兼容）：
  - `SessionMeta` 增加 `approvalPolicy?: string`、`sandboxPolicy?: string`、`codexModel?: string`（或由现有 `usage.model` / `agentArgs` 覆盖，优先保持 schema 最小）；
- `buildAgentResumeCommand()`（`packages/shared/src/domain/record.ts`）新增分支：
  ```ts
  if (agentKind === 'codex') {
    return ['codex', 'resume', quoteShellArg(trimmedId), ...formattedArgs].join(' ');
  }
  ```
  - 仅保留白名单安全参数（`--model` / `-m`、`--sandbox` / `-s`、`--ask-for-approval` / `-a`、`--profile` / `-p`、`--cd` / `-C`、`--search`、`--full-auto` 等）；参数实际位置需按目标 `codex resume --help` 验证，必要时提供按版本处理；
- `resolvePresetCommand()`（`packages/node/src/tmux/driver.ts`）：新增 `case 'codex'` 默认命令 `'codex'`；
- 清理 `runtime.ts` 中两处内联 `z.enum(['claude','dsh','generic','daemon'])`，统一使用 `AgentKindSchema`；
- 前端：
  - `StatusPill.tsx` 的 `AGENT_LABELS` 增加 `codex: { label: 'Codex', cls: 'bg-emerald-500/15 text-emerald-300 border-emerald-500/30' }`（与 Claude 橙、DSH 紫区分）；
  - `CreateSessionModal.tsx` 预设新增 `{ kind: 'codex', label: 'OpenAI Codex CLI', defaultCmd: 'codex' }`；
  - `format.ts` 的 Agents 分组过滤包含 `codex`；`translations.ts` 中 `recovery.filterAgents` 文案更新为 `Agents (Claude/dsh/Codex)` / 中文同步；
  - Recovery 卡片：`resumeCommand` 自动展示 `codex resume '<thread-id>'`，支持「恢复 Agent 对话」；
  - 文档 `README*.md`、`docs/USAGE*.md` 增加 Codex 支持说明与 hooks 可选配置。

### 4.2 `CodexAdapter`（新建 `packages/node/src/adapters/codex-adapter.ts`）

#### 进程识别
- `pane.agentKindHint === 'codex'`，或 `descendants` 中存在进程满足：
  - `comm` 或可执行文件名为 `codex`（含 `@openai/codex` node 启动器）；
  - 避免误匹配：排除路径/参数中仅包含仓库名 `codex` 的情况（匹配 `\bcodex\b` 的同时优先 basename 判定）；
  - 可进一步用 `codex --version` 探测版本（缓存结果，容忍失败）。

#### Rollout 定位（`locateLatestCodexRollout(codexHome, cwd, options)`）
- 递归扫描 `${CODEX_HOME}/sessions/YYYY/MM/DD/rollout-*.jsonl`（以及必要时的 `archived_sessions/` 与 `.jsonl.zst`）；
- 读取候选文件首行 `session_meta`（只读首行，避免全量读大文件）：
  - 过滤 `session_meta.cwd` 与 `pane.cwd` 匹配（`realpath` 归一化）；
  - 过滤 subagent / fork：`parent_thread_id` 非空或 `source` 为对象（`{subagent: ...}`）时跳过（主线程优先；后续可做子代理树）；
  - 结合 `mtimeMs` 与进程启动时间窗口（`pane.pid` 启动时间可从进程树/`ps lstart` 获取，或记录首次发现时间）优先选择归属当前 pane 的最新文件；
  - 若首行尚未写完或文件未生成（Codex 在首个 turn 前不写 rollout），本轮返回未匹配，后续轮询重试；
- 提供显式目录/文件注入选项，便于测试和 `CODEX_HOME` 自定义；
- 扩展名 `.jsonl.zst` 时复用 dsh 适配器的 zstd 兼容模式：优先 `node:zlib.zstdDecompressSync` 全量/增量解压；检测撕裂帧回退重试；若线上文件从 `.jsonl` 被压缩替换为 `.zst`，重置读取状态并重读。

#### 增量读取状态（`CodexTailState`）
```ts
interface CodexTailState {
  externalSessionId: string | null;   // session_meta.id (thread UUID)
  rolloutPath: string | null;
  inode: number;
  byteOffset: number;
  partialLine: string;
  cliVersion: string | null;
  model: string | null;
  approvalPolicy: string | null;
  sandboxPolicy: string | null;
  title: string | null;               // 首条用户消息派生
  usage: TokenUsage | null;
  items: TimelineItem[];
  toolCallByCallId: Map<string, Extract<TimelineItem, { kind: 'tool_call' }>>;
  approvalByRequestId: Map<string, Extract<TimelineItem, { kind: 'approval_request' }>>;
  seenUserHashes: Set<string>;        // 去重
  lastEventType?: string;
}
```
- 与 `ClaudeAdapter` / `DshAdapter` 相同的 inode 变化检测、半行缓存、逐行解析、unknown 忽略策略；
- 重置条件：rolloutPath 变化 / inode 变化 / 文件被截断。

#### 行解析与 Timeline 映射（`parseCodexRolloutLine`）

采用宽松解析：先 `JSON.parse`，按外层 `type` 分派，字段缺失或未知类型直接跳过，不抛错。

| Codex 事件 | Matrix `TimelineItem` / `StatusSignal` / 状态 | 说明 |
|---|---|---|
| `session_meta` | 设置 `externalSessionId = payload.id`、`cwd`、`cliVersion`、`git.branch` | 首行，不产生 timeline item |
| `turn_context` | 更新 `model`、`approvalPolicy`、`sandboxPolicy` | 映射到 `SessionMeta` 可选字段 |
| `response_item` 中 `message` (`role=user`) | `user_message` | 过滤 harness 注入：文本以 `<user_instructions>`、`<environment_context>`、`<system-reminder>` 开头或为纯环境信息；按内容+时间 hash 去重 |
| `response_item` 中 `message` (`role=assistant`) | `assistant_text` | 拼接 `content[]` 的 `output_text`；与 `event_msg.agent_message` 去重（以 `response_item` 为准） |
| `response_item` 中 `reasoning` | 默认忽略；若 `event_msg.agent_reasoning` 有明文才生成 `thinking` | **不伪造**加密 reasoning；UI 可显示折叠占位（可选） |
| `response_item` 中 `function_call`（`exec_command`/`shell`/`apply_patch`/MCP 工具等） | `tool_call`（`id = "codex-tool-" + call_id`，`name` 保留原名，`input` 解析 JSON 字符串并脱敏，`status: 'running'`） | `arguments` 是 JSON 字符串需二次 parse；失败时以 raw 字符串展示；`apply_patch` 输入展示 diff |
| `response_item` 中 `local_shell_call` / `custom_tool_call` | `tool_call`（`local_shell` / `apply_patch`） | 从 `action.command` / patch 文本提取 |
| `response_item` 中 `function_call_output` / `custom_tool_call_output` | 更新对应 `tool_call`：`status: 'done' \| 'error'`、`output` | 解析 JSON 形式 `{output, metadata:{exit_code}}`，`exit_code !== 0` 标 `error`；去掉 `Chunk ID:` / `Wall time:` 头；截断至合理长度（如 32 KiB）并脱敏 |
| `event_msg.exec_command_end` | 兜底补齐对应 tool_call 输出/退出码 | 当 response_item output 缺失时使用 |
| `event_msg.mcp_tool_call_begin` / `end` | 兜底 `tool_call` 配对 | MCP 调用展示 |
| `event_msg.task_started` | `work_started` | 进入 running |
| `event_msg.task_complete` / `turn_aborted` | `work_finished`（`turn_aborted` 可附加 notice/error 视情况） | 结束 running |
| `event_msg.token_count` | 更新 `state.usage`；变化时追加 `usage_summary` | 从 `info.last_token_usage` 映射：`inputTokens`、`outputTokens`、`cacheReadTokens = cached_input_tokens`、`model` 取 `turn_context.model` |
| `event_msg.agent_reasoning` | `thinking`（若有明文） | 折叠默认 |
| `error` / `turn` 失败（若写入 rollout） | `system_notice(error)` + `error_occurred` | 仅系统/回合级错误，不把普通命令非零退出当致命错误 |

- **Approval 来源**：
  - Rollout 本身通常不完整持久化“等待审批”中间态（审批在 TUI 中交互）；因此 **Phase 1 审批主要依赖 Phase 2 的可选 hooks**；
  - 未启用 hooks 时，Matrix 仍可通过 Web Terminal / Chat 控制台发送 `sendInput` / `sendKey`（`y`/`n`/方向键/Enter）完成审批；Chat 中可出现基于 hook 的 `approval_request` 卡片并支持批准/拒绝（见 Phase 2）。

#### 进程参数提取（`extractAgentCliOptions`）

扩展 `packages/node/src/history/command-tracker.ts` 的 `extractAgentCliOptions` 支持 `'codex'`：
- 识别 `codex` 进程并提取白名单安全参数：`--model/-m`、`--sandbox/-s`、`--ask-for-approval/-a`、`--profile/-p`、`--cd/-C`、`--search`、`--full-auto`、`--color`、`--no-alt-screen` 等；
- 禁止保留 `--api-key`、`OPENAI_API_KEY=...` 等敏感参数（统一经 `redactSensitiveText`）；
- `agentProfile` 可取 profile 名；`agentArgs` 供恢复命令复用。

#### 输出字段

```ts
return {
  matched: true,
  agentKind: 'codex',
  externalSessionId: state.externalSessionId,
  title: state.title,
  permissionMode: formatApprovalAndSandbox(state.approvalPolicy, state.sandboxPolicy),
  agentProfile: cliOpts.agentProfile,
  agentArgs: cliOpts.agentArgs,
  usage: state.usage,
  newItems,
  statusSignals: signals,
  lastSnippet: extractLastSnippet(state.items),
};
```

### 4.3 `NodeRuntime` 接入（`packages/node/src/runtime.ts`）

- 构造 `CodexAdapter({ codexHome: options.codexHome })`；
- `NodeRuntimeOptions` 新增 `codexHome?: string`（CLI `node start --codex-home` / 环境变量 `CODEX_HOME` 亦可）；
- `pollPaneAdapters`：依次追加 `codexAdapter.poll(...)`（或按 hint 优先匹配，减少无效文件扫描）；
- 会话清理时调用 `codexAdapter.forget(existingId)`；
- `getMergedTimeline` 增加 `agentKind === 'codex'` 分支；
- 状态/摘要持久化自动沿用现有逻辑（`externalSessionId` → `resumeCommand`，`lastRunningCommand`，`lastSnippet`，`usage` 等）；
- `resolvePresetCommand` 与 `restore` 流程自动支持 `codex resume`。

### 4.4 Hooks 桥接（Phase 2）

目标：在不改动用户全局 `~/.codex/config.toml` 的前提下，提供**可选的一次性配置片段**，让 Codex 的 `PermissionRequest`、`UserPromptSubmit`、`Stop`、`SessionStart` 等事件能实时进入 Matrix 状态机与审批卡片。

- `LocalHookServer`（`packages/node/src/hooks/hook-server.ts`）新增：
  - `POST /hooks/codex`：复用 `X-Agent-Hook-Secret` 鉴权；宽松 Zod schema 接收 Codex hook stdin JSON（`hook_event_name` / `session_id` / `cwd` / `tool_name` / `tool_input` / `reason` 等，兼容不同版本字段）；
  - 新增回调 `onCodexHook(event)` 到 `NodeRuntime`；
- 新增 CLI 转发子命令：`agent-hub hook codex`（读取 stdin JSON，POST 到 `$AGENT_HUB_CODEX_HOOK_URL`，带 `X-Agent-Hook-Secret: $AGENT_HUB_HOOK_SECRET`，失败静默退出 0 不阻塞 Codex）；
- `createManagedWindow` 环境变量新增 `AGENT_HUB_CODEX_HOOK_URL`；
- 用户可选在 `~/.codex/config.toml` 添加（文档提供模板）：
  ```toml
  [features]
  hooks = true

  [[hooks.PermissionRequest]]
  [[hooks.PermissionRequest.hooks]]
  type = "command"
  command = ["node", "/abs/path/matrix/packages/cli/dist/index.js", "hook", "codex"]
  # 需要在 Codex /hooks 中信任一次
  ```
  - 事件映射：
    - `SessionStart` / `UserPromptSubmit` → 设置 `externalSessionId`（如 `session_id` 存在）、`work_started`；
    - `PermissionRequest` → `approval_request` timeline（source: `'hook'`）+ `approval_requested` 信号（进入 `waiting_approval`）；
    - `PostToolUse` / `Stop` → `approval_resolved` / `work_finished`；
    - `SessionEnd` → `work_finished` + 清理；
  - 审批响应仍通过终端按键（`approve` → 发送 `y`/Enter，`deny` → `n`/Esc）或后续 app-server 模式实现确定性决策；
  - 在文档明确 `PermissionRequest` hook 无法直接替用户完成审批（Codex 限制），并提示需 `/hooks` 信任命令。
- **不建议**：自动修改用户全局 `~/.codex/config.toml` 或依赖项目级 `.codex/config.toml` 的 `notify`（后者会被 Codex 忽略）。

### 4.5 恢复链路（Terminal Ledger）

- `buildAgentResumeCommand` 生成 `codex resume '<threadId>'`（+ 白名单 `agentArgs`）；
- 恢复中心卡片展示 Codex 徽标、最近命令与末尾输出、**恢复 Agent 对话** 主按钮；
- 重启后按原 `cwd` 新建 window 并执行 `codex resume '<threadId>'`，Codex 自动从 `~/.codex/sessions`（或 `archived_sessions`）加载历史上下文；
- 若目标 thread 从未产生 rollout（首个 turn 未开始/完成），恢复命令会失败，UI 给出“仅开目录终端”回退选项。

---

## 5. Phase 3：Managed `codex app-server` 模式设计（可选增强）

在保留 Mode A 的同时，新增可选的 **Managed Codex** 会话类型（例如 `agentKind: 'codex'` + `backend: 'app-server'` 或预设 `Codex (Managed)`）：

- **传输**：Node 侧 `child_process.spawn('codex', ['app-server'])`，按行 JSONL 收发 JSON-RPC lite（`initialize` → `initialized` 握手；维护单调递增 `id`）；
- **生命周期**：
  - 创建：`thread/start { cwd, model?, sandbox?, approvalPolicy? }` → 保存 `threadId`；
  - 恢复：`thread/resume { threadId }`（注意首 turn 前无 rollout 的限制）；
  - 提示词：`turn/start { threadId, input: [{ type: 'text', text }] }`；
  - 中断：`turn/interrupt { threadId, turnId }`；
- **实时投影**：
  - `item/agentMessage/delta` → 更新 streaming `assistant_text`（复用现有 `streaming` 字段与 `mergeTimelineItems` 同 ID 覆盖机制）；
  - `item/started` / `item/completed` → `tool_call` / `fileChange` / `plan`；
  - `turn/plan/updated` / `turn/diff/updated` → `system_notice` / `tool_call` 或专用展示；
  - `turn/completed` → 更新 `usage`、`work_finished`；`error` → `error_occurred`；
  - `thread/status/changed`（`activeFlags: waitingOnApproval`）→ `waiting_approval`；
- **确定性审批**：
  - 监听服务端反向请求 `item/commandExecution/requestApproval` / `item/fileChange/requestApproval` / `item/tool/requestUserInput`；
  - 生成 `approval_request`（`requestId` 为服务端 id），Matrix 审批按钮点击后回写：
    - `{"id": <reqId>, "result": {"decision": "accept" | "acceptForSession" | "decline" | "cancel"}}`；
    - 用户输入追问回写 `{"answers": {...}}`；
  - 服务端随后广播 `serverRequest/resolved`，更新本地状态；
- **终端共存**：如 CLI 版本支持 `codex resume --remote <endpoint> <threadId>`（约 ≥0.153.4），可将外部 TUI attach 到同一 thread；否则默认以 Matrix Chat 为主界面 + 可选 Web Terminal 快照/日志观察；
- **进程托管**：按会话启动独立 `codex app-server`（退出清理、崩溃重启策略、stderr 日志采集），或后续共享进程；支持 `--listen unix://` 作为备选传输（WebSocket 需关闭 `permessage-deflate`）；
- **兼容性**：启动前 `codex --version` 检查最低版本（≥ 0.144.0），协议字段解析全量容错，`error` 码 `-32001` 过载时指数退避重试。

---

## 6. 需改动的文件清单

| 包 | 文件 | 改动 |
|---|---|---|
| `packages/shared` | `src/domain/session.ts` | `AgentKindSchema` 增加 `'codex'`；可选新增 meta 字段 |
| | `src/domain/record.ts` | `buildAgentResumeCommand` 增加 `codex resume` 分支 + 单测 |
| | `src/domain/record.test.ts` | 恢复命令测试 |
| `packages/node` | `src/adapters/codex-adapter.ts`（新建） | 进程识别、rollout 定位/压缩兼容、增量 tail、事件映射、usage、标题 |
| | `src/adapters/adapters.test.ts` | Codex rollout fixtures 与测试（现代/旧版/zstd/撕裂行/去重/子代理过滤） |
| | `src/adapters/types.ts` | 若需扩展 `AdapterPollResult` 可选字段 |
| | `src/history/command-tracker.ts` | `extractAgentCliOptions` 支持 `'codex'` 白名单参数 + 测试 |
| | `src/hooks/hook-server.ts`（Phase 2） | 新增 `/hooks/codex` 与回调 |
| | `src/runtime.ts` | 实例化/轮询/forget/timeline 分支；`AgentKindSchema` 替换内联 enum；`codexHome` 选项；hooks 环境变量注入 |
| | `src/tmux/driver.ts` | `resolvePresetCommand` 增加 `codex` → `codex` |
| `packages/cli` | `src/index.ts`（Phase 2） | 新增 `hook codex` 转发子命令；`node start --codex-home`（可选） |
| `packages/web` | `components/common/StatusPill.tsx` | Codex 徽标 |
| | `components/roster/CreateSessionModal.tsx` | Codex 预设 |
| | `utils/format.ts` | Agents 过滤包含 codex |
| | `preferences/translations.ts` | 文案（Agent 过滤、预设等） |
| 文档 | `README.md` / `README.zh-CN.md` / `docs/USAGE*.md` | Codex 使用与 hooks 配置说明 |

---

## 7. 分阶段实施路线

| 阶段 | 内容 | 验收标准 |
|---|---|---|
| **Phase 0** | `AgentKind = 'codex'`、UI 预设/徽标/过滤、`resolvePresetCommand`、`buildAgentResumeCommand` | 可在 UI 创建 Codex 会话并正确持久化；`codex resume` 恢复命令单测通过；现有测试全绿 |
| **Phase 1** | `CodexAdapter` rollout 增量解析 + usage + 进程识别 + `Runtime` 接入 | 在 tmux 中运行真实 `codex` 后，Matrix Chat 展示用户/助手消息、工具调用输入输出与 Token 用量；状态 `running/idle` 正确；重启后「恢复中心」可 `codex resume` 续聊；fixtures 单测覆盖 ≥80% |
| **Phase 2** | `/hooks/codex` + `agent-hub hook codex` + 可选 `config.toml` 配置片段 | 启用 hooks 后 `PermissionRequest` 实时进入 `waiting_approval` 与审批卡片；`Stop`/`UserPromptSubmit` 亚秒级状态切换；未配置 hooks 时功能不退化 |
| **Phase 3** | Managed `codex app-server` 模式：流式增量、确定性审批（accept/acceptForSession/decline）、plan/diff、可靠中断 | 通过 mock app-server fixture 测试全流程；真实 Codex 版本下可从 Matrix 发起任务、审批、打断并恢复 thread |
| **Phase 4（可选）** | `codex exec --json` 批处理预设；子代理 thread 树展示；`codex resume --remote` TUI 共存 | 按社区需求优先级排期 |

---

## 8. 风险与应对

| 风险 | 影响 | 应对 |
|---|---|---|
| Codex CLI 版本快速迭代（每周发布，字段/事件变化） | 解析失效或 UI 缺字段 | 解析严格容错（未知类型忽略）；读取 `session_meta.cli_version`；fixtures 锁定多个版本；启动时 `codex --version` 能力探测；文档标注已验证版本范围 |
| 多会话同 cwd 启动时 rollout 归属歧义 | 时间线串台 | 首行 `session_meta.cwd` + mtime + 进程启动时间窗口筛选；优先匹配 `pane.cwd`；冲突时等待稳定；支持 `CODEX_HOME` 隔离；Phase 2 可用 hook `session_id` 精确绑定 |
| 7 天后 zstd 压缩 / 文件替换与撕裂帧 | 回滚/读取失败 | 复用 dsh 的 zstd 增量与撕裂帧回退策略；inode/后缀变化时重置 tail 状态 |
| 重复消息（`response_item` vs `event_msg`） | Chat 内容双份 | 明确主数据源为 `response_item`；`event_msg` 仅取生命周期/token/兜底；按内容 hash 去重 |
| `reasoning` 加密不可读 | 无法展示思考过程 | 不伪造 thinking；仅在存在明文 `agent_reasoning` 时显示；UI 文档说明 |
| `PermissionRequest` hook 无法外部完成审批 | 审批仍需按键 | Phase 1/2 通过 `sendKey`/`sendInput` 发送终端按键；Phase 3 app-server 提供确定性审批协议 |
| hooks 信任与配置侵入 | 用户全局配置被修改风险 | **不自动改 `~/.codex/config.toml`**；文档提供可选片段与 `/hooks` 信任指引；默认零配置即可用 |
| 敏感信息泄露（API Key / auth） | 凭据进入时间线/SQLite | 复用 `redactSensitiveText`（覆盖 `OPENAI_API_KEY`、`Bearer`、`--api-key` 等）；不读取 `~/.codex/auth.json`；工具输出截断入库 |
| 与旧版 Node / Hub 混跑 | 旧节点不认识 `codex` | `AgentKind` 扩展向后兼容历史会话；创建 codex 会话前检查节点版本/能力；文档标注需同步升级 |

---

## 9. 参考资料

- [Unlocking the Codex harness: how we built the App Server — OpenAI](https://openai.com/zh-Hans-CN/index/unlocking-the-codex-harness/)
- [Codex App Server Technical Reference (`majiayu000/harness`)](https://github.com/majiayu000/harness/blob/main/docs/codex-app-server-reference.md)
- [Codex App Server Protocol (`eltmon/overdeck`, verified against 0.144.1 / 0.153.4 / 0.159.2)](https://github.com/eltmon/overdeck/blob/ffe27e2d969e1d48d668652c9620a4d780a1a303/docs/CODEX-APP-SERVER-PROTOCOL.md)
- [Codex rollout format reference (`clickhouse/nerve`)](https://github.com/clickhouse/nerve/blob/c1852089f0eafa62ee81ee34c78cf3460caaeb9c/docs/codex-sync-format.md)
- [Codex CLI session format (`vshulcz/deja-vu`)](https://github.com/vshulcz/deja-vu/blob/585deef823b6214dd03c6bf45d8878f61b914a6e/docs/registry/codex.md)
- [Codex CLI rollout schema notes (`repowise-dev/skiplevel`)](https://raw.githubusercontent.com/repowise-dev/skiplevel/refs/heads/main/docs/schema-notes-codex.md)
- [Configuration Reference — Codex | OpenAI Developers](https://developers.openai.com/codex/config-reference)
- [Advanced Configuration — Codex | OpenAI Developers](https://developers.openai.com/codex/config-advanced)
- [Codex Hooks reference (CodeAlive-AI)](https://github.com/CodeAlive-AI/ai-driven-development/blob/main/skills/hooks-management/references/codex-hooks.md)
- [OpenAI Codex CLI: Exhaustive Reference (Dippy)](https://github.com/orgoj/Dippy/blob/orgoj/docs/hook-systems/codex-cli.md)
- [InfoQ — OpenAI Publishes Codex App Server Architecture](https://www.infoq.com/news/2026/02/opanai-codex-app-server/)
