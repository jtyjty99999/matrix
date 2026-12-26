import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ChevronLeft,
  FolderGit2,
  History,
  LogOut,
  MessageSquare,
  Pencil,
  QrCode,
  Terminal as TerminalIcon,
  Trash2,
} from 'lucide-react';
import {
  type BatchRestoreInput,
  type BrowserServerEvent,
  type CreateSessionInput,
  type NodeSummary,
  type RestoreRecordInput,
  type RestoreRecordResult,
  type SessionAction,
  type SessionSummary,
  type TerminalRecord,
  type TimelineItem,
  type UpdateTerminalRecordInput,
} from '@agent-hub/shared';
import { apiClient, EventsWsClient, type AuthUser } from './api/client.js';
import { ChatConsole } from './components/chat/ChatConsole.js';
import { MobileQrModal } from './components/common/MobileQrModal.js';
import { PreferencesBar } from './components/common/PreferencesBar.js';
import { AgentBadge, StatusPill } from './components/common/StatusPill.js';
import { RecoveryModal } from './components/recovery/RecoveryModal.js';
import { ReviewPanel } from './components/review/ReviewPanel.js';
import {
  CreateSessionModal,
  type CreateSessionInitialValues,
} from './components/roster/CreateSessionModal.js';
import { NodesModal } from './components/roster/NodesModal.js';
import { RecordMetaModal } from './components/roster/RecordMetaModal.js';
import { RosterPanel } from './components/roster/RosterPanel.js';
import { WebTerminal } from './components/terminal/WebTerminal.js';
import { useNativeShell } from './native/useNativeShell.js';
import { LoginPage } from './pages/LoginPage.js';
import { usePreferences } from './preferences/context.js';
import { getDisplayTitle } from './utils/format.js';
import {
  createOptimisticUserMessage,
  mergeTimelineWithOptimistic,
} from './utils/optimistic-timeline.js';

type WorkspaceTab = 'chat' | 'terminal' | 'review';

