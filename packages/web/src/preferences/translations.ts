export type Language = 'en' | 'zh';

export type ThemeId = 'midnight' | 'matrix' | 'violet' | 'light';

export interface ThemeMeta {
  readonly id: ThemeId;
  readonly swatch: string;
  readonly bgPreview: string;
  readonly terminal: {
    readonly background: string;
    readonly foreground: string;
    readonly cursor: string;
    readonly selectionBackground: string;
  };
}

export const THEMES: ReadonlyArray<ThemeMeta> = [
  {
    id: 'midnight',
    swatch: '#38bdf8',
    bgPreview: '#0b0e14',
    terminal: {
      background: '#090c12',
      foreground: '#e2e8f0',
      cursor: '#38bdf8',
      selectionBackground: 'rgba(56, 189, 248, 0.3)',
    },
  },
  {
    id: 'matrix',
    swatch: '#10b981',
    bgPreview: '#070d0b',
    terminal: {
      background: '#050a08',
      foreground: '#d1fae5',
      cursor: '#10b981',
      selectionBackground: 'rgba(16, 185, 129, 0.3)',
    },
  },
  {
    id: 'violet',
    swatch: '#a78bfa',
    bgPreview: '#0e0b18',
    terminal: {
      background: '#090712',
      foreground: '#ede9fe',
      cursor: '#a78bfa',
      selectionBackground: 'rgba(167, 139, 250, 0.3)',
    },
  },
  {
    id: 'light',
    swatch: '#0284c7',
    bgPreview: '#f8fafc',
    terminal: {
      background: '#f8fafc',
      foreground: '#0f172a',
      cursor: '#0284c7',
      selectionBackground: 'rgba(2, 132, 199, 0.22)',
    },
  },
];

