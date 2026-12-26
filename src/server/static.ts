import { readFile, stat } from 'node:fs/promises';
import { extname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { sendBytes } from './http.ts';

const CONTENT_TYPES: Record<string, string> = {
  '.avif': 'image/avif',
  '.css': 'text/css; charset=utf-8',
  '.html': 'text/html; charset=utf-8',
  '.ico': 'image/x-icon',
  '.jpeg': 'image/jpeg',
  '.jpg': 'image/jpeg',
  '.js': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.map': 'application/json; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.png': 'image/png',
  '.svg': 'image/svg+xml',
  '.txt': 'text/plain; charset=utf-8',
  '.webp': 'image/webp',
  '.woff2': 'font/woff2',
};

export interface StaticAssets {
  /** Absolute path to the built interface, for example `<package>/web/dist`. */
  root: string;
  /** Fingerprinted build output, safe to cache forever. */
  fingerprintedPrefix: string;
}

async function fileAt(path: string): Promise<boolean> {
  try {
    return (await stat(path)).isFile();
  } catch {
    return false;
  }
}

/**
 * Locate a built interface directory. Returns `null` when the interface has not
 * been built yet, which is normal during development because Vite serves it.
 */
export async function resolveStaticAssets(candidates: string[]): Promise<StaticAssets | null> {
  for (const candidate of candidates) {
    if (await fileAt(join(candidate, 'index.html'))) {
      return { root: resolve(candidate), fingerprintedPrefix: 'assets/' };
    }
  }

  return null;
}

/**
 * Serve a file from the interface build, falling back to `index.html` so
 * client-side routes work on reload.
 *
 * Returns false when the request is not a static asset request, letting the
 * caller produce a JSON 404 instead.
 */
export async function serveStatic(
  req: IncomingMessage,
  res: ServerResponse,
  assets: StaticAssets,
  pathname: string,
): Promise<boolean> {
  const method = req.method ?? 'GET';
  if (method !== 'GET' && method !== 'HEAD') return false;

  let decoded: string;
  try {
    decoded = decodeURIComponent(pathname);
  } catch {
    return false;
  }

  const requested = decoded.replace(/^\/+/, '');
  const candidate = resolve(assets.root, requested === '' ? 'index.html' : requested);
  const relativePath = relative(assets.root, candidate);

  // Containment: a traversal attempt falls through to a 404 rather than
  // reaching the filesystem.
  if (relativePath.startsWith('..') || isAbsolute(relativePath)) return false;

  let target = candidate;
  let exists = await fileAt(target);

  if (!exists) {
    target = join(assets.root, 'index.html');
    exists = await fileAt(target);
    if (!exists) return false;
  }

  const bytes = await readFile(target);
  const relativeTarget = relative(assets.root, target).split(sep).join('/');
  const cacheControl = relativeTarget.startsWith(assets.fingerprintedPrefix)
    ? 'public, max-age=31536000, immutable'
    : 'no-cache';

  const headers: Record<string, string> = { 'cache-control': cacheControl };

  res.writeHead(200, {
    'content-type': CONTENT_TYPES[extname(target).toLowerCase()] ?? 'application/octet-stream',
    'content-length': bytes.byteLength,
    ...headers,
  });
  res.end(method === 'HEAD' ? undefined : bytes);

  return true;
}

export { sendBytes };
