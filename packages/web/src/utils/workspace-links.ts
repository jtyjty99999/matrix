export type ResolvedWorkspaceLink =
  | { readonly kind: 'external'; readonly url: string }
  | { readonly kind: 'inline'; readonly url: string }
  | { readonly kind: 'anchor'; readonly hash: string }
  | {
      readonly kind: 'workspace';
      readonly path: string;
      readonly hash: string | null;
      readonly isDirectoryHint: boolean;
    }
  | { readonly kind: 'out_of_bounds' }
  | { readonly kind: 'ignored' };

const EXTERNAL_SCHEME_RE = /^(?:https?:|mailto:|tel:)/i;
const INLINE_SCHEME_RE = /^(?:data:|blob:)/i;
const ANY_SCHEME_RE = /^[a-z][a-z0-9+.-]*:/i;

export function getParentDir(filePath: string): string {
  const normalized = filePath.replace(/\\/g, '/').replace(/^\/+|\/+$/g, '');
  if (!normalized || !normalized.includes('/')) {
    return '.';
  }
  return normalized.slice(0, normalized.lastIndexOf('/')) || '.';
}

export function buildWorkspaceRawFileUrl(sessionId: string, workspacePath: string): string {
  const encodedSegments = workspacePath
    .replace(/\\/g, '/')
    .split('/')
    .filter((s) => s.length > 0 && s !== '.')
    .map((s) => encodeURIComponent(s))
    .join('/');
  return `/api/sessions/${encodeURIComponent(sessionId)}/files/raw/${encodedSegments}`;
}

export function slugifyHeading(text: string): string {
  return text
    .trim()
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s-]/gu, '')
    .replace(/\s+/g, '-')
    .replace(/-+/g, '-')
    .replace(/^-|-$/g, '');
}

export function resolveWorkspaceRelativePath(
  currentFilePath: string,
  rawHref: string,
): ResolvedWorkspaceLink {
  const trimmed = rawHref.trim();
  if (!trimmed) {
    return { kind: 'ignored' };
  }
  if (trimmed.startsWith('//')) {
    return { kind: 'external', url: `https:${trimmed}` };
  }
  if (EXTERNAL_SCHEME_RE.test(trimmed)) {
    return { kind: 'external', url: trimmed };
  }
  if (INLINE_SCHEME_RE.test(trimmed)) {
    return { kind: 'inline', url: trimmed };
  }
  if (ANY_SCHEME_RE.test(trimmed)) {
    return { kind: 'ignored' };
  }
  if (trimmed.startsWith('#')) {
    const hash = safeDecode(trimmed.slice(1));
    return { kind: 'anchor', hash };
  }

  const hashIdx = trimmed.indexOf('#');
  const beforeHash = hashIdx >= 0 ? trimmed.slice(0, hashIdx) : trimmed;
  const rawHash = hashIdx >= 0 ? trimmed.slice(hashIdx + 1) : '';
  const queryIdx = beforeHash.indexOf('?');
  const rawPath = queryIdx >= 0 ? beforeHash.slice(0, queryIdx) : beforeHash;

  if (!rawPath) {
    return rawHash ? { kind: 'anchor', hash: safeDecode(rawHash) } : { kind: 'ignored' };
  }

  const isRootRelative = rawPath.startsWith('/');
  const isDirectoryHint = rawPath.endsWith('/') || rawPath === '.' || rawPath === '..';

  const baseDir = isRootRelative ? '' : getParentDir(currentFilePath);
  const stack: string[] =
    baseDir && baseDir !== '.' ? baseDir.split('/').filter((s) => s.length > 0) : [];

  const rawSegments = rawPath.replace(/\\/g, '/').split('/');
  for (const rawSeg of rawSegments) {
    if (!rawSeg || rawSeg === '.') {
      continue;
    }
    const decoded = safeDecode(rawSeg);
    if (decoded === '..') {
      if (stack.length === 0) {
        return { kind: 'out_of_bounds' };
      }
      stack.pop();
      continue;
    }
    if (decoded.includes('\0')) {
      return { kind: 'ignored' };
    }
    stack.push(decoded);
  }

  const resolvedPath = stack.length > 0 ? stack.join('/') : '.';
  return {
    kind: 'workspace',
    path: resolvedPath,
    hash: rawHash ? safeDecode(rawHash) : null,
    isDirectoryHint: isDirectoryHint || resolvedPath === '.',
  };
}

export function rewriteMarkdownWorkspaceHtml(
  sanitizedHtml: string,
  sessionId: string,
  currentFilePath: string,
): string {
  if (typeof DOMParser === 'undefined') {
    return sanitizedHtml;
  }

  const doc = new DOMParser().parseFromString(sanitizedHtml, 'text/html');

  // Assign GitHub-style slug IDs to headings so #anchor links work smoothly
  const seenIds = new Map<string, number>();
  doc.body.querySelectorAll('h1, h2, h3, h4, h5, h6').forEach((heading) => {
    if (!heading.getAttribute('id')) {
      const base = slugifyHeading(heading.textContent ?? '');
      if (base) {
        const count = seenIds.get(base) ?? 0;
        seenIds.set(base, count + 1);
        heading.setAttribute('id', count === 0 ? base : `${base}-${count}`);
      }
    }
  });

  // Rewrite relative <img> src (and <source> srcset/src) to authenticated raw file URLs
  doc.body.querySelectorAll('img[src]').forEach((img) => {
    const rawSrc = img.getAttribute('src') ?? '';
    const resolved = resolveWorkspaceRelativePath(currentFilePath, rawSrc);
    if (resolved.kind === 'workspace' && !resolved.isDirectoryHint) {
      img.setAttribute('src', buildWorkspaceRawFileUrl(sessionId, resolved.path));
    }
  });

  // Rewrite relative <a> href to workspace navigation attributes, and open external links in new tab
  doc.body.querySelectorAll('a[href]').forEach((anchor) => {
    const rawHref = anchor.getAttribute('href') ?? '';
    const resolved = resolveWorkspaceRelativePath(currentFilePath, rawHref);

    if (resolved.kind === 'external') {
      anchor.setAttribute('target', '_blank');
      anchor.setAttribute('rel', 'noopener noreferrer');
      return;
    }

    if (resolved.kind === 'anchor') {
      anchor.setAttribute('data-workspace-anchor', resolved.hash);
      return;
    }

    if (resolved.kind === 'workspace') {
      anchor.setAttribute('data-workspace-path', resolved.path);
      if (resolved.hash) {
        anchor.setAttribute('data-workspace-hash', resolved.hash);
      }
      if (resolved.isDirectoryHint) {
        anchor.setAttribute('data-workspace-dir', '1');
      }
      anchor.setAttribute(
        'href',
        resolved.isDirectoryHint
          ? `#dir:${resolved.path}`
          : buildWorkspaceRawFileUrl(sessionId, resolved.path),
      );
      return;
    }

    if (resolved.kind === 'out_of_bounds' || resolved.kind === 'ignored') {
      anchor.removeAttribute('href');
      anchor.setAttribute('data-workspace-blocked', '1');
    }
  });

  return doc.body.innerHTML;
}

function safeDecode(value: string): string {
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
}