export function App() {
  const { t, theme, themeMeta } = usePreferences();
  const [authChecked, setAuthChecked] = useState(false);
  const [user, setUser] = useState<AuthUser | null>(null);
  const [nodes, setNodes] = useState<NodeSummary[]>([]);
  const [sessions, setSessions] = useState<SessionSummary[]>([]);
  const [records, setRecords] = useState<TerminalRecord[]>([]);
  const [selectedSessionId, setSelectedSessionId] = useState<string | null>(null);
  const [activeTab, setActiveTab] = useState<WorkspaceTab>('chat');
  const [timelineBySession, setTimelineBySession] = useState<Record<string, TimelineItem[]>>({});
  const [timelineLoading, setTimelineLoading] = useState(false);
  const [timelineError, setTimelineError] = useState<string | null>(null);
  const [timelineReloadSeq, setTimelineReloadSeq] = useState(0);
  const [wsConnected, setWsConnected] = useState(false);
  const [showCreateModal, setShowCreateModal] = useState(false);
  const [createInitialValues, setCreateInitialValues] =
    useState<CreateSessionInitialValues | null>(null);
  const [showNodesModal, setShowNodesModal] = useState(false);
  const [showMobileQrModal, setShowMobileQrModal] = useState(false);
  const [showRecoveryModal, setShowRecoveryModal] = useState(false);
  const [editingRecord, setEditingRecord] = useState<TerminalRecord | null>(null);
  const [mobileLoginFailed, setMobileLoginFailed] = useState(false);
  const [draftPrefill, setDraftPrefill] = useState<string | undefined>(undefined);
  const [mobileShowWorkspace, setMobileShowWorkspace] = useState(false);

  const wsRef = useRef<EventsWsClient | null>(null);

  const handleNativeBack = useCallback((): boolean => {
    if (editingRecord) {
      setEditingRecord(null);
      return true;
    }
    if (showMobileQrModal) {
      setShowMobileQrModal(false);
      return true;
    }
    if (showRecoveryModal) {
      setShowRecoveryModal(false);
      return true;
    }
    if (showNodesModal) {
      setShowNodesModal(false);
      return true;
    }
    if (showCreateModal) {
      setShowCreateModal(false);
      setCreateInitialValues(null);
      return true;
    }
    if (mobileShowWorkspace) {
      setMobileShowWorkspace(false);
      return true;
    }
    return false;
  }, [
    editingRecord,
    showMobileQrModal,
    showRecoveryModal,
    showNodesModal,
    showCreateModal,
    mobileShowWorkspace,
  ]);

  useNativeShell({
    onBack: handleNativeBack,
    theme,
    backgroundColor: themeMeta.bgPreview,
  });

  const refreshRecords = useCallback(async () => {
    try {
      const list = await apiClient.listRecords();
      setRecords(list);
    } catch {
      // Non-fatal if temporarily disconnected
    }
  }, []);

  const loadInitialData = useCallback(async () => {
    const [nodeList, sessionList, recordList] = await Promise.all([
      apiClient.listNodes(),
      apiClient.listSessions(),
      apiClient.listRecords().catch(() => [] as TerminalRecord[]),
    ]);
    setNodes(nodeList);
    setSessions(sessionList);
    setRecords(recordList);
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

  const handleServerEvent = useCallback(
    (event: BrowserServerEvent) => {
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
            [event.sessionId]: mergeTimelineWithOptimistic(
              prev[event.sessionId] ?? [],
              event.items,
            ),
          }));
          break;
        case 'records.updated':
          void refreshRecords();
          break;
        default:
          break;
      }
    },
    [refreshRecords],
  );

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
      setTimelineLoading(false);
      setTimelineError(null);
      return;
    }
    let cancelled = false;
    setTimelineLoading(true);
    setTimelineError(null);
    void apiClient
      .getTimeline(selectedSessionId)
      .then((res) => {
        if (!cancelled) {
          setTimelineBySession((prev) => ({
            ...prev,
            [selectedSessionId]: mergeTimelineWithOptimistic(
              prev[selectedSessionId] ?? [],
              res.items,
              true,
            ),
          }));
          setTimelineLoading(false);
        }
      })
      .catch((err: unknown) => {
        if (!cancelled) {
          setTimelineLoading(false);
          setTimelineError(err instanceof Error ? err.message : 'Unable to reach node');
        }
      });
    return () => {
      cancelled = true;
    };
  }, [selectedSessionId, timelineReloadSeq]);

  const selectedSession = useMemo(
    () => sessions.find((s) => s.id === selectedSessionId) ?? null,
    [sessions, selectedSessionId],
  );

  const recoverableRecords = useMemo(
    () =>
      records.filter((r) => r.lifecycle === 'recoverable' || r.lifecycle === 'disconnected'),
    [records],
  );

  const existingGroups = useMemo(() => {
    const set = new Set<string>();
    for (const r of records) {
      if (r.groupName) {
        set.add(r.groupName);
      }
    }
    return [...set].sort();
  }, [records]);

  const recoverableGroupSummary = useMemo(() => {
    const map = new Map<string, number>();
    for (const r of recoverableRecords) {
      const key = r.groupName || r.tmuxSessionName;
      map.set(key, (map.get(key) ?? 0) + 1);
    }
    return [...map.entries()];
  }, [recoverableRecords]);

  const findRecordForSession = useCallback(
    (session: SessionSummary): TerminalRecord | null =>
      records.find(
        (r) =>
          (session.meta.recordId && r.id === session.meta.recordId) ||
          r.liveSessionId === session.id,
      ) ?? null,
    [records],
  );

  const handleSelectSession = (id: string): void => {
    setSelectedSessionId(id);
    setMobileShowWorkspace(true);
  };

  const handleOpenCreateFresh = (): void => {
    setCreateInitialValues(null);
    setShowCreateModal(true);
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
    const target =
      session.meta.backend === 'rex'
        ? (session.meta.paneId ?? session.tmuxSessionId)
        : session.tmuxSessionId;
    await apiClient.adoptSession(session.nodeId, target, session.agentKind);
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
    const targetSessionId = selectedSession.id;
    await apiClient.sendInput(targetSessionId, text, true);
    const optimistic = createOptimisticUserMessage(text);
    setTimelineBySession((prev) => ({
      ...prev,
      [targetSessionId]: mergeTimelineWithOptimistic(prev[targetSessionId] ?? [], [optimistic]),
    }));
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

  const handleUpdateRecord = async (
    recordId: string,
    patch: UpdateTerminalRecordInput,
  ): Promise<void> => {
    await apiClient.updateRecord(recordId, patch);
    await loadInitialData();
  };

  const handleDeleteRecord = async (recordId: string): Promise<void> => {
    await apiClient.deleteRecord(recordId);
    await refreshRecords();
  };

  const handleRestoreRecord = async (
    recordId: string,
    input: RestoreRecordInput,
  ): Promise<RestoreRecordResult> => {
    const result = await apiClient.restoreRecord(recordId, input);
    await loadInitialData();
    if (result.ok && result.session) {
      setSelectedSessionId(result.session.id);
      setMobileShowWorkspace(true);
    }
    return result;
  };

  const handleRestoreBatch = async (
    input: BatchRestoreInput,
  ): Promise<RestoreRecordResult[]> => {
    const results = await apiClient.restoreRecordsBatch(input);
    await loadInitialData();
    const firstOk = results.find((r) => r.ok && r.session);
    if (firstOk?.session) {
      setSelectedSessionId(firstOk.session.id);
    }
    return results;
  };

  const handleEditBeforeRestore = (record: TerminalRecord): void => {
    setShowRecoveryModal(false);
    setCreateInitialValues({
      nodeId: record.nodeId,
      name: record.tmuxSessionName,
      windowName: record.tmuxWindowName || undefined,
      displayName: record.displayName ?? undefined,
      groupName: record.groupName ?? undefined,
      cwd: record.cwd,
      agentKind: record.agentKind,
      command: record.resumeCommand || record.lastRunningCommand || record.launchCommand || '',
      recordId: record.id,
      attachExistingSession: true,
    });
    setShowCreateModal(true);
  };

  const handleEditSessionMeta = (session: SessionSummary): void => {
    const rec = findRecordForSession(session);
    if (rec) {
      setEditingRecord(rec);
    }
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

  const selectedRecord = selectedSession ? findRecordForSession(selectedSession) : null;

  return (
    <div className="flex h-full w-full overflow-hidden bg-[#0b0e14] text-slate-100">
      {/* Left Roster Sidebar */}
      <div
        className={`h-full w-full shrink-0 md:w-80 lg:w-88 ${
          mobileShowWorkspace ? 'hidden md:block' : 'block'
        }`}
      >
        <RosterPanel
          nodes={nodes}
          sessions={sessions}
          records={records}
          recoverableCount={recoverableRecords.length}
          selectedSessionId={selectedSessionId}
          wsConnected={wsConnected}
          onSelectSession={handleSelectSession}
          onOpenCreate={handleOpenCreateFresh}
          onOpenNodes={() => setShowNodesModal(true)}
          onOpenRecovery={() => setShowRecoveryModal(true)}
          onEditSessionMeta={handleEditSessionMeta}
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
            <header className="flex items-center justify-between gap-2 border-b border-slate-800/80 bg-[#0d111a] px-3 pb-2.5 pt-[calc(0.625rem+env(safe-area-inset-top))]">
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
                    {selectedRecord?.groupName && (
                      <span className="hidden rounded border border-slate-700/80 bg-slate-800/70 px-1.5 py-0.5 text-[10px] text-slate-300 lg:inline">
                        {selectedRecord.groupName}
                      </span>
                    )}
                    {selectedRecord && (
                      <button
                        type="button"
                        onClick={() => setEditingRecord(selectedRecord)}
                        title={t('roster.editMeta')}
                        data-testid="edit-active-record-meta"
                        className="rounded p-1 text-slate-500 hover:bg-slate-800 hover:text-slate-200"
                      >
                        <Pencil className="h-3.5 w-3.5" />
                      </button>
                    )}
                  </div>
                  <div className="truncate font-mono text-[11px] text-slate-500">
                    {selectedSession.nodeId} · {selectedSession.meta.backend ?? 'tmux'}:
                    {selectedSession.tmuxName}
                    {selectedSession.meta.windowName &&
                    selectedSession.meta.windowName !== selectedSession.tmuxName
                      ? `:${selectedSession.meta.windowName}`
                      : ''}{' '}
                    · {selectedSession.cwd}
                  </div>
                </div>
              </div>

              <div className="flex shrink-0 items-center gap-1.5">
                <div className="hidden items-center rounded-lg border border-slate-800 bg-[#090c12] p-0.5 sm:flex">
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
                  className="hidden items-center gap-1 whitespace-nowrap rounded-lg border border-slate-800 bg-[#121722] px-2 py-1 text-[11px] font-medium text-slate-300 transition hover:border-sky-500/40 hover:text-sky-300 sm:inline-flex"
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
            <div className="relative min-h-0 flex-1">
              <div className={activeTab === 'chat' ? 'h-full' : 'hidden'}>
                <ChatConsole
                  session={selectedSession}
                  items={timelineBySession[selectedSession.id] ?? []}
                  loading={timelineLoading}
                  loadError={timelineError}
                  onRetryLoad={() => setTimelineReloadSeq((n) => n + 1)}
                  draftPrefill={draftPrefill}
                  onConsumePrefill={() => setDraftPrefill(undefined)}
                  onSendInput={handleSendInput}
                  onSendAction={handleSendAction}
                />
              </div>
              <div className={activeTab === 'terminal' ? 'h-full' : 'hidden'}>
                <WebTerminal
                  sessionId={selectedSession.id}
                  active={activeTab === 'terminal'}
                  backend={selectedSession.meta.backend}
                  terminalMode={selectedSession.meta.terminalMode}
                  onFocusInApp={
                    selectedSession.meta.backend === 'rex'
                      ? () => void handleSendAction({ kind: 'focus' })
                      : undefined
                  }
                />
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
            <nav className="flex items-center justify-around border-t border-slate-800 bg-[#0d111a] pb-[calc(0.375rem+env(safe-area-inset-bottom))] pt-1.5 sm:hidden">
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
                  data-testid={`mobile-tab-${tab}`}
                  className={`flex flex-1 flex-col items-center gap-0.5 px-2 py-2 text-[11px] font-medium ${
                    activeTab === tab ? 'text-sky-400' : 'text-slate-400'
                  }`}
                >
                  <Icon className="h-5 w-5" />
                  <span>{label}</span>
                </button>
              ))}
            </nav>
          </>
        ) : (
          <div className="flex h-full flex-col">
            <div className="flex items-center justify-end gap-2 border-b border-slate-800/80 bg-[#0d111a] px-4 pb-2.5 pt-[calc(0.625rem+env(safe-area-inset-top))]">
              <button
                type="button"
                onClick={() => setShowRecoveryModal(true)}
                data-testid="empty-open-recovery-btn"
                className="inline-flex items-center gap-1.5 rounded-lg border border-slate-800 bg-[#121722] px-2.5 py-1 text-xs font-medium text-slate-300 transition hover:border-sky-500/40 hover:text-sky-300"
              >
                <History className="h-3.5 w-3.5 text-sky-400" />
                <span>{t('roster.recoveryCenter')}</span>
                {recoverableRecords.length > 0 && (
                  <span className="rounded-full bg-sky-500/20 px-1.5 py-0.2 text-[10px] font-semibold text-sky-300">
                    {recoverableRecords.length}
                  </span>
                )}
              </button>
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
              {recoverableRecords.length > 0 && (
                <div
                  data-testid="post-reboot-recovery-banner"
                  className="mb-8 w-full max-w-lg rounded-2xl border border-sky-500/35 bg-sky-500/10 p-5 text-left shadow-lg"
                >
                  <div className="flex items-center gap-2 text-sm font-semibold text-sky-200">
                    <History className="h-4 w-4 text-sky-400" />
                    <span>
                      {t('recovery.bannerTitle', {
                        count: String(recoverableRecords.length),
                      })}
                    </span>
                  </div>
                  <p className="mt-1.5 text-xs leading-relaxed text-slate-300">
                    {t('recovery.bannerBody')}
                  </p>
                  <div className="mt-3 flex flex-wrap gap-1.5">
                    {recoverableGroupSummary.slice(0, 5).map(([group, count]) => (
                      <span
                        key={group}
                        className="rounded-md border border-sky-400/25 bg-[#0d111a]/80 px-2 py-0.5 text-[11px] text-slate-200"
                      >
                        {group} ({count})
                      </span>
                    ))}
                    {recoverableGroupSummary.length > 5 && (
                      <span className="rounded-md border border-slate-700 px-2 py-0.5 text-[11px] text-slate-400">
                        {t('recovery.moreGroups', {
                          count: String(recoverableGroupSummary.length - 5),
                        })}
                      </span>
                    )}
                  </div>
                  <button
                    type="button"
                    onClick={() => setShowRecoveryModal(true)}
                    data-testid="banner-open-recovery-btn"
                    className="mt-4 inline-flex items-center gap-1.5 rounded-xl bg-sky-500 px-4 py-2 text-xs font-semibold text-slate-950 transition hover:bg-sky-400"
                  >
                    <History className="h-3.5 w-3.5" />
                    <span>{t('recovery.bannerAction')}</span>
                  </button>
                </div>
              )}

              <h2 className="text-lg font-semibold text-slate-200">{t('app.emptyTitle')}</h2>
              <p className="mt-2 max-w-md text-xs leading-relaxed text-slate-400">
                {t('app.emptyBodyPrefix')} <code className="text-sky-300">tmux</code>{' '}
                {t('app.emptyBodySuffix')}
              </p>
              <button
                type="button"
                onClick={handleOpenCreateFresh}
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
          existingGroups={existingGroups}
          initialValues={createInitialValues}
          onClose={() => {
            setShowCreateModal(false);
            setCreateInitialValues(null);
          }}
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
          onRotateNodeToken={async (nodeId) => {
            const rotated = await apiClient.rotateNodeToken(nodeId);
            await loadInitialData();
            return rotated;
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

      {showRecoveryModal && (
        <RecoveryModal
          nodes={nodes}
          records={records}
          onClose={() => setShowRecoveryModal(false)}
          onRestoreRecord={handleRestoreRecord}
          onRestoreBatch={handleRestoreBatch}
          onUpdateRecord={handleUpdateRecord}
          onDeleteRecord={handleDeleteRecord}
          onEditMeta={(rec) => setEditingRecord(rec)}
          onEditBeforeRestore={handleEditBeforeRestore}
        />
      )}

      {editingRecord && (
        <RecordMetaModal
          record={editingRecord}
          existingGroups={existingGroups}
          onClose={() => setEditingRecord(null)}
          onSave={handleUpdateRecord}
        />
      )}
    </div>
  );
}
