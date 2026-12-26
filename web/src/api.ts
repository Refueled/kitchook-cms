import { encodeScan, scanExtension, type Provider, type ScanDraft, type ScanResult } from './scan.ts';
import type {
  BodySection,
  BodySectionContent,
  CookbookInfo,
  FrontmatterView,
  RecipeDetail,
  RecipeList,
  TrashEntry,
} from './types.ts';

/**
 * Every mutating request must carry this header. A cross-site form cannot set
 * custom headers, so it is what the server uses to tell the manager's own
 * interface apart from a hostile page.
 */
const PROOF_HEADER = 'x-kitchook-cms';

export class ApiError extends Error {
  readonly status: number;
  readonly code: string;

  constructor(status: number, code: string, message: string) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
    this.code = code;
  }

  /** Another editor changed the file after it was loaded. */
  get isStale(): boolean {
    return this.status === 412;
  }
}

export interface Envelope<T> {
  data: T;
  /** Entity tag returned by the server, replayed on the next write. */
  etag: string | null;
}

async function send<T>(path: string, init: RequestInit = {}): Promise<Envelope<T>> {
  const headers = new Headers(init.headers);
  headers.set(PROOF_HEADER, '1');

  const response = await fetch(path, { ...init, headers });
  const etag = response.headers.get('etag');
  const text = await response.text();

  let payload: unknown = null;
  if (text !== '') {
    try {
      payload = JSON.parse(text);
    } catch {
      payload = null;
    }
  }

  if (!response.ok) {
    const error = (payload as { error?: { code?: string; message?: string } } | null)?.error;
    throw new ApiError(
      response.status,
      error?.code ?? 'UNKNOWN',
      error?.message ?? `Request failed with status ${response.status}.`,
    );
  }

  return { data: payload as T, etag };
}

export function scanAvailability(signal: AbortSignal) {
  return send<{ available: boolean }>('/api/ingest', { signal });
}

export function checkProvider(provider: Provider, signal: AbortSignal) {
  return send<{ ok: true }>('/api/ingest', {
    method: 'POST', signal, redirect: 'error',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ action: 'check', ...provider }),
  });
}

export async function extractScan(provider: Provider, file: File, signal: AbortSignal) {
  const extension = scanExtension(file);
  const data = await encodeScan(file, signal);
  return send<ScanResult>('/api/ingest', {
    method: 'POST', signal, redirect: 'error',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ action: 'extract', ...provider, extension, data, allowUpload: true }),
  });
}

export function createScanDraft(draft: ScanDraft) {
  return send<{ slug: string }>('/api/ingest/draft', {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ ...draft, reviewed: true }),
  });
}

export function fetchInfo(): Promise<Envelope<CookbookInfo>> {
  return send<CookbookInfo>('/api/health');
}

export function fetchRecipes(): Promise<Envelope<RecipeList>> {
  return send<RecipeList>('/api/recipes');
}

export function fetchRecipe(slug: string): Promise<Envelope<RecipeDetail>> {
  return send<RecipeDetail>(`/api/recipes/${encodeURIComponent(slug)}`);
}

export function createRecipe(
  slug: string,
  status: string,
): Promise<Envelope<{ slug: string; text: string }>> {
  return send('/api/recipes', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ slug, status }),
  });
}

/**
 * Replace the whole document. This is the repair path for a recipe whose
 * frontmatter does not parse; the server still refuses anything invalid.
 */
export function replaceRecipe(
  slug: string,
  text: string,
  etag: string | null,
): Promise<Envelope<{ slug: string; text: string }>> {
  return send(`/api/recipes/${encodeURIComponent(slug)}`, {
    method: 'PUT',
    headers: {
      'content-type': 'application/json',
      ...(etag === null ? {} : { 'if-match': etag }),
    },
    body: JSON.stringify({ text }),
  });
}

export function deleteRecipe(slug: string, etag: string): Promise<Envelope<{ slug: string; trashPath: string }>> {
  return send(`/api/recipes/${encodeURIComponent(slug)}`, {
    method: 'DELETE',
    headers: { 'if-match': etag },
  });
}

