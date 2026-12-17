# 技术设计：Matrix 移动端 App（扫码连接 / QR Pairing Mobile App）

> **状态**：Phase 1 已实现（iOS / Android Capacitor 壳 + 扫码配对 + Tailscale 支持）  
> **目标版本**：`v0.2+`  
> **目标**：为 Matrix (Agent Hub) 提供 iOS / Android 移动端 App，解决移动端网页在**扫码连接、全屏体验、原生交互与多网络切换**上的不便；核心入口为「扫描电脑端二维码即可连接」。

---

## 1. 背景与痛点（基于现有移动端网页实现）

当前 Matrix 已具备 PWA 形态的移动端 Web UI（`packages/web`）与扫码免密登录：

- 桌面端 `MobileQrModal` 生成 `http(s)://<hub>/#mobile_token=<token>&session=<id>` 二维码；
- 手机浏览器扫码后由 `App.tsx` 读取 URL Hash，调用 `POST /api/auth/mobile-login` 兑换 `HttpOnly; SameSite=Strict` 7 天会话 Cookie 并清除 Hash；
- 移动端 Web UI 已有 `md:` 断点适配、Roster ↔ Workspace 切换、底部 Tab、终端快捷按键条。

但实际作为日常移动端使用时仍有明显不便：

| 痛点 | 现状表现 | 根因 |
|---|---|---|
| **相机扫码跳出网页** | 用系统相机扫码会跳转到浏览器，被地址栏/标签页打断，无法“像 App 一样常驻” | 缺少原生 App 壳与 App 内相机扫码 |
| **扫码后无持久连接管理** | 每次换 Wi‑Fi / 切到 Tailscale 地址需重新扫码或手动输入地址；无“已连接机器”列表 | 浏览器按 Origin 隔离 Cookie，缺少本地 Hub 配对列表与一键重连 |
| **无原生系统能力** | 审批/出错无系统通知、无桌面角标、Android 返回键直接退出或行为不一致、状态栏与安全区不适配 | 纯网页无法访问原生通知/返回键/状态栏 |
| **移动端触控与键盘体验** | 刘海屏/底部 Home 指示条遮挡；浏览器 100vh 与软键盘高度跳动；终端快捷键和底部导航热区偏小 | 缺少 `dvh` / `env(safe-area-inset-*)` / 原生沉浸式配置 |
| **入口深、易被淹没** | 需要打开浏览器 → 找书签/标签页 → 可能重新登录 | 没有独立 App 图标与首启配对页 |
| **登录态生命周期短** | Cookie 7 天过期后需重新扫码或输密码 | 缺少长生命周期设备凭证（Phase 2） |

---

## 2. 产品定位与核心体验

### 2.1 一句话定位
> **一个安装在手机上的 Matrix 客户端：首次打开扫描电脑端二维码即完成配对并免密登录；之后点开 App 图标即可直达 Hub，并支持多台 Hub 快速切换、原生返回键、沉浸式全屏与安全区适配。**

### 2.2 核心用户流程

```text
首次使用（未配对）
  └─ 打开 App → 配对首页（扫码 / 手动输入 Hub 地址）
       └─ 点击「扫描电脑端二维码」→ 原生相机扫描
            └─ 解析二维码：Hub 地址 + 一次性登录码 + 可选目标会话
                 └─ 校验 /api/health 可达
                      └─ 保存 Hub 到「已保存的 Hub」→ WebView 跳转目标 URL
                           └─ 复用现有 mobile-login：免密登录 → 直接进入指定会话或看板

再次使用（已配对）
  └─ 打开 App → 已保存的 Hub 列表 → 点一下重连（健康检查 → 进入）
  └─ 已登录 Cookie 在 WebView 内持久化，无需重复扫码

会话中
  ├─ 登录页 / 看板顶栏出现「扫码切换 Hub」按钮（原生专属）
  ├─ Android 硬件返回键：关闭弹窗 → 退出会话工作区 → 回到看板 → 退出 App
  ├─ 支持 matrix://pair?... 深链接（系统相机扫码 / 通知 / 外部跳转唤起）
  └─ 状态栏样式随 Matrix 主题变化（深色/浅色主题自动适配）
```

