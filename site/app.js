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
        'Matrix is a unified, tmux-first multi-machine session manager for Claude Code, DeepSeek Harness (dsh), generic CLIs, and daemons — with structured Chat, live xterm.js Terminal, Git Diff review, and authenticated Web Preview Proxy.',
      'hero.ctaStart': 'Get Started in 60s',
      'hero.ctaGithub': 'View on GitHub',
      'hero.metric1': 'attach, not resume',
      'hero.metric2': 'zero inbound ports on workers',
      'hero.metric3': 'Claude Code & dsh native logs',
      'hero.metric4': 'public-internet hardened',
      'feat.eyebrow': 'Capabilities',
      'feat.title': 'Built like a PI / Tech Lead Console',
      'feat.sub':
        'Treat every long-running coding agent as a durable digital employee you can inspect, unblock, review, and steer from desktop or mobile.',
      'f1.title': 'tmux-First Durability',
      'f1.body':
        'Sessions live in native tmux containers. Close your browser, switch devices, or restart the Hub — agents keep running. Adopt existing tmux sessions in one click and attach locally anytime.',
      'f2.title': 'Native Claude Code & dsh Adapters',
      'f2.body':
        'Projects structured Markdown, collapsible thinking blocks, paired tool calls, and live token usage directly from Claude JSONL + HTTP hooks and DeepSeek Harness concatenated .jsonl.zstd logs.',
      'f3.title': 'Real Web Terminal + Mobile Strip',
      'f3.body':
        'Interactive xterm.js PTY attached straight to tmux with debounced resize clamping and one-tap mobile quick keys (Ctrl+C, Esc, Tab, arrows, Enter, y, n).',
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
        'Matrix 是以 tmux 为持久底座的多机 Coding Agent 会话中枢，原生适配 Claude Code、DeepSeek Harness (dsh) 与任意 CLI —— 集员工看板、结构化 Chat、实时 xterm.js 终端、Git Diff 评审与远程 Web 预览代理于一体。',
      'hero.ctaStart': '60 秒快速启动',
      'hero.ctaGithub': '前往 GitHub',
      'hero.metric1': 'attach 而非 resume，断网不掉线',
      'hero.metric2': '远程工作机零入站端口',
      'hero.metric3': '原生解析 Claude Code 与 dsh 日志',
      'hero.metric4': '公网安全默认加固',
      'feat.eyebrow': '核心能力',
      'feat.title': '专为长生命周期 Agent 打造的指挥台',
      'feat.sub':
        '把分散在本地、Mac Studio、GPU 服务器和云主机上的 Agent 统一纳管，无论在电脑还是手机上都能随时审批、验收和微调。',
      'f1.title': 'tmux 优先持久底座',
      'f1.body':
        '所有会话运行在宿主机原生 tmux 中，关网页、切设备或重启 Hub 均不中断进程；一键接管已有 tmux 会话，随时支持本地终端 tmux attach。',
      'f2.title': 'Claude Code & dsh 原生适配',
      'f2.body':
        '增量读取 Claude JSONL + 本地 HTTP Hooks 以及 DeepSeek Harness 拼接 .jsonl.zstd 日志（含撕裂帧恢复），呈现结构化 Markdown、折叠思考、工具调用与 Token 统计。',
      'f3.title': '真实 Web 终端 + 手机快捷条',
      'f3.body':
        '基于 xterm.js 直连 tmux PTY，支持防抖尺寸夹紧，并在手机端提供 Ctrl+C、Esc、Tab、方向键、Enter、y/n 一键操作条。',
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
})();