export const TRANSLATIONS = {
  en: {
    'app.loading': 'Loading Agent Hub…',
    'app.brand': 'Agent Hub',
    'app.subtitle': 'Multi-machine Coding Agent Session Console',
    'app.signOut': 'Sign out',
    'app.killSession': 'Kill tmux session',
    'app.emptyTitle': 'Select an Agent Employee from the Roster',
    'app.emptyBodyPrefix': 'Every session runs inside a durable',
    'app.emptyBodySuffix':
      'container on its host machine. Inspect structured chat timelines, attach to the live terminal, review Git diffs, or preview running web apps — from desktop or phone.',
    'app.launchNew': 'Launch New Agent Session',

    'tabs.chat': 'Chat',
    'tabs.terminal': 'Terminal',
    'tabs.review': 'Review & Files',
    'tabs.reviewShort': 'Review',

    'login.username': 'Username',
    'login.password': 'Password',
    'login.submit': 'Sign In',
    'login.submitting': 'Signing in…',
    'login.failed': 'Login failed',

    'roster.manageNodes': 'Manage Nodes',
    'roster.new': 'New',
    'roster.nodes': 'nodes',
    'roster.agents': 'agents',
    'roster.needsAttention': 'Needs Attention',
    'roster.searchPlaceholder': 'Search agents, repos, branches...',
    'roster.filterAll': 'All',
    'roster.filterAttention': 'Attention',
    'roster.filterRunning': 'Running',
    'roster.filterApproval': 'Approval',
    'roster.filterIdle': 'Idle',
    'roster.emptyLine1': 'No sessions match your filter.',
    'roster.emptyLine2Prefix': 'Click',
    'roster.emptyLine2Suffix': 'to launch a tmux agent.',
    'roster.adopt': 'Adopt',
    'roster.online': 'online',
    'roster.offline': 'offline',

    'status.waiting_approval': 'Approval',
    'status.error': 'Error',
    'status.running': 'Running',
    'status.idle': 'Idle',
    'status.offline': 'Offline',

    'chat.waitingApproval': 'Waiting for approval:',
    'chat.approvalFallback': 'Agent requested permission to proceed',
    'chat.approve': 'Approve',
    'chat.deny': 'Deny',
    'chat.emptyTitle': 'No structured messages yet',
    'chat.emptyBodyPrefix': 'Send a prompt below or switch to the',
    'chat.emptyBodySuffix': 'tab to interact directly with the live tmux pane.',
    'chat.reasoning': 'Reasoning',
    'chat.chars': 'chars',
    'chat.input': 'Input',
    'chat.output': 'Output',
    'chat.approvalLabel': 'Approval',
    'chat.usage': 'Usage:',
    'chat.in': 'in',
    'chat.out': 'out',
    'chat.placeholder': 'Send prompt to tmux agent (Ctrl/⌘ + Enter to send)…',
    'chat.send': 'Send',
    'chat.stop': 'Stop',
    'chat.stopTitle': 'Send Ctrl+C Interrupt',

    'terminal.connecting': 'connecting',
    'terminal.connected': 'connected',
    'terminal.disconnected': 'disconnected',
    'terminal.reattach': 'Reattach',
    'terminal.reattachTitle': 'Reattach to tmux',

    'review.diff': 'Changed Files',
    'review.files': 'File Explorer',
    'review.preview': 'Live Preview',

    'diff.changed': 'Changed',
    'diff.refreshTitle': 'Refresh git status',
    'diff.notRepo': 'Workspace is not a Git repository.',
    'diff.clean': 'Working tree clean.',
    'diff.selectFile': 'Select a changed file to inspect its unified diff.',
    'diff.commentPlaceholder': 'Comment on {file} and send to agent…',
    'diff.sendToChat': 'Send to Chat',

    'files.selectPrompt': 'Select a file to preview its content safely inside the workspace sandbox.',

    'preview.portPlaceholder': 'Port…',
    'preview.open': 'Open',
    'preview.refreshTitle': 'Refresh ports & preview',
    'preview.newTab': 'New Tab',
    'preview.portError': 'Port must be between 1024 and 65535',
    'preview.emptyLine1': 'No localhost web server detected on this node yet.',
    'preview.emptyLine2':
      'Start a dev server inside the agent session or enter a port (1024–65535) above.',

    'create.title': 'Launch New Agent Session',
    'create.targetNode': 'Target Machine (Node)',
    'create.runtime': 'Agent Runtime',
    'create.sessionName': 'tmux Session Name *',
    'create.displayName': 'Display Name (optional)',
    'create.displayNamePlaceholder': 'Auth Engineer',
    'create.cwd': 'Working Directory (absolute path on Node) *',
    'create.command': 'Startup Command (leave blank for shell)',
    'create.worktree': 'Isolate in a new Git Worktree branch',
    'create.cancel': 'Cancel',
    'create.submit': 'Launch in tmux',
    'create.submitting': 'Launching…',
    'create.presetGeneric': 'Generic Shell / CLI',
    'create.presetDaemon': 'Background Daemon',

    'nodes.title': 'Connected Machines (Nodes)',
    'nodes.placeholder': 'New remote machine name (e.g. gpu-server-01)',
    'nodes.pair': 'Pair Node',
    'nodes.tokenNotice': 'One-time pairing token created (copy now — shown once)',
    'nodes.copy': 'Copy',
    'nodes.copied': 'Copied',
    'nodes.unknownOs': 'unknown OS',
    'nodes.seen': 'seen',
    'nodes.neverSeen': 'never seen',
    'nodes.revokeTitle': 'Revoke & remove node',

    'pref.language': 'Switch language',
    'pref.theme': 'Color theme',
    'theme.midnight': 'Midnight Sky',
    'theme.matrix': 'Matrix Emerald',
    'theme.violet': 'Nebula Violet',
    'theme.light': 'Daylight',

    'mobile.button': 'Phone QR',
    'mobile.buttonTitle': 'Scan QR code to open on your phone',
    'mobile.title': 'Open on Mobile Phone',
    'mobile.subtitle': 'Scan with your phone camera to monitor and steer agents on the go.',
    'mobile.modeQuick': 'One-Tap Login',
    'mobile.modeUrl': 'URL Only',
    'mobile.openCurrentSession': 'Jump directly to current session',
    'mobile.addressLabel': 'Access Address',
    'mobile.customUrl': 'Custom / Public HTTPS URL',
    'mobile.customPlaceholder': 'https://matrix.example.com',
    'mobile.expiresIn': 'Single-use token expires in {seconds}s',
    'mobile.expired': 'One-time QR expired — click Refresh',
    'mobile.refresh': 'Refresh QR',
    'mobile.copyUrl': 'Copy Link',
    'mobile.copied': 'Copied',
    'mobile.loopbackTitle': 'Hub is currently bound to localhost (127.0.0.1) only',
    'mobile.loopbackDesc':
      'Phones on Wi-Fi cannot connect until Hub listens on 0.0.0.0 (or you enter a public Tunnel/Caddy URL below):',
    'mobile.copyCmd': 'Copy Restart Command',
    'mobile.securityNote':
      'Quick-login QR uses a single-use 120s token in the URL hash (#) and is never written to server logs.',
    'mobile.loginFailed': 'Mobile QR login link has expired or was already used. Please sign in manually.',
  },
  zh: {
    'app.loading': '正在加载 Matrix 控制台…',
    'app.brand': 'Agent Hub',
    'app.subtitle': '多机 Coding Agent 会话管理中枢',
    'app.signOut': '退出登录',
    'app.killSession': '结束 tmux 会话',
    'app.emptyTitle': '请从左侧员工看板选择一个 Agent 会话',
    'app.emptyBodyPrefix': '每个会话均运行在宿主机持久的',
    'app.emptyBodySuffix':
      '容器中。无论在桌面还是手机，你都可以随时查看结构化对话、直连实时终端、评审 Git 变更或预览远程 Web 服务。',
    'app.launchNew': '启动新的 Agent 会话',

    'tabs.chat': '对话',
    'tabs.terminal': '终端',
    'tabs.review': '评审与文件',
    'tabs.reviewShort': '评审',

    'login.username': '用户名',
    'login.password': '密码',
    'login.submit': '登录',
    'login.submitting': '正在登录…',
    'login.failed': '登录失败',

    'roster.manageNodes': '管理机器节点',
    'roster.new': '新建',
    'roster.nodes': '台节点',
    'roster.agents': '个会话',
    'roster.needsAttention': '待处理提醒',
    'roster.searchPlaceholder': '搜索 Agent、目录、分支…',
    'roster.filterAll': '全部',
    'roster.filterAttention': '待处理',
    'roster.filterRunning': '运行中',
    'roster.filterApproval': '待审批',
    'roster.filterIdle': '空闲',
    'roster.emptyLine1': '没有符合筛选条件的会话。',
    'roster.emptyLine2Prefix': '点击',
    'roster.emptyLine2Suffix': '启动一个 tmux Agent 会话。',
    'roster.adopt': '接管',
    'roster.online': '在线',
    'roster.offline': '离线',

    'status.waiting_approval': '待审批',
    'status.error': '异常',
    'status.running': '运行中',
    'status.idle': '空闲',
    'status.offline': '离线',

    'chat.waitingApproval': '等待审批：',
    'chat.approvalFallback': 'Agent 正在请求权限以继续执行',
    'chat.approve': '批准',
    'chat.deny': '拒绝',
    'chat.emptyTitle': '暂无结构化消息',
    'chat.emptyBodyPrefix': '在下方直接发送指令，或切换到',
    'chat.emptyBodySuffix': '标签页与实时 tmux 终端交互。',
    'chat.reasoning': '思考过程',
    'chat.chars': '字符',
    'chat.input': '输入参数',
    'chat.output': '返回输出',
    'chat.approvalLabel': '权限请求',
    'chat.usage': '用量：',
    'chat.in': '输入',
    'chat.out': '输出',
    'chat.placeholder': '向 tmux Agent 发送指令（Ctrl/⌘ + Enter 发送）…',
    'chat.send': '发送',
    'chat.stop': '中断',
    'chat.stopTitle': '发送 Ctrl+C 中断信号',

    'terminal.connecting': '连接中',
    'terminal.connected': '已连接',
    'terminal.disconnected': '已断开',
    'terminal.reattach': '重连',
    'terminal.reattachTitle': '重新挂载到 tmux',

    'review.diff': '变更文件',
    'review.files': '文件浏览',
    'review.preview': '实时预览',

    'diff.changed': '变更',
    'diff.refreshTitle': '刷新 Git 状态',
    'diff.notRepo': '当前工作目录不是 Git 仓库。',
    'diff.clean': '工作区干净，暂无变更。',
    'diff.selectFile': '选择一个变更文件以查看 Unified Diff。',
    'diff.commentPlaceholder': '针对 {file} 写下评审意见并发送给 Agent…',
    'diff.sendToChat': '发给对话',

    'files.selectPrompt': '选择一个文件，在工作区路径沙箱内安全预览其内容。',

    'preview.portPlaceholder': '端口号…',
    'preview.open': '打开',
    'preview.refreshTitle': '刷新端口列表与预览',
    'preview.newTab': '新标签页',
    'preview.portError': '端口号必须在 1024 到 65535 之间',
    'preview.emptyLine1': '当前节点暂未检测到本地监听中的 Web 服务。',
    'preview.emptyLine2': '请在会话中启动开发服务器，或在上方手动输入端口（1024–65535）。',

    'create.title': '启动新的 Agent 会话',
    'create.targetNode': '目标机器（Node）',
    'create.runtime': 'Agent 运行时',
    'create.sessionName': 'tmux 会话名 *',
    'create.displayName': '显示名称（可选）',
    'create.displayNamePlaceholder': '例如：鉴权开发工程师',
    'create.cwd': '工作目录（目标机器上的绝对路径）*',
    'create.command': '启动命令（留空则打开交互 Shell）',
    'create.worktree': '在独立的 Git Worktree 新分支中隔离运行',
    'create.cancel': '取消',
    'create.submit': '在 tmux 中启动',
    'create.submitting': '正在启动…',
    'create.presetGeneric': '通用 Shell / CLI',
    'create.presetDaemon': '后台守护进程',

    'nodes.title': '已连接机器（Nodes）',
    'nodes.placeholder': '新远程机器名称（例如 gpu-server-01）',
    'nodes.pair': '配对节点',
    'nodes.tokenNotice': '已生成一次性配对令牌（仅展示一次，请立即复制）',
    'nodes.copy': '复制',
    'nodes.copied': '已复制',
    'nodes.unknownOs': '未知系统',
    'nodes.seen': '活跃于',
    'nodes.neverSeen': '尚未连接',
    'nodes.revokeTitle': '吊销并移除节点',

    'pref.language': '切换中英文',
    'pref.theme': '切换配色主题',
    'theme.midnight': '极夜蓝',
    'theme.matrix': '矩阵绿',
    'theme.violet': '星云紫',
    'theme.light': '清爽白',

    'mobile.button': '手机扫码',
    'mobile.buttonTitle': '生成二维码，用手机扫码访问',
    'mobile.title': '手机扫码访问',
    'mobile.subtitle': '使用手机相机扫码，随时在移动端查看会话、审批权限或操作终端。',
    'mobile.modeQuick': '免密一键登录',
    'mobile.modeUrl': '仅打开地址',
    'mobile.openCurrentSession': '扫码后直接进入当前会话',
    'mobile.addressLabel': '访问地址',
    'mobile.customUrl': '自定义 / 公网 HTTPS 域名',
    'mobile.customPlaceholder': 'https://matrix.example.com',
    'mobile.expiresIn': '一次性登录码剩余 {seconds} 秒',
    'mobile.expired': '一次性二维码已过期，请点击刷新',
    'mobile.refresh': '刷新二维码',
    'mobile.copyUrl': '复制链接',
    'mobile.copied': '已复制',
    'mobile.loopbackTitle': '当前 Hub 仅监听本机回环地址（127.0.0.1）',
    'mobile.loopbackDesc':
      '同一 Wi-Fi 下的手机暂时无法直连，请改用 --host 0.0.0.0 重启 Hub，或在下方填写公网域名（Caddy / Cloudflare / Tailscale）：',
    'mobile.copyCmd': '复制重启命令',
    'mobile.securityNote':
      '免密登录码仅限单次使用且 120 秒后自动失效，通过 URL Hash (#) 传递，不会落入服务端访问日志。',
    'mobile.loginFailed': '手机扫码登录链接已过期或已被使用，请重新扫码或输入账号密码登录。',
  },
} as const;

export type TranslationKey = keyof typeof TRANSLATIONS.en;

export function translate(
  lang: Language,
  key: TranslationKey,
  params?: Readonly<Record<string, string>>,
): string {
  let text: string = TRANSLATIONS[lang][key] ?? TRANSLATIONS.en[key];
  if (params) {
    for (const [k, v] of Object.entries(params)) {
      text = text.replace(`{${k}}`, v);
    }
  }
  return text;
}

export function getThemeMeta(id: ThemeId): ThemeMeta {
  return THEMES.find((t) => t.id === id) ?? THEMES[0]!;
}
