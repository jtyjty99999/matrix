import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ChevronLeft,
  FolderGit2,
  LogOut,
  MessageSquare,
  QrCode,
  Terminal as TerminalIcon,
  Trash2,
} from 'lucide-react';
import {
  mergeTimelineItems,
  type BrowserServerEvent,
  type CreateSessionInput,
  type NodeSummary,
  type SessionAction,
  type SessionSummary,
  type TimelineItem,
} from '@agent-hub/shared';
import { apiClient, EventsWsClient, type AuthUser } from './api/client.js';
import { ChatConsole } from './components/chat/ChatConsole.js';
import { MobileQrModal } from './components/common/MobileQrModal.js';
import { PreferencesBar } from './components/common/PreferencesBar.js';
import { AgentBadge, StatusPill } from './components/common/StatusPill.js';
import { ReviewPanel } from './components/review/ReviewPanel.js';
import { CreateSessionModal } from './components/roster/CreateSessionModal.js';
import { NodesModal } from './components/roster/NodesModal.js';
import { RosterPanel } from './components/roster/RosterPanel.js';
import { WebTerminal } from './components/terminal/WebTerminal.js';
import { LoginPage } from './pages/LoginPage.js';
import { usePreferences } from './preferences/context.js';
import { getDisplayTitle } from './utils/format.js';

type WorkspaceTab = 'chat' | 'terminal' | 'review';