export interface RenameResult {
  from: string;
  to: string;
  previousUrl: string;
  url: string;
}

/**
 * Rename a recipe directory. This changes the published URL, so it is a
 * deliberate action and the server refuses to overwrite an existing recipe.
 */
export function renameRecipe(
  slug: string,
  to: string,
  etag: string | null,
): Promise<Envelope<RenameResult>> {
  return send<RenameResult>(`/api/recipes/${encodeURIComponent(slug)}/rename`, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      ...(etag === null ? {} : { 'if-match': etag }),
    },
    body: JSON.stringify({ to }),
  });
}

export interface PatchResult {
  slug: string;
  frontmatter: FrontmatterView;
  changed: boolean;
}

/** Validate and write the entire structured edit in one operation. */
export function patchRecipe(
  slug: string,
  fields: Record<string, unknown>,
  sections: Record<string, BodySectionContent>,
  etag: string | null,
): Promise<Envelope<PatchResult & { sections: BodySection[] }>> {
  return send(`/api/recipes/${encodeURIComponent(slug)}`, {
    method: 'PATCH',
    headers: {
      'content-type': 'application/json',
      ...(etag === null ? {} : { 'if-match': etag }),
    },
    body: JSON.stringify({ fields, sections }),
  });
}

export async function uploadImage(slug: string, file: File): Promise<string> {
  const bytes = new Uint8Array(await file.arrayBuffer());

  const { data } = await send<{ name: string; size: number }>(
    `/api/recipes/${encodeURIComponent(slug)}/images?name=${encodeURIComponent(file.name)}`,
    {
      method: 'POST',
      headers: { 'content-type': file.type === '' ? 'application/octet-stream' : file.type },
      body: bytes,
    },
  );

  return data.name;
}

export function imageUrl(slug: string, name: string): string {
  return `/api/recipes/${encodeURIComponent(slug)}/images/${encodeURIComponent(name)}`;
}

/**
 * Permanently remove an image. The server refuses when the recipe's `image`
 * field names it, because a missing referenced file fails the build.
 */
export function deleteImage(
  slug: string,
  name: string,
  etag: string | null,
): Promise<Envelope<{ slug: string; name: string }>> {
  return send(`/api/recipes/${encodeURIComponent(slug)}/images/${encodeURIComponent(name)}`, {
    method: 'DELETE',
    headers: etag === null ? {} : { 'if-match': etag },
  });
}

export function fetchTrash(): Promise<Envelope<{ entries: TrashEntry[] }>> {
  return send<{ entries: TrashEntry[] }>('/api/trash');
}

/** Permanently remove one trashed recipe. */
export function removeTrashEntry(name: string): Promise<Envelope<{ name: string }>> {
  return send(`/api/trash/${encodeURIComponent(name)}`, { method: 'DELETE' });
}

/**
 * Move a trashed recipe back into the collection. Without `to` it returns to the
 * slug recorded in the trash entry; the server refuses when that slug is taken.
 */
export function restoreTrashEntry(
  name: string,
  to?: string,
): Promise<Envelope<{ from: string; slug: string; url: string }>> {
  return send(`/api/trash/${encodeURIComponent(name)}/restore`, {
    method: 'POST',
    ...(to === undefined
      ? {}
      : { headers: { 'content-type': 'application/json' }, body: JSON.stringify({ to }) }),
  });
}

/** Permanently remove everything in the trash. */
export function emptyTrash(): Promise<Envelope<{ removed: number }>> {
  return send('/api/trash', { method: 'DELETE' });
}

export interface CookbookConfig {
  title: string;
  description: string;
  canonicalOrigin?: string;
}

export function fetchConfig(signal?: AbortSignal): Promise<Envelope<{ config: CookbookConfig }>> {
  return send('/api/config', { signal: signal ?? null });
}

/** This replaces the entire configuration, so a prior version is mandatory. */
export function saveConfig(
  config: CookbookConfig,
  etag: string,
): Promise<Envelope<{ config: CookbookConfig }>> {
  return send('/api/config', {
    method: 'PUT',
    headers: { 'content-type': 'application/json', 'if-match': etag },
    body: JSON.stringify({ config }),
  });
}
