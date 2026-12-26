(function () {
  const I18N = {
    en: {
      'nav.features': 'Features',
      'nav.arch': 'Architecture',
      'nav.quickstart': 'Quick Start',
      'nav.roadmap': 'Roadmap',
      'nav.docs': 'Docs',
      'hero.pill': 'v0.1.0 MVP · Open Source · Full TypeScript',
      'hero.title1': 'Command your 24/7',
      'hero.title2': 'coding-agent fleet',
      'hero.title3': 'across every machine.',
      'hero.sub':
        'Matrix is a unified multi-machine session manager with pluggable tmux & native Rex backends for Claude Code, OpenAI Codex CLI, DeepSeek Harness (dsh), generic CLIs, and daemons — with Reboot-Safe Terminal Ledger & On-Demand Recovery, structured Chat, live xterm.js Terminal, Git Diff review, and authenticated Web Preview Proxy.',
      'hero.ctaStart': 'Get Started in 60s',
      'hero.ctaGithub': 'View on GitHub',
      'hero.metric1': 'pluggable durable backends',
      'hero.metric5': 'on-demand window recovery',
      'hero.metric2': 'zero inbound ports on workers',
      'hero.metric3': 'Claude Code, Codex & dsh native logs',
      'hero.metric4': 'public-internet hardened',
      'tab.recovery': 'Recovery Center',
      'rec.banner': 'Saved Workspace Ready: 3 recoverable tmux windows after reboot',
      'rec.strategy': 'Layout: Merge into original tmux session (dev-stack)',
      'rec.restoreBtn': 'Restore Selected (2)',
      'feat.eyebrow': 'Capabilities',
      'feat.title': 'Built like a PI / Tech Lead Console',
      'feat.sub':
        'Treat every long-running coding agent as a durable digital employee you can inspect, unblock, review, and steer from desktop or mobile.',
      'f0.badge': 'New · Reboot Without Fear',
      'f0.title': 'Reboot-Safe Terminal Ledger & On-Demand Recovery',
      'f0.body':
        'Stop putting off OS updates and machine reboots just because you have dozens of tmux windows open. Matrix persists every tmux window’s context to SQLite so when your machine restarts and tmux vanishes, you selectively rebuild only what you need in seconds — never blindly spawning every service at once.',
      'f0.p1.title': 'Window-Level Context Ledger',
      'f0.p1.body':
        'Tracks cwd, Git branch/worktree, custom title, group, note, ports, and last 20-line output snapshot per tmux window.',
      'f0.p2.title': 'Safe Selective & Batch Restore',
      'f0.p2.body':
        'One-click claude --resume / codex resume / dsh --resume for Agents, safe directory-only shell default for services, and multi-window tmux layout restoration with zero duplicates.',
      'f0.p3.title': 'Auto-Redacted Command History',
      'f0.p3.body':
        'Zero-config foreground command capture + optional zsh preexec hook, with automatic API key, token, and password redaction before SQLite persistence.',
      'f1.title': 'Pluggable tmux & Native Rex Backends',
      'f1.body':
        'Run tmux, Rex 1.0+, or both side by side (--backend auto|tmux|rex|all) and choose your backend per node when launching. Keep native tmux window attach alongside Rex tiled block discovery, rex events push updates, OSC 7501/7577 status & resume metadata, and one-click Focus in Rex.',
      'f2.title': 'Native Claude Code, Codex & dsh Adapters',
      'f2.body':
        'Projects structured Markdown, collapsible thinking blocks, paired tool calls, token usage, and timeout/retry notices directly from Claude JSONL + HTTP hooks, OpenAI Codex CLI rollout JSONL (0.178+ compatible), and DeepSeek Harness concatenated .jsonl.zstd logs.',
      'f3.title': 'Real Web Terminal + Rex VT & Mobile Strip',
      'f3.body':
        'Interactive xterm.js PTY attached to tmux or truecolor Rex VT streaming (zero node-pty required, with one-click Focus in Rex), debounced resize clamping, and mobile quick keys (Ctrl+C, Esc, Tab, arrows, Enter, y, n).',
      'f4.title': 'Git Diff → Send to Chat',
      'f4.body':
        'Review staged, unstaged, and untracked changes per workspace, add review feedback, and send structured file-scoped comments straight into the agent prompt.',
      'f5.title': 'Live Web Preview Proxy',
      'f5.body':
        'Discovers localhost dev ports on remote nodes and proxies HTTP + WebSocket HMR over the encrypted Node tunnel with Hub cookie stripping and CSP isolation.',
      'f6.title': 'Public-Internet Zero-Trust Security',
      'f6.body':
        'scrypt passwords, HttpOnly SameSite=Strict cookies, CSRF tokens, single-use 30s WS tickets, strict Origin checks, rate limiting, and realpathSync workspace containment.',
      'arch.eyebrow': 'Architecture',
      'arch.title': 'One Hub, Any Machine — Zero Inbound Ports',
      'arch.sub':
        'Worker machines dial outbound over TLS WebSockets (wss://) to your central Hub, crossing NAT and firewalls effortlessly.',
      'qs.eyebrow': 'Quick Start',
      'qs.title': 'Up and Running in Under a Minute',
      'qs.sub': 'Works out of the box on a single machine, and scales to remote Linux/macOS boxes in one command.',
      'road.eyebrow': 'Roadmap',
      'road.title': 'Where Matrix Is Headed',
      'road.sub': 'Designed with an append-only EventBus and clean adapter interfaces for rapid ecosystem expansion.',
      'footer.usage': 'Usage Guide',
      'footer.deploy': 'Deployment',
    },
    zh: {
      'nav.features': '核心特性',
      'nav.arch': '系统架构',
      'nav.quickstart': '快速开始',
      'nav.roadmap': '路线图',
      'nav.docs': '使用文档',
      'hero.pill': 'v0.1.0 MVP · 开源 · 全栈 TypeScript',
      'hero.title1': '像 PI / Tech Lead 一样',
      'hero.title2': '统一指挥多机 24/7',
      'hero.title3': 'Coding Agent 团队',
      'hero.sub':
        'Matrix 是支持 tmux 与原生 Rex 双持久底座的多机 Coding Agent 会话中枢，原生适配 Claude Code、OpenAI Codex CLI、DeepSeek Harness (dsh) 与任意 CLI —— 集重启无忧窗口级持久化与按需恢复、员工看板、结构化 Chat、实时 xterm.js 终端、Git Diff 评审与远程 Web 预览代理于一体。',
      'hero.ctaStart': '60 秒快速启动',
      'hero.ctaGithub': '前往 GitHub',
      'hero.metric1': '可插拔双持久底座，原生并存',
      'hero.metric5': '重启后窗口级按需恢复',
      'hero.metric2': '远程工作机零入站端口',
      'hero.metric3': '原生解析 Claude Code、Codex 与 dsh 日志',
      'hero.metric4': '公网安全默认加固',
      'tab.recovery': '恢复中心',
      'rec.banner': '上次运行现场已保存：重启后有 3 个可恢复 tmux 窗口',
      'rec.strategy': '恢复布局：按原 tmux session（dev-stack）合并为多 window',
      'rec.restoreBtn': '恢复已勾选 (2)',
      'feat.eyebrow': '核心能力',
      'feat.title': '专为长生命周期 Agent 打造的指挥台',
      'feat.sub':
        '把分散在本地、Mac Studio、GPU 服务器和云主机上的 Agent 统一纳管，无论在电脑还是手机上都能随时审批、验收和微调。',
      'f0.badge': '重磅新特性 · 告别「舍不得重启」',
      'f0.title': '重启无忧：窗口级终端持久化与按需恢复',
      'f0.body':
        '不再因为开了几十个 tmux 窗口而迟迟不敢重启机器。Matrix 以 tmux window 为粒度持续持久化每个任务现场到 SQLite；机器重启、tmux 消失后，打开恢复中心即可一览上次所有窗口并按需挑选重建——不盲目拉起冲突服务，把灾后重建成本降到最低。',
      'f0.p1.title': 'Window 级任务档案',
      'f0.p1.body':
        '自动持久化每个窗口的工作目录、Git 分支/Worktree、自定义标题、分组、备注、端口与重启前末尾 20 行输出快照。',
      'f0.p2.title': '安全单条与批量按需恢复',
      'f0.p2.body':
        'Agent 任务一键 claude / codex / dsh --resume 续聊，开发服务默认安全仅开目录终端，支持合并还原原 tmux 多窗口结构且零重复档案。',
      'f0.p3.title': '命令历史采集与自动脱敏',
      'f0.p3.body':
        '零配置进程树前台命令捕获 + 可选 zsh preexec Hook，落盘前自动屏蔽 API Key、Token 与密码，绝不留明文凭据。',
      'f1.title': 'tmux + 原生 Rex 可插拔双引擎底座',
      'f1.body':
        '支持单用 tmux、单用 Rex 1.0+ 或同机双后端并存（--backend auto|tmux|rex|all），新建会话时可按节点自由选择后端。保留 tmux 窗口级 attach 与 Rex 原生平铺多面板（Block）发现、rex events 事件推送、OSC 7501/7577 状态与续聊元数据及一键在 Rex 中聚焦。',
      'f2.title': 'Claude Code、Codex & dsh 原生适配',
      'f2.body':
        '增量读取 Claude JSONL + 本地 HTTP Hooks、OpenAI Codex CLI rollout JSONL（兼容 0.178，含超时重试提示）以及 DeepSeek Harness 拼接 .jsonl.zstd 日志（含撕裂帧恢复），呈现结构化 Markdown、折叠思考、工具调用与 Token 统计。',
      'f3.title': '真实 Web 终端 + Rex VT 与手机快捷条',
      'f3.body':
        '基于 xterm.js 同时支持 tmux 原生 PTY 与真彩色 Rex VT 流（零 node-pty 依赖，支持一键在 Rex 中聚焦），内置防抖尺寸夹紧与手机端一键快捷按键条。',
      'f4.title': 'Git Diff 评审直达对话',
      'f4.body':
        '在评审页直接查看工作区变更，写下审查意见一键「Comment → Send to Chat」，以结构化上下文回传给 Agent 立即修改。',
      'f5.title': '远程 Live Web 预览代理',
      'f5.body':
        '自动发现远程机器的 localhost 开发端口，通过加密隧道反代 HTTP 与 WebSocket HMR，自动剥离 Hub Cookie 并注入 CSP 隔离头。',
      'f6.title': '公网级安全默认加固',
      'f6.body':
        'scrypt 密码、HttpOnly SameSite=Strict Cookie、CSRF 校验、一次性 30 秒 WS Ticket、严格 Origin 检查、限流与 realpathSync 路径沙箱。',
      'arch.eyebrow': '多机架构',
      'arch.title': '单 Hub 统管多机 · 工作机零入站端口',
      'arch.sub':
        '远程节点通过出站 TLS WebSocket (wss://) 主动连接中心 Hub，天然穿透 NAT 与内网防火墙，内置本地节点开箱即用。',
      'qs.eyebrow': '快速开始',
      'qs.title': '一分钟启动你的 Agent 指挥台',
      'qs.sub': '单机零配置启动，一条命令接入任意远程 Linux / macOS 开发机。',
      'road.eyebrow': '发展路线',
      'road.title': '下一步演进方向',
      'road.sub': '基于 Hub 内置的事件总线与统一适配器接口，平滑扩展 IM 联动、多 Agent 编排与团队协作。',
      'footer.usage': '使用指南',
      'footer.deploy': '公网部署',
    },
  };

  let currentLang = 'en';

  function applyLanguage(lang) {
    currentLang = lang;
    const dict = I18N[lang];
    document.querySelectorAll('[data-i18n]').forEach((el) => {
      const key = el.getAttribute('data-i18n');
      if (key && dict[key]) {
        el.textContent = dict[key];
      }
    });
    document.querySelectorAll('[data-href-en][data-href-zh]').forEach((el) => {
      const nextHref = el.getAttribute(lang === 'en' ? 'data-href-en' : 'data-href-zh');
      if (nextHref) {
        el.setAttribute('href', nextHref);
      }
    });
    const toggle = document.getElementById('lang-toggle');
    if (toggle) {
      toggle.textContent = lang === 'en' ? '中文' : 'EN';
    }
    document.documentElement.lang = lang === 'en' ? 'en' : 'zh-CN';
    updateDemoRestoreLabel();
  }

  // Language toggle
  const langBtn = document.getElementById('lang-toggle');
  if (langBtn) {
    langBtn.addEventListener('click', () => {
      applyLanguage(currentLang === 'en' ? 'zh' : 'en');
    });
  }

  // Console preview tabs
  document.querySelectorAll('.console-tab').forEach((btn) => {
    btn.addEventListener('click', () => {
      const target = btn.getAttribute('data-tab');
      document.querySelectorAll('.console-tab').forEach((b) => b.classList.remove('active'));
      document.querySelectorAll('.pane-view').forEach((p) => p.classList.remove('active'));
      btn.classList.add('active');
      const pane = document.getElementById(`pane-${target}`);
      if (pane) {
        pane.classList.add('active');
      }
    });
  });

  // Quick start tabs
  document.querySelectorAll('.qs-tab').forEach((btn) => {
    btn.addEventListener('click', () => {
      const target = btn.getAttribute('data-qs');
      document.querySelectorAll('.qs-tab').forEach((b) => b.classList.remove('active'));
      document.querySelectorAll('.code-panel').forEach((p) => p.classList.remove('active'));
      btn.classList.add('active');
      const panel = document.getElementById(`qs-${target}`);
      if (panel) {
        panel.classList.add('active');
      }
    });
  });

  // Copy buttons
  document.querySelectorAll('.copy-btn').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const panel = btn.closest('.code-panel');
      const code = panel ? panel.querySelector('pre')?.textContent ?? '' : '';
      try {
        await navigator.clipboard.writeText(code.trim());
        const prev = btn.textContent;
        btn.textContent = 'Copied!';
        setTimeout(() => {
          btn.textContent = prev;
        }, 1600);
      } catch {
        btn.textContent = 'Copy manually';
      }
    });
  });

  // Interactive approval button demo in Hero mockup
  document.querySelectorAll('[data-demo-approval]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const banner = document.getElementById('demo-approval-banner');
      if (!banner) {
        return;
      }
      const action = btn.getAttribute('data-demo-approval');
      const status = document.createElement('span');
      status.style.fontFamily = 'var(--font-mono)';
      if (action === 'approve') {
        status.style.color = '#6ee7b7';
        status.textContent = '✓ Approved — command dispatched to tmux pane ($2)';
      } else {
        status.style.color = '#fda4af';
        status.textContent = '✕ Denied — agent resumed with rejection feedback';
      }
      banner.replaceChildren(status);
    });
  });

  // Interactive Recovery Center demo in Hero mockup
  const demoRecChecks = Array.from(document.querySelectorAll('.demo-rec-check'));
  const demoRestoreBtn = document.getElementById('demo-restore-btn');
  const demoRecoveryHeader = document.getElementById('demo-recovery-header');

  function updateDemoRestoreLabel() {
    if (!demoRestoreBtn) {
      return;
    }
    const count = demoRecChecks.filter((c) => c.checked).length;
    demoRestoreBtn.disabled = count === 0;
    demoRestoreBtn.textContent =
      currentLang === 'zh' ? `恢复已勾选 (${count})` : `Restore Selected (${count})`;
  }

  demoRecChecks.forEach((checkbox) => {
    checkbox.addEventListener('change', updateDemoRestoreLabel);
  });

  if (demoRestoreBtn && demoRecoveryHeader) {
    demoRestoreBtn.addEventListener('click', () => {
      const count = demoRecChecks.filter((c) => c.checked).length;
      if (count === 0) {
        return;
      }
      const status = document.createElement('span');
      status.style.fontFamily = 'var(--font-mono)';
      status.style.color = '#6ee7b7';
      status.textContent =
        currentLang === 'zh'
          ? `✓ 已按需恢复 ${count} 个窗口到 tmux dev-stack（自动复用原档案 ID，无重复）`
          : `✓ Restored ${count} window(s) into tmux dev-stack (rebound via @agent_hub_record_id)`;
      demoRecoveryHeader.replaceChildren(status);
    });
  }
})();