### 2.3 与现有「手机扫码」流程完全兼容

- **不改变现有二维码格式**：桌面端 `MobileQrModal` 生成的 `http://100.x.y.z:7777/#mobile_token=...&session=...` 可直接被 App 内扫码器识别，无需用户升级桌面端或更换二维码；
- **同时支持深链接**：`matrix://pair?hub=<encoded-hub-url>&token=<token>&session=<id>`，便于未来通知、IM 桥接或系统相机直接唤起 App；
- **URL-only 模式兼容**：不含 `mobile_token` 的二维码/地址按普通 Hub 地址处理，进入登录页手动登录。

---

## 3. 技术选型

### 3.1 方案对比

| 方案 | 复用现有 Web UI | 原生扫码/返回键/状态栏 | 开发成本 | 长期维护 | 结论 |
|---|---|---|---|---|---|
| **Capacitor 9 混合 App（推荐）** | **100% 复用** `packages/web`（React 19 + Tailwind + xterm.js） | 通过官方插件完整支持 | 低：新增薄壳包 + 少量桥接代码 | 中：与 Web 同源演进 | **推荐 Phase 1** |
| React Native / Expo 重写 | 0%（需重写全部页面与 xterm/WS 逻辑） | 完整 | 极高 | 双端逻辑分叉风险 | 不推荐 |
| Flutter / Swift / Kotlin 原生 | 0% | 完整 | 极高 | 三端分叉 | 不推荐 |
| 仅继续优化 PWA（Web） | 100% | 无法解决 App 内相机扫码、系统返回键、独立图标默认全屏 | 低 | 低 | 作为 Web 端顺带优化保留，但不解决核心痛点 |

### 3.2 为什么是 Capacitor

1. **Web UI 已高度移动化**：现有 React 应用包含 Roster 移动端单栏切换、Chat 审批、xterm 终端快捷键条、Review 面板，Capacitor 可直接承载，功能零重写。
2. **官方插件齐全**：
   - `@capacitor/barcode-scanner`（QR 相机扫描，Android ZXing/MLKit，iOS AVFoundation，Web 自动动态加载 html5-qrcode 便于浏览器预览）
   - `@capacitor/app`（Android 返回键、`appUrlOpen` 深链接、`getLaunchUrl`）
   - `@capacitor/status-bar`（状态栏样式/颜色同步主题）
   - `@capacitor/preferences`（保存已配对 Hub 列表）
   - `@capacitor/splash-screen`（启动画面）
   - （Phase 2）`@capacitor/push-notifications`、`@capacitor/local-notifications`
3. **原生工程零额外依赖**：Capacitor 9 的 iOS 模板使用 **Swift Package Manager（SPM）**，不依赖 CocoaPods；Android 使用 Gradle。已本地做过技术预研：`cap add ios / android`、5 个插件接入、Xcode 27.2 iOS Simulator 编译均通过。

---

## 4. 总体架构

### 4.1 双阶段 WebView 模型（关键设计）

为避免跨域 Cookie / CORS / `SameSite=Strict` 破坏现有登录体系，移动端采用 **「本地配对壳 + Hub 同源远程页面」** 两段式：

