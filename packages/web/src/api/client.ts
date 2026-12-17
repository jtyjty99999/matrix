import type {
  AgentKind,
  BatchRestoreInput,
  BrowserServerEvent,
  CreateSessionInput,
  DirBrowseResult,
  DiscoveredPort,
  FileContent,
  FileEntry,
  GitDiffResult,
  GitStatusResult,
  NodeSummary,
  RestoreRecordInput,
  RestoreRecordResult,
  SessionAction,
  SessionSummary,
  TerminalRecord,
  TerminalRecordLifecycle,
  TimelineItem,
  UpdateSessionInput,
  UpdateTerminalRecordInput,
} from '@agent-hub/shared';

export interface ListRecordsFilter {
  readonly nodeId?: string;
  readonly lifecycle?: TerminalRecordLifecycle;
  readonly group?: string;
  readonly pinned?: boolean;
  readonly q?: string;
}

interface ApiEnvelope<T> {
  readonly success: boolean;
  readonly data?: T;
  readonly error?: string;
  readonly code?: string;
}

export interface AuthUser {
  readonly id: string;
  readonly username: string;
  readonly role: 'admin';
  readonly createdAt: number;
}

export interface AuthMeResponse {
  readonly user: AuthUser;
  readonly csrfToken: string;
}

export interface MobileAccessCandidate {
  readonly url: string;
  readonly label: string;
  readonly kind: 'public' | 'lan' | 'tailscale' | 'other';
  readonly reachable: boolean;
}

export interface MobileAccessInfo {
  readonly listenHost: string;
  readonly listenPort: number;
  readonly isLoopbackOnly: boolean;
  readonly currentOrigin: string;
  readonly isCurrentOriginReachable: boolean;
  readonly candidates: readonly MobileAccessCandidate[];
  readonly recommendedUrl: string;
}

export interface MobileLoginTokenResponse {
  readonly token: string;
  readonly expiresAt: number;
  readonly ttlSeconds: number;
}

export class ApiClient {
  private csrfToken = '';

  public setCsrfToken(token: string): void {
    this.csrfToken = token;
  }

  public async login(username: string, password: string): Promise<AuthMeResponse> {
    const data = await this.request<AuthMeResponse>('POST', '/api/auth/login', {
      username,
      password,
    });
    this.csrfToken = data.csrfToken;
    return data;
  }

  public async logout(): Promise<void> {
    await this.request('POST', '/api/auth/logout', {});
    this.csrfToken = '';
  }

  public async me(): Promise<AuthMeResponse | null> {
    try {
      const data = await this.request<AuthMeResponse>('GET', '/api/auth/me');
      this.csrfToken = data.csrfToken;
      return data;
    } catch {
      return null;
    }
  }

  public async issueWsTicket(purpose: 'events' | 'terminal'): Promise<string> {
    const data = await this.request<{ ticket: string }>('POST', '/api/auth/ws-ticket', { purpose });
    return data.ticket;
  }

  public async getMobileAccessInfo(): Promise<MobileAccessInfo> {
    return this.request<MobileAccessInfo>('GET', '/api/access/mobile-info');
  }

  public async issueMobileLoginToken(): Promise<MobileLoginTokenResponse> {
    return this.request<MobileLoginTokenResponse>('POST', '/api/auth/mobile-token', {});
  }

  public async mobileLogin(token: string): Promise<AuthMeResponse> {
    const data = await this.request<AuthMeResponse>('POST', '/api/auth/mobile-login', { token });
    this.csrfToken = data.csrfToken;
    return data;
  }

  public async listNodes(): Promise<NodeSummary[]> {
    return this.request<NodeSummary[]>('GET', '/api/nodes');
  }

  public async pairNode(name: string): Promise<{ node: NodeSummary; token: string }> {
    return this.request<{ node: NodeSummary; token: string }>('POST', '/api/nodes', { name });
  }

  public async rotateNodeToken(nodeId: string): Promise<{ node: NodeSummary; token: string }> {
    return this.request<{ node: NodeSummary; token: string }>(
      'POST',
      `/api/nodes/${encodeURIComponent(nodeId)}/rotate-token`,
      {},
    );
  }

  public async deleteNode(nodeId: string): Promise<void> {
    await this.request('DELETE', `/api/nodes/${encodeURIComponent(nodeId)}`);
  }

  public async listNodePorts(nodeId: string): Promise<DiscoveredPort[]> {
    return this.request<DiscoveredPort[]>(
      'GET',
      `/api/nodes/${encodeURIComponent(nodeId)}/ports`,
    );
  }

  public async allowNodePort(nodeId: string, port: number): Promise<void> {
    await this.request('POST', `/api/nodes/${encodeURIComponent(nodeId)}/ports/allow`, { port });
  }

