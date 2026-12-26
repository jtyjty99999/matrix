export type ErrorCode =
  | 'BAD_REQUEST'
  | 'UNAUTHORIZED'
  | 'FORBIDDEN'
  | 'NOT_FOUND'
  | 'CONFLICT'
  | 'RATE_LIMITED'
  | 'NODE_OFFLINE'
  | 'RPC_TIMEOUT'
  | 'PATH_TRAVERSAL'
  | 'PORT_NOT_ALLOWED'
  | 'TMUX_ERROR'
  | 'REX_ERROR'
  | 'INTERNAL_ERROR';

export class AppError extends Error {
  public readonly code: ErrorCode;
  public readonly statusCode: number;
  public readonly details?: unknown;

  public constructor(
    code: ErrorCode,
    message: string,
    statusCode = statusForErrorCode(code),
    details?: unknown,
  ) {
    super(message);
    this.name = 'AppError';
    this.code = code;
    this.statusCode = statusCode;
    this.details = details;
  }
}

export function statusForErrorCode(code: ErrorCode): number {
  switch (code) {
    case 'BAD_REQUEST':
      return 400;
    case 'UNAUTHORIZED':
      return 401;
    case 'FORBIDDEN':
    case 'PATH_TRAVERSAL':
    case 'PORT_NOT_ALLOWED':
      return 403;
    case 'NOT_FOUND':
      return 404;
    case 'CONFLICT':
      return 409;
    case 'RATE_LIMITED':
      return 429;
    case 'NODE_OFFLINE':
      return 503;
    case 'RPC_TIMEOUT':
      return 504;
    case 'TMUX_ERROR':
    case 'REX_ERROR':
    case 'INTERNAL_ERROR':
      return 500;
  }
}

export function toErrorMessage(error: unknown): string {
  if (error instanceof Error) {
    return error.message;
  }
  return typeof error === 'string' ? error : 'Unknown error';
}