```text
┌──────────────────────────────────────────────────────────────────────┐
│                    Matrix Mobile App (Capacitor 9)                   │
│                                                                      │
│  ┌─────────────────────────────┐                                     │
│  │ A. 本地配对壳（bundled Vite）│   未配对 / 首次启动默认加载          │
│  │  packages/mobile (www/dist) │                                     │
│  │  • 扫码配对 / 手动地址 /     │                                     │
│  │    已保存 Hub 列表 / 健康检查 │                                     │
│  │  • @capacitor/preferences    │                                     │
│  │  • @capacitor/barcode-scanner│                                     │
│  └──────────────┬──────────────┘                                     │
│                 │ 校验 /api/health 后                               │
│                 │ window.location.assign(targetUrl)                  │
│                 ▼                                                    │
│  ┌───────────────────────────────────────────────────────────────┐  │
│  │ B. Hub 远程页面（同源加载 http(s)://<hub>:7777/）              │  │
│  │  packages/web (现有 React UI，加入 Capacitor 原生桥接)         │  │
│  │  ├─ 原有 Cookie 登录/移动端免密登录（同源，无需改鉴权模型）     │  │
│  │  ├─ 检测 isNativeMobileApp() 时启用原生增强：                  │  │
│  │  │   · 登录页 / 看板顶栏「扫码切换 Hub」                      │  │
│  │  │   · Android 返回键接管（关弹窗→退工作区→退 App）          │  │
│  │  │   · 状态栏样式随主题同步                                  │  │
│  │  │   · matrix://pair 深链接处理                              │  │
│  │  └─ Capacitor native bridge 自动注入远程页面                   │  │
│  └───────────────────────────────────────────────────────────────┘  │
└──────────────────────────────────────────────────────────────────────┘
```

**为什么采用远程 URL 而不是把 Web 打包进 App 中直接跨域调 API？**
- 打包进 App 后 Origin 为 `capacitor://localhost`，所有 `/api` 与 WS 请求都跨域：
  - 现有 Cookie 为 `SameSite=Strict`，HTTP 局域网场景无法加 `Secure`，无法使用 `SameSite=None`；WebSocket `/ws/terminal` 也有 Cookie/CSRF/Ticket 绑定；
  - 布局与资源（`/preview/:nodeId/:port/`、`/api/sessions/:id/files/raw/*`）大量依赖同源相对路径；
- 远程同源加载则 **完全复用现有 Cookie 会话、CSRF、WS Ticket、文件预览代理**，改动面最小且安全模型不变。

### 4.2 Capacitor 远程页面插件桥接机制

- `capacitor.config.ts`：
  - `webDir: 'dist'`（本地配对壳）；
  - `server.allowNavigation: ['*']`（允许跳转到任意 LAN / Tailscale / HTTPS Hub 地址）；
  - `server.cleartext: true` + `android.allowMixedContent: true`（支持 `http://192.168.x.x` / `http://100.x.y.z` 局域网明文 Hub）；
  - `ios.limitsNavigationsToAppBoundDomains: false`，`contentInset: 'never'`。
- 跳转到远程 Hub URL 后，Capacitor 原生桥会自动注入到 WebView 页面；`@agent-hub/web` 打包 `@capacitor/core` 与相关插件 JS，通过 `Capacitor.isNativePlatform()` 条件启用原生能力，普通桌面/手机浏览器自动 no-op。
- Web 侧统一封装 `packages/web/src/native/`，避免业务组件直接依赖 Capacitor：
  - `mobile-native.ts`：平台检测、扫码调用、配对解析跳转、返回键监听、深链接监听、状态栏同步；
  - `useNativeShell.ts`：在 `App.tsx` 挂载返回键与状态栏/深链接副作用。

### 4.3 配对协议与解析规则（`@agent-hub/shared`）

新增纯函数模块 `packages/shared/src/mobile/pairing.ts`（桌面端、App 壳、Web 端共用，可独立单测）：

```ts
interface MobilePairingTarget {
  hubBaseUrl: string;              // 规范化后的 Hub 基础地址（去尾部 /），如 http://100.88.12.34:7777
  hubLabel: string;                // 展示标签，如 100.88.12.34:7777
  targetUrl: string;               // WebView 最终跳转 URL（#mobile_token=...&session=...）
  mobileToken: string | null;      // 一次性免密登录码（16~256 位 base64url）
  sessionId: string | null;
  mode: 'quick' | 'url';
}

parseMobilePairingPayload(raw: string): { ok: true; target } | { ok: false; error }
normalizeHubBaseUrl(raw: string): string | null
buildMobilePairDeepLink({ hubBaseUrl, mobileToken?, sessionId? }): string | null
```