  public async listSessions(nodeId?: string): Promise<SessionSummary[]> {
    const query = nodeId ? `?nodeId=${encodeURIComponent(nodeId)}` : '';
    return this.request<SessionSummary[]>('GET', `/api/sessions${query}`);
  }

  public async createSession(
    nodeId: string,
    input: CreateSessionInput,
  ): Promise<SessionSummary | null> {
    return this.request<SessionSummary | null>(
      'POST',
      `/api/nodes/${encodeURIComponent(nodeId)}/sessions`,
      input,
    );
  }

  public async adoptSession(
    nodeId: string,
    tmuxSessionId: string,
    agentKind?: AgentKind,
    displayName?: string,
  ): Promise<SessionSummary | null> {
    return this.request<SessionSummary | null>(
      'POST',
      `/api/nodes/${encodeURIComponent(nodeId)}/sessions/adopt`,
      { tmuxSessionId, agentKind, displayName },
    );
  }

  public async updateSession(
    sessionId: string,
    patch: UpdateSessionInput,
  ): Promise<SessionSummary> {
    return this.request<SessionSummary>(
      'PATCH',
      `/api/sessions/${encodeURIComponent(sessionId)}`,
      patch,
    );
  }

  public async killSession(sessionId: string): Promise<void> {
    await this.request('DELETE', `/api/sessions/${encodeURIComponent(sessionId)}`);
  }

  public async listRecords(filter: ListRecordsFilter = {}): Promise<TerminalRecord[]> {
    const params = new URLSearchParams();
    if (filter.nodeId) {
      params.set('nodeId', filter.nodeId);
    }
    if (filter.lifecycle) {
      params.set('lifecycle', filter.lifecycle);
    }
    if (filter.group) {
      params.set('group', filter.group);
    }
    if (filter.pinned !== undefined) {
      params.set('pinned', String(filter.pinned));
    }
    if (filter.q && filter.q.trim().length > 0) {
      params.set('q', filter.q.trim());
    }
    const qs = params.toString();
    return this.request<TerminalRecord[]>('GET', `/api/records${qs ? `?${qs}` : ''}`);
  }

  public async getRecord(recordId: string): Promise<TerminalRecord> {
    return this.request<TerminalRecord>('GET', `/api/records/${encodeURIComponent(recordId)}`);
  }

  public async updateRecord(
    recordId: string,
    patch: UpdateTerminalRecordInput,
  ): Promise<TerminalRecord> {
    return this.request<TerminalRecord>(
      'PATCH',
      `/api/records/${encodeURIComponent(recordId)}`,
      patch,
    );
  }

  public async deleteRecord(recordId: string): Promise<void> {
    await this.request('DELETE', `/api/records/${encodeURIComponent(recordId)}`);
  }

  public async restoreRecord(
    recordId: string,
    input: RestoreRecordInput,
  ): Promise<RestoreRecordResult> {
    return this.request<RestoreRecordResult>(
      'POST',
      `/api/records/${encodeURIComponent(recordId)}/restore`,
      input,
    );
  }

  public async restoreRecordsBatch(input: BatchRestoreInput): Promise<RestoreRecordResult[]> {
    return this.request<RestoreRecordResult[]>('POST', '/api/records/restore-batch', input);
  }

  public async getTimeline(
    sessionId: string,
    limit = 200,
  ): Promise<{ items: TimelineItem[]; hasMore: boolean }> {
    return this.request<{ items: TimelineItem[]; hasMore: boolean }>(
      'GET',
      `/api/sessions/${encodeURIComponent(sessionId)}/timeline?limit=${limit}`,
    );
  }

  public async sendInput(sessionId: string, text: string, submit = true): Promise<void> {
    await this.request('POST', `/api/sessions/${encodeURIComponent(sessionId)}/input`, {
      text,
      submit,
    });
  }

  public async sendAction(sessionId: string, action: SessionAction): Promise<void> {
    await this.request('POST', `/api/sessions/${encodeURIComponent(sessionId)}/actions`, action);
  }

  public async listNodeDirectories(nodeId: string, dirPath?: string): Promise<DirBrowseResult> {
    const params = new URLSearchParams();
    if (dirPath && dirPath.trim()) {
      params.set('path', dirPath.trim());
    }
    const qs = params.toString();
    return this.request<DirBrowseResult>(
      'GET',
      `/api/nodes/${encodeURIComponent(nodeId)}/fs/dirs${qs ? `?${qs}` : ''}`,
    );
  }

  public async getFileTree(sessionId: string, relPath = '.'): Promise<FileEntry[]> {
    return this.request<FileEntry[]>(
      'GET',
      `/api/sessions/${encodeURIComponent(sessionId)}/files/tree?path=${encodeURIComponent(relPath)}`,
    );
  }

  public async readFile(sessionId: string, relPath: string): Promise<FileContent> {
    return this.request<FileContent>(
      'GET',
      `/api/sessions/${encodeURIComponent(sessionId)}/files/content?path=${encodeURIComponent(relPath)}`,
    );
  }

