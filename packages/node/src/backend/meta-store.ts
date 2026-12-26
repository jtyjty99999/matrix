import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { AgentKind } from '@agent-hub/shared';

export interface BackendUnitMeta {
  readonly managed: boolean;
  readonly agentKind?: AgentKind;
  readonly hubSessionId?: string;
  readonly recordId?: string;
  readonly createdAtMs?: number;
  readonly updatedAt: number;
}

const VALID_AGENT_KINDS = new Set<string>(['claude', 'dsh', 'codex', 'generic', 'daemon']);
const DEFAULT_META_PATH = path.join(os.homedir(), '.agent-hub', 'rex-meta.json');

/**
 * Atomic JSON sidecar store for backends (like Rex) that do not expose
 * arbitrary per-window custom options like tmux `@agent_hub_*`.
 * Stores ONLY non-secret routing hints (managed flag, agent kind, record ID).
 */
export class NodeBackendMetaStore {
  private readonly filePath: string;
  private entries: Record<string, BackendUnitMeta>;

  public constructor(filePath: string = DEFAULT_META_PATH) {
    this.filePath = filePath;
    this.entries = this.loadFromDisk();
  }

  public get(unitId: string): BackendUnitMeta | null {
    return this.entries[unitId] ?? null;
  }

  public upsert(
    unitId: string,
    patch: Omit<Partial<BackendUnitMeta>, 'updatedAt'>,
    now = Date.now(),
  ): BackendUnitMeta {
    const prev = this.entries[unitId];
    const next: BackendUnitMeta = {
      managed: patch.managed ?? prev?.managed ?? false,
      agentKind: patch.agentKind ?? prev?.agentKind,
      hubSessionId: patch.hubSessionId ?? prev?.hubSessionId,
      recordId: patch.recordId ?? prev?.recordId,
      createdAtMs: patch.createdAtMs ?? prev?.createdAtMs,
      updatedAt: now,
    };
    this.entries = { ...this.entries, [unitId]: next };
    this.saveToDisk();
    return next;
  }

  public delete(unitId: string): void {
    if (!(unitId in this.entries)) {
      return;
    }
    const next = { ...this.entries };
    delete next[unitId];
    this.entries = next;
    this.saveToDisk();
  }

  public prune(activeIds: ReadonlySet<string>): void {
    let changed = false;
    const next: Record<string, BackendUnitMeta> = {};
    for (const [id, meta] of Object.entries(this.entries)) {
      if (activeIds.has(id)) {
        next[id] = meta;
      } else {
        changed = true;
      }
    }
    if (changed) {
      this.entries = next;
      this.saveToDisk();
    }
  }

  private loadFromDisk(): Record<string, BackendUnitMeta> {
    try {
      if (!fs.existsSync(this.filePath)) {
        return {};
      }
      const raw = JSON.parse(fs.readFileSync(this.filePath, 'utf8')) as unknown;
      if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) {
        return {};
      }
      const result: Record<string, BackendUnitMeta> = {};
      for (const [id, value] of Object.entries(raw as Record<string, unknown>)) {
        if (typeof value !== 'object' || value === null || Array.isArray(value)) {
          continue;
        }
        const rec = value as Record<string, unknown>;
        const kind =
          typeof rec['agentKind'] === 'string' && VALID_AGENT_KINDS.has(rec['agentKind'])
            ? (rec['agentKind'] as AgentKind)
            : undefined;
        result[id] = {
          managed: rec['managed'] === true,
          agentKind: kind,
          hubSessionId: typeof rec['hubSessionId'] === 'string' ? rec['hubSessionId'] : undefined,
          recordId: typeof rec['recordId'] === 'string' ? rec['recordId'] : undefined,
          createdAtMs: typeof rec['createdAtMs'] === 'number' ? rec['createdAtMs'] : undefined,
          updatedAt: typeof rec['updatedAt'] === 'number' ? rec['updatedAt'] : 0,
        };
      }
      return result;
    } catch {
      return {};
    }
  }

  private saveToDisk(): void {
    try {
      const dir = path.dirname(this.filePath);
      fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
      const tmp = `${this.filePath}.tmp.${process.pid}`;
      fs.writeFileSync(tmp, JSON.stringify(this.entries, null, 2), { mode: 0o600 });
      fs.renameSync(tmp, this.filePath);
    } catch {
      // Best-effort persistence; Hub Ledger still provides fallback binding
    }
  }
}