支持输入格式：
1. 现有桌面二维码 URL：`http(s)://<hub>/#mobile_token=<token>&session=<id>`（也可 query 传参兼容）
2. 深链接：`matrix://pair?hub=<url-encoded-hub-url>&token=<token>&session=<id>`
3. 手动输入：`100.x.y.z:7777`（自动补 `http://`）、`https://hub.example.com`

校验规则：
- 仅允许 `http:` / `https:`（`matrix:` 仅接受 `pair` 主机），拒绝 `javascript:` / `file:` / `ftp:`、带用户名密码的 URL、空白字符；
- `mobileToken` 仅允许 `[A-Za-z0-9_-]{16,256}`；`sessionId` 仅允许安全 ID 字符（`[A-Za-z0-9._:-]{1,160}`）；
- 解析失败返回明确错误码（`EMPTY_PAYLOAD` / `INVALID_URL` / `UNSUPPORTED_PROTOCOL` / `INVALID_MOBILE_TOKEN` / `INVALID_SESSION_ID` 等），由 UI 映射为双语提示。

---

## 5. 关键交互与原生能力设计

### 5.1 本地配对壳页面（`packages/mobile`）

- **视觉**：与 Matrix 深色主题一致（`#0b0e14` 背景 + 卡片 + 品牌蓝强调色），大按钮、16px 输入字号（避免 iOS 聚焦自动缩放）、安全区 padding。
- **模块结构**：

```text
packages/mobile (@agent-hub/mobile)
├── capacitor.config.ts
├── index.html / vite.config.ts
├── src/
│   ├── main.ts               # 壳 UI 渲染与事件编排
│   ├── dom.ts                # 无 innerHTML 的安全 DOM 构造器（防 XSS）
│   ├── hubs.ts               # 已保存 Hub 模型 + Preferences 存储抽象（可单测）
│   ├── pairing-flow.ts       # normalize / health check / target URL 构造（可单测）
│   ├── preferences-storage.ts# @capacitor/preferences KeyValueStorage 适配
│   ├── i18n.ts               # 中/英双语壳文案（跟随系统语言）
│   └── styles.css
├── ios/                      # Capacitor SPM 工程（Xcode）
└── android/                  # Gradle 工程（Android Studio）
```

- **已保存 Hub（最多 12 条，按最近连接倒序）**：
  - 字段：`baseUrl`（唯一主键）、`label`、`lastConnectedAt`、可选 `lastSessionId`；
  - 从二维码扫码连接时自动记录（带 `sessionId`）；手动输入或列表重连也记录；
  - 每项显示主机、地址、上次连接相对时间；点击重连前先 `GET <hub>/api/health` 探活；支持单项移除。
- **手动地址直连**：输入 Hub 地址 → 规范化校验 → `/api/health` 探活 → 保存并跳转 `${baseUrl}/`。

### 5.2 扫码与探活流程

```ts
const result = await CapacitorBarcodeScanner.scanBarcode({
  hint: CapacitorBarcodeScannerTypeHint.QR_CODE,
  scanInstructions: '...',
  scanButton: false,
  cameraDirection: CapacitorBarcodeScannerCameraDirection.BACK,
  scanOrientation: CapacitorBarcodeScannerScanOrientation.ADAPTIVE,
});
const parsed = parseMobilePairingPayload(result.ScanResult);
if (!parsed.ok) show error;
if (!(await checkHubHealth(parsed.target.hubBaseUrl))) show "请确认 Hub --host 0.0.0.0 / 同一网络";
await hubStore.remember({ hubBaseUrl, sessionId, now: Date.now() });
window.location.assign(parsed.target.targetUrl);
```

