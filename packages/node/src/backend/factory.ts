import { applyStatusSignal, type StatusState } from '@agent-hub/shared';
import { PtyManager, type PtyFactory } from '../pty/manager.js';
import { TmuxDriver, type DiscoveredPane } from '../tmux/driver.js';
import { CompositeBackendDriver, CompositeStreamDriver } from './composite.js';
import { RexDriver } from './rex-driver.js';
import { RexTerminalStreamDriver } from './rex-stream.js';
import type { BackendMode, SessionBackendDriver, TerminalStreamDriver } from './types.js';

export interface BackendFactoryOptions {
  readonly backend?: BackendMode;
  readonly socketName?: string;
  readonly rexBin?: string;
  readonly rexServer?: string;
  readonly rexMetaPath?: string;
  readonly backendDriver?: SessionBackendDriver;
  readonly streamDriver?: TerminalStreamDriver;
  readonly ptyFactory?: PtyFactory;
}

export function applyRexNativeProgramState(
  state: StatusState,
  programState: NonNullable<DiscoveredPane['nativeProgramState']>,
  paneId: string,
  now: number,
): StatusState {
  const rexApprovalId = `rex-osc7501-${paneId}`;
  switch (programState) {
    case 'working':
      return state.activeWork && state.pendingApprovalIds.length === 0
        ? state
        : applyStatusSignal(state, { type: 'work_started', ts: now });
    case 'blocked':
      return state.pendingApprovalIds.includes(rexApprovalId)
        ? state
        : applyStatusSignal(state, {
            type: 'approval_requested',
            requestId: rexApprovalId,
            ts: now,
          });
    case 'error':
      return state.fatalError
        ? state
        : applyStatusSignal(state, {
            type: 'error_occurred',
            message: 'Program reported error state',
            ts: now,
          });
    case 'done':
    case 'idle': {
      let next = state;
      if (next.pendingApprovalIds.includes(rexApprovalId)) {
        next = applyStatusSignal(next, {
          type: 'approval_resolved',
          requestId: rexApprovalId,
          ts: now,
        });
      }
      return next.activeWork ? applyStatusSignal(next, { type: 'work_finished', ts: now }) : next;
    }
  }
}

export function createNodeBackend(options: BackendFactoryOptions): {
  readonly backend: SessionBackendDriver;
  readonly streamDriver: TerminalStreamDriver;
} {
  if (options.backendDriver && options.streamDriver) {
    return { backend: options.backendDriver, streamDriver: options.streamDriver };
  }

  const mode: BackendMode = options.backend ?? 'tmux';

  const buildTmux = (): { readonly driver: TmuxDriver; readonly stream: PtyManager } => {
    const driver = new TmuxDriver({ socketName: options.socketName });
    const stream = new PtyManager({
      factory: options.ptyFactory,
      socketArgs: driver.getSocketArgs(),
    });
    return { driver, stream };
  };

  const buildRex = (): {
    readonly driver: RexDriver;
    readonly stream: RexTerminalStreamDriver;
  } => {
    const driver = new RexDriver({
      rexBin: options.rexBin,
      server: options.rexServer,
      metaStorePath: options.rexMetaPath,
    });
    const stream = new RexTerminalStreamDriver(driver);
    return { driver, stream };
  };

  if (mode === 'rex') {
    const { driver, stream } = buildRex();
    return {
      backend: options.backendDriver ?? driver,
      streamDriver: options.streamDriver ?? stream,
    };
  }

  if (mode === 'all' || mode === 'auto') {
    const rex = buildRex();
    const tmux = buildTmux();
    if (rex.driver.getBinaryPath()) {
      return {
        backend:
          options.backendDriver ??
          new CompositeBackendDriver({
            tmux: tmux.driver,
            rex: rex.driver,
            primary: mode === 'all' ? 'rex' : 'tmux',
          }),
        streamDriver:
          options.streamDriver ?? new CompositeStreamDriver(tmux.stream, rex.stream),
      };
    }
    return {
      backend: options.backendDriver ?? tmux.driver,
      streamDriver: options.streamDriver ?? tmux.stream,
    };
  }

  const { driver, stream } = buildTmux();
  return {
    backend: options.backendDriver ?? driver,
    streamDriver: options.streamDriver ?? stream,
  };
}