export function App() {
  const { t } = usePreferences();
  const [authChecked, setAuthChecked] = useState(false);
  const [user, setUser] = useState<AuthUser | null>(null);
  const [nodes, setNodes] = useState<NodeSummary[]>([]);
  const [sessions, setSessions] = useState<SessionSummary[]>([]);
  const [selectedSessionId, setSelectedSessionId] = useState<string | null>(null);
  const [activeTab, setActiveTab] = useState<WorkspaceTab>('chat');
  const [timelineBySession, setTimelineBySession] = useState<Record<string, TimelineItem[]>>({});
  const [wsConnected, setWsConnected] = useState(false);
  const [showCreateModal, setShowCreateModal] = useState(false);
  const [showNodesModal, setShowNodesModal] = useState(false);
  const [showMobileQrModal, setShowMobileQrModal] = useState(false);
  const [mobileLoginFailed, setMobileLoginFailed] = useState(false);
  const [draftPrefill, setDraftPrefill] = useState<string | undefined>(undefined);
  const [mobileShowWorkspace, setMobileShowWorkspace] = useState(false);

  const wsRef = useRef<EventsWsClient | null>(null);

  const loadInitialData = useCallback(async () => {
    const [nodeList, sessionList] = await Promise.all([
      apiClient.listNodes(),
      apiClient.listSessions(),
    ]);
    setNodes(nodeList);
    setSessions(sessionList);
  }, []);

  useEffect(() => {
    const rawHash = window.location.hash.replace(/^#/, '');
    const hashParams = new URLSearchParams(rawHash);
    const mobileToken = hashParams.get('mobile_token');
    const targetSession = hashParams.get('session');

    if (mobileToken || targetSession) {
      window.history.replaceState(
        null,
        '',
        `${window.location.pathname}${window.location.search}`,
      );
    }

    const bootstrapAuth = async (): Promise<void> => {
      if (mobileToken) {
        try {
          const res = await apiClient.mobileLogin(mobileToken);
          setUser(res.user);
          if (targetSession) {
            setSelectedSessionId(targetSession);
            setMobileShowWorkspace(true);
          }
          setAuthChecked(true);
          return;
        } catch {
          setMobileLoginFailed(true);
        }
      }

      const existing = await apiClient.me();
      if (existing) {
        setUser(existing.user);
        setMobileLoginFailed(false);
        if (targetSession) {
          setSelectedSessionId(targetSession);
          setMobileShowWorkspace(true);
        }
      }
      setAuthChecked(true);
    };

    void bootstrapAuth();
  }, []);

  const handleServerEvent = useCallback((event: BrowserServerEvent) => {
    switch (event.type) {
      case 'roster.updated':
        setSessions((prev) => {
          const others = prev.filter((s) => s.nodeId !== event.nodeId);
          return [...others, ...event.sessions];
        });
        break;
      case 'session.updated':
        setSessions((prev) => {
          const exists = prev.some((s) => s.id === event.session.id);
          return exists
            ? prev.map((s) => (s.id === event.session.id ? event.session : s))
            : [...prev, event.session];
        });
        break;
      case 'session.removed':
        setSessions((prev) => prev.filter((s) => s.id !== event.sessionId));
        setSelectedSessionId((prev) => (prev === event.sessionId ? null : prev));
        break;
      case 'node.status':
        setNodes((prev) =>
          prev.map((n) =>
            n.id === event.nodeId
              ? { ...n, status: event.status, lastSeenAt: event.lastSeenAt }
              : n,
          ),
        );
        break;
      case 'timeline.append':
        setTimelineBySession((prev) => ({
          ...prev,
          [event.sessionId]: mergeTimelineItems(prev[event.sessionId] ?? [], event.items),
        }));
        break;
      default:
        break;
    }
  }, []);

  useEffect(() => {
    if (!user) {
      wsRef.current?.stop();
      wsRef.current = null;
      return;
    }
    void loadInitialData();
    const client = new EventsWsClient(apiClient, handleServerEvent, setWsConnected);
    wsRef.current = client;
    client.start();
    return () => {
      client.stop();
      wsRef.current = null;
    };
  }, [user, loadInitialData, handleServerEvent]);

  useEffect(() => {
    wsRef.current?.subscribeSession(selectedSessionId);
    if (!selectedSessionId) {
      return;
    }
    let cancelled = false;
    void apiClient
      .getTimeline(selectedSessionId)
      .then((res) => {
        if (!cancelled) {
          setTimelineBySession((prev) => ({ ...prev, [selectedSessionId]: res.items }));
        }
      })
      .catch(() => {
        // Session may be offline
      });
    return () => {
      cancelled = true;
    };
  }, [selectedSessionId]);

  const selectedSession = useMemo(
    () => sessions.find((s) => s.id === selectedSessionId) ?? null,
    [sessions, selectedSessionId],
  );

  const handleSelectSession = (id: string): void => {
    setSelectedSessionId(id);
    setMobileShowWorkspace(true);
  };

  const handleCreateSession = async (
    nodeId: string,
    input: CreateSessionInput,
  ): Promise<void> => {
    const created = await apiClient.createSession(nodeId, input);
    await loadInitialData();
    if (created) {
      setSelectedSessionId(created.id);
      setMobileShowWorkspace(true);
    }
  };

  const handleAdoptSession = async (session: SessionSummary): Promise<void> => {
    await apiClient.adoptSession(session.nodeId, session.tmuxSessionId, session.agentKind);
    await loadInitialData();
  };

  const handleKillSession = async (): Promise<void> => {
    if (!selectedSession) {
      return;
    }
    await apiClient.killSession(selectedSession.id);
    setSelectedSessionId(null);
    setMobileShowWorkspace(false);
    await loadInitialData();
  };

  const handleSendInput = async (text: string): Promise<void> => {
    if (!selectedSession) {
      return;
    }
    await apiClient.sendInput(selectedSession.id, text, true);
  };

  const handleSendAction = async (action: SessionAction): Promise<void> => {
    if (!selectedSession) {
      return;
    }
    await apiClient.sendAction(selectedSession.id, action);
  };

  const handleSendReviewToChat = (prompt: string): void => {
    setDraftPrefill(prompt);
    setActiveTab('chat');
  };

  if (!authChecked) {
    return (
      <div className="flex h-full items-center justify-center bg-[#0b0e14] text-xs text-slate-400">
        {t('app.loading')}
      </div>
    );
  }

  if (!user) {
    return (
      <LoginPage
        initialError={mobileLoginFailed ? t('mobile.loginFailed') : null}
        onLogin={async (username, password) => {
          const res = await apiClient.login(username, password);
          setMobileLoginFailed(false);
          setUser(res.user);
          return res;
        }}
      />
    );
  }

  return (
    <div className="flex h-full w-full overflow-hidden bg-[#0b0e14] text-slate-100">
      {/* Left Roster Sidebar (desktop always visible; mobile hidden when viewing workspace) */}
      <div
        className={`h-full w-full md:w-80 lg:w-88 shrink-0 ${
          mobileShowWorkspace ? 'hidden md:block' : 'block'
        }`}
      >
        <RosterPanel
          nodes={nodes}
          sessions={sessions}
          selectedSessionId={selectedSessionId}
          wsConnected={wsConnected}
          onSelectSession={handleSelectSession}
          onOpenCreate={() => setShowCreateModal(true)}
          onOpenNodes={() => setShowNodesModal(true)}
          onAdoptSession={(s) => void handleAdoptSession(s)}
        />
      </div>

      {/* Main Workspace */}
      <main
        className={`flex min-w-0 flex-1 flex-col ${
          mobileShowWorkspace ? 'flex' : 'hidden md:flex'
        }`}
      >
        {selectedSession ? (
          <>
            {/* Session Workspace Header */}
            <header className="flex items-center justify-between gap-2 border-b border-slate-800/80 bg-[#0d111a] px-3 py-2.5">
              <div className="flex min-w-0 items-center gap-2">
                <button
                  type="button"
                  onClick={() => setMobileShowWorkspace(false)}
                  className="rounded-lg p-1 text-slate-400 hover:bg-slate-800 hover:text-white md:hidden"
                >
                  <ChevronLeft className="h-5 w-5" />
                </button>
                <div className="min-w-0">
                  <div className="flex items-center gap-2">
                    <h2 className="truncate text-sm font-semibold text-slate-100">
                      {getDisplayTitle(selectedSession)}
                    </h2>
                    <AgentBadge kind={selectedSession.agentKind} />
                    <StatusPill status={selectedSession.status} />
                  </div>
                  <div className="truncate font-mono text-[11px] text-slate-500">
                    {selectedSession.nodeId} · tmux:{selectedSession.tmuxName} ·{' '}
                    {selectedSession.cwd}
                  </div>
                </div>
              </div>

              <div className="flex shrink-0 items-center gap-1.5">
                <div className="hidden sm:flex items-center rounded-lg border border-slate-800 bg-[#090c12] p-0.5">
                  {(
                    [
                      ['chat', t('tabs.chat'), MessageSquare],
                      ['terminal', t('tabs.terminal'), TerminalIcon],
                      ['review', t('tabs.review'), FolderGit2],
                    ] as const
                  ).map(([tab, label, Icon]) => (
                    <button
                      key={tab}
                      type="button"
                      onClick={() => setActiveTab(tab)}
                      data-testid={`tab-${tab}`}
                      className={`inline-flex items-center gap-1.5 rounded-md px-2.5 py-1 text-xs font-medium transition ${
                        activeTab === tab
                          ? 'bg-sky-500/20 text-sky-300'
                          : 'text-slate-400 hover:text-slate-200'
                      }`}
                    >
                      <Icon className="h-3.5 w-3.5" />
                      <span>{label}</span>
                    </button>
                  ))}
                </div>

                <div className="hidden sm:flex">
                  <PreferencesBar compact />
                </div>

                <button
                  type="button"
                  onClick={() => setShowMobileQrModal(true)}
                  title={t('mobile.buttonTitle')}
                  data-testid="open-mobile-qr"
                  className="hidden sm:inline-flex items-center gap-1 whitespace-nowrap rounded-lg border border-slate-800 bg-[#121722] px-2 py-1 text-[11px] font-medium text-slate-300 transition hover:border-sky-500/40 hover:text-sky-300"
                >
                  <QrCode className="h-3.5 w-3.5 shrink-0 text-sky-400" />
                  <span className="hidden lg:inline">{t('mobile.button')}</span>
                </button>

                <button
                  type="button"
                  onClick={() => void handleKillSession()}
                  title={t('app.killSession')}
                  className="rounded-lg border border-slate-800 p-1.5 text-slate-400 hover:border-rose-500/40 hover:bg-rose-500/10 hover:text-rose-300"
                >
                  <Trash2 className="h-4 w-4" />
                </button>
                <button
                  type="button"
                  onClick={() => void apiClient.logout().then(() => setUser(null))}
                  title={t('app.signOut')}
                  className="rounded-lg border border-slate-800 p-1.5 text-slate-400 hover:bg-slate-800 hover:text-white"
                >
                  <LogOut className="h-4 w-4" />
                </button>
              </div>
            </header>

            {/* Tab Content */}
            <div className="relative flex-1 min-h-0">
              <div className={activeTab === 'chat' ? 'h-full' : 'hidden'}>
                <ChatConsole
                  session={selectedSession}
                  items={timelineBySession[selectedSession.id] ?? []}
                  draftPrefill={draftPrefill}
                  onConsumePrefill={() => setDraftPrefill(undefined)}
                  onSendInput={handleSendInput}
                  onSendAction={handleSendAction}
                />
              </div>
              <div className={activeTab === 'terminal' ? 'h-full' : 'hidden'}>
                <WebTerminal sessionId={selectedSession.id} active={activeTab === 'terminal'} />
              </div>
              <div className={activeTab === 'review' ? 'h-full' : 'hidden'}>
                <ReviewPanel
                  sessionId={selectedSession.id}
                  nodeId={selectedSession.nodeId}
                  active={activeTab === 'review'}
                  onSendReviewToChat={handleSendReviewToChat}
                />
              </div>
            </div>

            {/* Mobile Bottom Navigation */}
            <nav className="flex sm:hidden items-center justify-around border-t border-slate-800 bg-[#0d111a] py-1.5">
              {(
                [
                  ['chat', t('tabs.chat'), MessageSquare],
                  ['terminal', t('tabs.terminal'), TerminalIcon],
                  ['review', t('tabs.reviewShort'), FolderGit2],
                ] as const
              ).map(([tab, label, Icon]) => (
                <button
                  key={tab}
                  type="button"
                  onClick={() => setActiveTab(tab)}
                  className={`flex flex-col items-center gap-0.5 px-4 py-1 text-[11px] font-medium ${
                    activeTab === tab ? 'text-sky-400' : 'text-slate-400'
                  }`}
                >
                  <Icon className="h-4 w-4" />
                  <span>{label}</span>
                </button>
              ))}
            </nav>
          </>
        ) : (
          <div className="flex h-full flex-col">
            <div className="flex items-center justify-end gap-2 border-b border-slate-800/80 bg-[#0d111a] px-4 py-2.5">
              <button
                type="button"
                onClick={() => setShowMobileQrModal(true)}
                title={t('mobile.buttonTitle')}
                data-testid="open-mobile-qr"
                className="inline-flex items-center gap-1.5 rounded-lg border border-slate-800 bg-[#121722] px-2.5 py-1 text-xs font-medium text-slate-300 transition hover:border-sky-500/40 hover:text-sky-300"
              >
                <QrCode className="h-3.5 w-3.5 text-sky-400" />
                <span>{t('mobile.button')}</span>
              </button>
              <PreferencesBar />
              <button
                type="button"
                onClick={() => void apiClient.logout().then(() => setUser(null))}
                className="inline-flex items-center gap-1.5 rounded-lg border border-slate-800 px-2.5 py-1 text-xs text-slate-400 hover:bg-slate-800 hover:text-white"
              >
                <LogOut className="h-3.5 w-3.5" />
                <span>
                  {t('app.signOut')} ({user.username})
                </span>
              </button>
            </div>
            <div className="flex flex-1 flex-col items-center justify-center p-8 text-center">
              <h2 className="text-lg font-semibold text-slate-200">{t('app.emptyTitle')}</h2>
              <p className="mt-2 max-w-md text-xs leading-relaxed text-slate-400">
                {t('app.emptyBodyPrefix')} <code className="text-sky-300">tmux</code>{' '}
                {t('app.emptyBodySuffix')}
              </p>
              <button
                type="button"
                onClick={() => setShowCreateModal(true)}
                className="mt-5 rounded-xl bg-sky-500 px-4 py-2 text-xs font-semibold text-slate-950 hover:bg-sky-400"
              >
                {t('app.launchNew')}
              </button>
            </div>
          </div>
        )}
      </main>

      {showCreateModal && (
        <CreateSessionModal
          nodes={nodes}
          onClose={() => setShowCreateModal(false)}
          onCreate={handleCreateSession}
        />
      )}

      {showNodesModal && (
        <NodesModal
          nodes={nodes}
          onClose={() => setShowNodesModal(false)}
          onPairNode={async (name) => {
            const paired = await apiClient.pairNode(name);
            await loadInitialData();
            return paired;
          }}
          onDeleteNode={async (nodeId) => {
            await apiClient.deleteNode(nodeId);
            await loadInitialData();
          }}
        />
      )}

      {showMobileQrModal && (
        <MobileQrModal
          selectedSessionId={selectedSessionId}
          onClose={() => setShowMobileQrModal(false)}
        />
      )}
    </div>
  );
}