- **健康检查**：`GET <hub>/api/health`，超时 4s；Hub 侧为该公开探针返回 `Access-Control-Allow-Origin: *`，允许 `capacitor://localhost` / `http://localhost` 壳页面跨域探活（无需 CORS 凭据）。
- **失败提示**：
  - 地址不可达 → 提示确认 Hub 以 `--host 0.0.0.0` 启动且手机与电脑在同一 Wi‑Fi / Tailscale；
  - 二维码无法识别 → 提示扫描 Matrix 电脑端「手机扫码」二维码；
  - 取消扫码 → 静默返回，不报错。
- **为什么先探活再跳转**：避免直接进入 WebView 展示不可读的网络错误页；同时提前暴露 `127.0.0.1` 绑定问题。

### 5.3 Web 端原生增强（`packages/web/src/native`）

| 能力 | 设计 |
|---|---|
| **平台检测** | `isNativeMobileApp()`：`Capacitor.isNativePlatform() && platform in ['ios','android']`；普通浏览器全部 no-op，不影响现有 Web 与测试 |
| **扫码连接 / 切换 Hub** | `NativePairButton` 组件（`login` 大按钮显示在登录页；`header` 紧凑图标显示在 Roster 顶栏移动端区域）：点击调用扫码 → 解析 → `window.location.replace(targetUrl)` 完成免密登录或切换 Hub；失败显示 toast |
| **Android 返回键** | `useNativeShell({ onBack })` 监听 `App` `backButton`，按优先级消费：关闭编辑弹窗/QR/恢复中心/Nodes/新建弹窗 → 退出移动端会话工作区回到看板 → 未消费时调用 `App.exitApp()` |
| **深链接** | 监听 `getLaunchUrl()`（冷启动）与 `appUrlOpen`；若 `parseMobilePairingPayload(url)` 成功则跳转 `targetUrl`。iOS `Info.plist` 注册 `CFBundleURLSchemes: ['matrix']`，Android `MainActivity` 注册 `android:scheme="matrix"` intent-filter |
| **状态栏主题同步** | `usePreferences()` 的 `theme` 变化时调用 `StatusBar.setStyle`（深色主题用 `Style.Dark` 浅色文字，light 主题用 `Style.Light`）；Android 额外 `setBackgroundColor(themeMeta.bgPreview)` |
| **移动端 Web 体验补齐（浏览器/PWA 同样受益）** | `html/body/#root` 使用 `100dvh` + `viewport-fit=cover` + `interactive-widget=resizes-content`；`overscroll-behavior: none`；顶部栏/底部导航/聊天输入框加入 `env(safe-area-inset-*)`；底部 Tab 热区增大到 `flex-1 + h-5 icon + py-2`；PWA manifest 增加应用图标与 `display_override` |
| **二维码弹窗提示** | `MobileQrModal` 增加提示：支持用 Matrix Mobile App 直接扫码免密连接并保存 Hub |

### 5.4 原生权限与平台配置

- **iOS `Info.plist`**：
  - `NSCameraUsageDescription`：扫码用途说明；
  - `NSLocalNetworkUsageDescription`：访问本地 Wi‑Fi / Tailscale Hub 说明；
  - `NSAppTransportSecurity`：`NSAllowsLocalNetworking=true` + `NSAllowsArbitraryLoadsInWebContent=true`（允许 WebView 加载局域网 HTTP Hub）；
  - `CFBundleURLTypes` 注册 `matrix` scheme。
- **Android**：
  - `AndroidManifest.xml` 增加 `CAMERA` 权限与 `android.hardware.camera`（`required=false`）；
  - `server.cleartext: true` 使 Capacitor 生成 `network_security_config.xml` 允许明文 HTTP（局域网/Tailscale Hub）；
  - 保留 `INTERNET` 权限，添加 `matrix://` VIEW intent-filter。

---

## 6. Hub 与协议改动（最小化）