  public async getGitStatus(sessionId: string): Promise<GitStatusResult> {
    return this.request<GitStatusResult>(
      'GET',
      `/api/sessions/${encodeURIComponent(sessionId)}/git/status`,
    );
  }

  public async getGitDiff(
    sessionId: string,
    options: { path?: string; mode?: 'unstaged' | 'staged' | 'untracked' } = {},
  ): Promise<GitDiffResult> {
    const params = new URLSearchParams();
    if (options.path) {
      params.set('path', options.path);
    }
    if (options.mode) {
      params.set('mode', options.mode);
    }
    const qs = params.toString();
    return this.request<GitDiffResult>(
      'GET',
      `/api/sessions/${encodeURIComponent(sessionId)}/git/diff${qs ? `?${qs}` : ''}`,
    );
  }

  private async request<T>(method: string, url: string, body?: unknown): Promise<T> {
    const headers: Record<string, string> = {};
    if (body !== undefined) {
      headers['content-type'] = 'application/json';
    }
    if (method !== 'GET' && method !== 'HEAD' && this.csrfToken) {
      headers['x-csrf-token'] = this.csrfToken;
    }

    const res = await fetch(url, {
      method,
      credentials: 'same-origin',
      headers,
      body: body !== undefined ? JSON.stringify(body) : undefined,
    });

    const json = (await res.json().catch(() => ({
      success: false,
      error: `HTTP ${res.status}`,
    }))) as ApiEnvelope<T>;

    if (!res.ok || !json.success) {
      throw new Error(json.error ?? `Request failed (${res.status})`);
    }
    return json.data as T;
  }
}

export function buildWsUrl(pathname: string): string {
  const proto = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
  return `${proto}//${window.location.host}${pathname}`;
}

export class EventsWsClient {
  private readonly api: ApiClient;
  private readonly onEvent: (event: BrowserServerEvent) => void;
  private readonly onStateChange?: (connected: boolean) => void;
  private ws: WebSocket | null = null;
  private stopped = false;
  private reconnectTimer: number | null = null;
  private attempt = 0;
  private subscribedSessionId: string | null = null;

  public constructor(
    api: ApiClient,
    onEvent: (event: BrowserServerEvent) => void,
    onStateChange?: (connected: boolean) => void,
  ) {
    this.api = api;
    this.onEvent = onEvent;
    this.onStateChange = onStateChange;
  }

  public start(): void {
    this.stopped = false;
    void this.connect();
  }

  public stop(): void {
    this.stopped = true;
    if (this.reconnectTimer !== null) {
      window.clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    this.ws?.close();
    this.ws = null;
  }

  public subscribeSession(sessionId: string | null): void {
    if (this.subscribedSessionId && this.ws?.readyState === WebSocket.OPEN) {
      this.ws.send(JSON.stringify({ type: 'unsubscribe', sessionId: this.subscribedSessionId }));
    }
    this.subscribedSessionId = sessionId;
    if (sessionId && this.ws?.readyState === WebSocket.OPEN) {
      this.ws.send(JSON.stringify({ type: 'subscribe', sessionId }));
    }
  }

  private async connect(): Promise<void> {
    if (this.stopped) {
      return;
    }
    try {
      const ticket = await this.api.issueWsTicket('events');
      if (this.stopped) {
        return;
      }
      const ws = new WebSocket(buildWsUrl(`/ws/events?ticket=${encodeURIComponent(ticket)}`));
      this.ws = ws;

      ws.addEventListener('open', () => {
        this.attempt = 0;
        this.onStateChange?.(true);
        if (this.subscribedSessionId) {
          ws.send(JSON.stringify({ type: 'subscribe', sessionId: this.subscribedSessionId }));
        }
      });

      ws.addEventListener('message', (ev) => {
        if (typeof ev.data !== 'string') {
          return;
        }
        try {
          const parsed = JSON.parse(ev.data) as BrowserServerEvent;
          this.onEvent(parsed);
        } catch {
          // Ignore malformed server frame
        }
      });

      ws.addEventListener('close', () => {
        this.onStateChange?.(false);
        this.ws = null;
        this.scheduleReconnect();
      });

      ws.addEventListener('error', () => {
        ws.close();
      });
    } catch {
      this.onStateChange?.(false);
      this.scheduleReconnect();
    }
  }

  private scheduleReconnect(): void {
    if (this.stopped || this.reconnectTimer !== null) {
      return;
    }
    const delay = Math.min(15_000, 1000 * 2 ** Math.min(this.attempt, 4));
    this.attempt += 1;
    this.reconnectTimer = window.setTimeout(() => {
      this.reconnectTimer = null;
      void this.connect();
    }, delay);
  }
}

export const apiClient = new ApiClient();
