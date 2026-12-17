import crypto from 'node:crypto';
import { redactSensitiveText } from '@agent-hub/shared';
import { stripAnsi } from './generic-adapter.js';

export const MAX_CODEX_TOOL_OUTPUT_CHARS = 32_000;
const MAX_SANITIZE_DEPTH = 4;
const MAX_SANITIZE_STRING = 8_000;

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export function asString(value: unknown): string | null {
  return typeof value === 'string' ? value : null;
}

export function asNumber(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
}

export function hashText(value: string, maxLen = 16): string {
  return crypto.createHash('sha1').update(value).digest('hex').slice(0, maxLen);
}

export function sanitizeString(value: string): string {
  const redacted = redactSensitiveText(value);
  return redacted.length > MAX_SANITIZE_STRING
    ? `${redacted.slice(0, MAX_SANITIZE_STRING)}\n... [truncated]`
    : redacted;
}

export function sanitizeUnknown(value: unknown, depth = 0): unknown {
  if (typeof value === 'string') {
    return sanitizeString(value);
  }
  if (value === null || typeof value === 'number' || typeof value === 'boolean') {
    return value;
  }
  if (depth >= MAX_SANITIZE_DEPTH) {
    return '[nested data omitted]';
  }
  if (Array.isArray(value)) {
    return value.slice(0, 100).map((item) => sanitizeUnknown(item, depth + 1));
  }
  if (isRecord(value)) {
    const out: Record<string, unknown> = {};
    let count = 0;
    for (const [key, item] of Object.entries(value)) {
      if (count >= 80) {
        break;
      }
      out[key] = sanitizeUnknown(item, depth + 1);
      count += 1;
    }
    return out;
  }
  return undefined;
}

export function extractMessageText(content: unknown): string {
  if (typeof content === 'string') {
    return content;
  }
  if (!Array.isArray(content)) {
    return '';
  }
  const parts: string[] = [];
  for (const part of content) {
    if (typeof part === 'string') {
      parts.push(part);
      continue;
    }
    if (!isRecord(part)) {
      continue;
    }
    const blockType = asString(part['type']);
    if (blockType === 'input_text' || blockType === 'output_text' || blockType === 'text') {
      const text = asString(part['text']);
      if (text && text.trim().length > 0) {
        parts.push(text);
      }
    }
  }
  return parts.join('\n');
}

export function extractToolCallPayload(
  subType: string,
  payload: Record<string, unknown>,
): { readonly callId: string; readonly name: string; readonly input: unknown } {
  const callId =
    asString(payload['call_id']) ??
    asString(payload['id']) ??
    `call-${hashText(JSON.stringify(payload))}`;
  if (subType === 'local_shell_call') {
    const action = isRecord(payload['action']) ? payload['action'] : null;
    const command = action ? action['command'] : undefined;
    const rendered = Array.isArray(command)
      ? command.map((c) => String(c)).join(' ')
      : typeof command === 'string'
        ? command
        : '';
    return { callId, name: 'local_shell', input: { command: rendered } };
  }
  if (subType === 'custom_tool_call') {
    return {
      callId,
      name: asString(payload['name']) ?? 'apply_patch',
      input: payload['input'] ?? payload['arguments'] ?? null,
    };
  }
  const name = asString(payload['name']) ?? 'tool';
  const rawArgs = payload['arguments'];
  let parsedArgs: unknown = rawArgs ?? payload['input'] ?? null;
  if (typeof rawArgs === 'string') {
    try {
      parsedArgs = JSON.parse(rawArgs) as unknown;
    } catch {
      parsedArgs = rawArgs;
    }
  }
  return { callId, name, input: parsedArgs };
}

export function readExitCode(value: unknown): number | null {
  const direct = asNumber(value);
  if (direct !== null) {
    return direct;
  }
  if (typeof value === 'string' && /^-?\d+$/.test(value.trim())) {
    return Number.parseInt(value.trim(), 10);
  }
  return null;
}

function stripCodexOutputHeader(text: string): string {
  const lines = text.replace(/\r\n/g, '\n').split('\n');
  let start = 0;
  while (start < lines.length && start < 14) {
    const line = (lines[start] ?? '').trim();
    if (
      /^Chunk ID:/i.test(line) ||
      /^Wall time:/i.test(line) ||
      /^Script completed$/i.test(line) ||
      /^Script running with cell ID/i.test(line) ||
      /^Process exited with code/i.test(line) ||
      /^Original token count:/i.test(line) ||
      /^Output:$/i.test(line) ||
      line === ''
    ) {
      start += 1;
      continue;
    }
    break;
  }
  const rest = lines.slice(start).join('\n');
  return rest.trim().length > 0 ? rest : text;
}

function unwrapJsonOutputString(raw: string): {
  readonly text: string;
  readonly exitCode: number | null;
} {
  const trimmed = raw.trim();
  if (!trimmed.startsWith('{')) {
    return { text: raw, exitCode: null };
  }
  try {
    const parsed = JSON.parse(trimmed) as unknown;
    if (isRecord(parsed) && typeof parsed['output'] === 'string') {
      const metadata = isRecord(parsed['metadata']) ? parsed['metadata'] : null;
      return {
        text: parsed['output'],
        exitCode: readExitCode(metadata?.['exit_code'] ?? parsed['exit_code']),
      };
    }
  } catch {
    // Plain text that happens to start with '{'
  }
  return { text: raw, exitCode: null };
}

function extractOutputFromArray(parts: readonly unknown[]): {
  readonly text: string;
  readonly exitCode: number | null;
} {
  const texts: string[] = [];
  let exitCode: number | null = null;
  for (const part of parts) {
    let chunk = '';
    if (typeof part === 'string') {
      chunk = part;
    } else if (isRecord(part)) {
      if (typeof part['text'] === 'string') {
        chunk = part['text'];
      } else if (typeof part['output'] === 'string') {
        chunk = part['output'];
      } else {
        chunk = JSON.stringify(part);
      }
    }
    if (!chunk) {
      continue;
    }
    const unwrapped = unwrapJsonOutputString(chunk);
    if (unwrapped.exitCode !== null) {
      exitCode = unwrapped.exitCode;
    }
    if (unwrapped.text.trim().length > 0) {
      texts.push(unwrapped.text);
    }
  }
  return { text: texts.join('\n'), exitCode };
}

export function extractToolOutput(output: unknown): {
  readonly text: string;
  readonly exitCode: number | null;
} {
  let rawText = '';
  let exitCode: number | null = null;

  if (typeof output === 'string') {
    const unwrapped = unwrapJsonOutputString(output);
    rawText = unwrapped.text;
    exitCode = unwrapped.exitCode;
  } else if (isRecord(output)) {
    rawText =
      typeof output['output'] === 'string' ? output['output'] : JSON.stringify(output);
    const metadata = isRecord(output['metadata']) ? output['metadata'] : null;
    exitCode = readExitCode(metadata?.['exit_code'] ?? output['exit_code']);
  } else if (Array.isArray(output)) {
    const extracted = extractOutputFromArray(output);
    rawText = extracted.text;
    exitCode = extracted.exitCode;
  }

  const cleaned = stripAnsi(stripCodexOutputHeader(rawText));
  const redacted = redactSensitiveText(cleaned);
  const limited =
    redacted.length > MAX_CODEX_TOOL_OUTPUT_CHARS
      ? `${redacted.slice(0, MAX_CODEX_TOOL_OUTPUT_CHARS)}\n... [truncated]`
      : redacted;
  return { text: limited, exitCode };
}