1. **`GET /api/health` 增加 `Access-Control-Allow-Origin: *`**（公开无鉴权探针），供本地壳跨域探活；其余 API 仍保持仅同源 Cookie 访问。
2. **不修改现有 `mobile-token` / `mobile-login` 机制**：继续使用 120s 单次有效 token（URL Hash 传递，不落服务端日志）兑换 7 天 `HttpOnly; SameSite=Strict` 会话 Cookie。
3. **（Phase 2，可选）设备长效凭证**：
   - 新增 `mobile_devices` 表（迁移 v3）：`id, user_id, label, token_hash, created_at, last_seen_at, revoked_at`；
   - 扫码兑换 `mobile_token` 时若客户端声明 `remember_device=true`，额外返回一次性明文 `device_refresh_token` 存入系统 Keychain / Android Keystore；
   - Cookie 过期后 App 启动用 refresh token 静默换取新会话，无需重新扫码；支持在桌面端「已连接设备」中撤销；
   - 需要安全评审后再启用。

---

## 7. 安全设计

- **输入校验**：配对二维码解析严格白名单协议/长度/字符集，拒绝凭据 URL 与脚本协议；本地壳全部通过 DOM `textContent` 构造（禁止 `innerHTML`，防 Hub 标签注入）。
- **Token 生命周期**：`mobile_token` 保持单次消费 + 120s 过期；Web 端沿用现有逻辑：读取 Hash 后立即 `history.replaceState` 清除地址栏 URL 及历史记录；不写入 localStorage。
- **导航边界**：仅允许跳转到解析通过的 `http(s)` Hub URL 或 `matrix://pair` 深链接；Java/objC WebView 配置限制外部链接不随意跳转（Phase 2 可加 `setWindowOpenHandler` 级别的外链拦截）。
- **传输安全**：优先推荐 Tailscale / HTTPS 公网 Hub；明文 HTTP 仅限私有局域网/Tailscale IP，文档明确提示公网环境使用 `wss://` / HTTPS 域名；iOS ATS 仅开放本地网络与 WebContent 加载。
- **存储**：Hub 列表仅存地址与时间，不存 token；WebView Cookie 由系统 WebView Cookie Store 持久化；Phase 2 设备 refresh token 存 Keychain/Keystore。
- **权限最小化**：仅申请相机（扫码）与网络；不申请通讯录/相册/定位。

---

## 8. 分阶段实施路线

| 阶段 | 交付内容 | 验收标准 |
|---|---|---|
| **Phase 0 — 协议与移动端 Web 打磨** | `packages/shared/src/mobile/pairing.ts` 解析器与测试；`/api/health` CORS；Web 安全区/dvh、底部导航热区、PWA 图标、扫码弹窗 App 提示 | 单测覆盖解析各分支；桌面/移动浏览器视觉无回归，现有全量测试通过 |
| **Phase 1 — Capacitor App + 扫码配对 MVP** | 新建 `packages/mobile` 本地壳（扫码/手动地址/已保存 Hub/探活/双语）；Capacitor 9 `ios/`（SPM）与 `android/` 工程；Web 原生桥接（扫码切换 Hub、Android 返回键、状态栏主题、`matrix://` 深链接）；原生权限配置 | iOS Simulator 与 Android 真机可安装；桌面端现有二维码直接扫码 → 免密进入指定会话；已保存 Hub 可重连/移除；Android 返回键逐级退出；Web 端构建与全部单测通过 |
| **Phase 2 — 原生推送与分发** | 接入 `@capacitor/push-notifications`（APNs/FCM）；Hub 侧设备 Token 注册与 `waiting_approval`/`error` 推送、通知点击直达 `matrix://pair` / 会话；设备长效凭证与桌面端撤销；应用图标/Splash/签名流水线 | 锁屏收到审批提醒并直达对应会话；7 天后无需重扫码；TestFlight / 内测 APK 可分发 |
| **Phase 3 — 深度移动体验（可选）** | iOS/Android 桌面小组件或 Live Activity 显示待审批数量；快捷指令/App Shortcuts 打开指定会话；离线只读缓存；平板横屏双栏布局优化 | 按社区反馈优先级排期 |

---

## 9. 风险与应对

| 风险 | 影响 | 应对 |
|---|---|---|
| **远程 Hub 页面中 Capacitor 插件桥接的兼容性**（原生桥是否稳定注入被导航后的远程页面） | 原生扫码切换/返回键/状态栏失效 | 实现前先做真机 Spike 验证（iOS WKWebView + Android WebView）；若不稳，回退方案：本地壳内嵌 `<iframe>` 或自定义原生插件承载导航控制 |
| **iOS WKWebView Cookie 持久化与 ITP 限制** | 重启 App 后登录态丢失 | 使用默认 WKWebView 持久化存储；Phase 2 设备 refresh token 兜底；实测验证 7 天 Cookie 行为 |
| **局域网 HTTP / 混合内容限制** | 无法连接 `http://100.x` 或 `http://192.168.x` | iOS 配置 ATS `NSAllowsLocalNetworking` + `NSAllowsArbitraryLoadsInWebContent`；Android `cleartext: true` + `allowMixedContent` |
| **App Store 审核（ATS 豁免 / 相机权限说明）** | 上架被拒 | 权限文案清晰说明扫码用途；推荐 Tailscale HTTPS；按审核反馈收紧 ATS 域名例外（如仅允许 `100.64.0.0/10` 与私有网段） |
| **`allowNavigation: ['*']` 过宽** | 页面跳转到非 Hub 地址 | 配对流程仅接受 `http(s)` 且由用户主动扫码/输入；Phase 2 增加外链拦截与域名提示 |
| **不同 Hub 地址切换导致 Cookie 不共享** | 从 LAN IP 切换到 Tailscale IP 需重新配对 | 设计上明确“一个地址一个已保存 Hub”，已保存列表一键切换；文档指引固定使用 Tailscale MagicDNS 域名 |
| **扫码 token 120s 过期** | 扫描过慢导致登录失败 | 扫码前弹提示；失败后 Web 登录页原生「扫码切换 Hub」可立即重扫（桌面刷新二维码） |
| **Capacitor 插件体积/包体** | Web 主包增大 | 扫码插件 Web 实现动态加载；Capacitor 模块仅在 Web 端增加少量桥接代码；主 Web bundle 增量小 |
| **Android 无本地 SDK 构建环境** | CI 需补 Android 打包 | 补充 GitHub Actions Android job（JDK + Android SDK）；本地先验证 iOS Simulator 构建 |

---

## 10. 验收标准（Phase 1 完成定义）

1. 在 iPhone 模拟器 / 真机与 Android 真机上安装 Matrix App，首次启动展示配对页（扫码按钮、手动地址输入、语言跟随系统）。
2. 桌面端打开「手机扫码」生成二维码 → App 内点击扫码 → 自动识别 → 探活成功 → 免密登录并直达当前选中会话；无需输入账号密码。
3. 配对过的 Hub 出现在「已保存的 Hub」列表中，下次点开 App 可直接一键重连；删除后不再显示。
4. Hub 未以 `0.0.0.0` 启动或手机不可达时，App 给出明确中文/英文网络提示，而不是白屏错误页。
5. 原生 App 内登录页与看板顶栏可见「扫码连接 / 切换 Hub」入口；普通浏览器中完全不可见。
6. Android 硬件返回键：工作区 → 看板 → 退出 App 逐级生效；弹窗打开时优先关闭弹窗。
7. 切换 Matrix 配色主题时状态栏文字/背景同步变化；刘海屏与底部 Home 条区域无遮挡，软键盘弹出时输入框不被遮挡。
8. `pnpm typecheck && pnpm build && pnpm test` 全量通过；新增配对解析、Hub 存储、探活、原生桥接模块单测覆盖率 ≥ 80%。
