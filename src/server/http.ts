import type { IncomingMessage, ServerResponse } from 'node:http';

/** Recipe Markdown and configuration are small; images are the only large bodies. */
export const JSON_BODY_LIMIT = 1_000_000;
export const BINARY_BODY_LIMIT = 25_000_000;

/** A protocol-level failure, as opposed to something wrong with the content. */
export class HttpError extends Error {
  readonly status: number;
  readonly code: string;

  constructor(status: number, code: string, message: string) {
    super(message);
    this.name = 'HttpError';
    this.status = status;
    this.code = code;
  }
}

function readHeader(req: IncomingMessage, name: string): string | undefined {
  const value = req.headers[name];
  return Array.isArray(value) ? value[0] : value;
}

export function sendJson(
  res: ServerResponse,
  status: number,
  body: unknown,
  headers: Record<string, string> = {},
): void {
  const payload = `${JSON.stringify(body, null, 2)}\n`;
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'content-length': Buffer.byteLength(payload),
    'cache-control': 'no-store',
    ...headers,
  });
  res.end(payload);
}

export function sendBytes(
  res: ServerResponse,
  status: number,
  bytes: Uint8Array,
  contentType: string,
  headers: Record<string, string> = {},
): void {
  res.writeHead(status, {
    'content-type': contentType,
    'content-length': bytes.byteLength,
    ...headers,
  });
  res.end(bytes);
}

export function sendError(res: ServerResponse, status: number, code: string, message: string): void {
  sendJson(res, status, { error: { code, message } });
}

export async function readBody(req: IncomingMessage, limit: number): Promise<Buffer> {
  const declared = readHeader(req, 'content-length');
  if (declared !== undefined && Number(declared) > limit) {
    req.resume();
    throw new HttpError(413, 'BODY_TOO_LARGE', `Request body exceeds ${limit} bytes.`);
  }

  const chunks: Buffer[] = [];
  let total = 0;

  for await (const chunk of req) {
    const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk as string);
    total += buffer.byteLength;
    if (total > limit) {
      req.resume();
      throw new HttpError(413, 'BODY_TOO_LARGE', `Request body exceeds ${limit} bytes.`);
    }
    chunks.push(buffer);
  }

  return Buffer.concat(chunks);
}

export async function readJson(req: IncomingMessage, limit = JSON_BODY_LIMIT): Promise<unknown> {
  const contentType = readHeader(req, 'content-type') ?? '';
  if (!contentType.toLowerCase().includes('application/json')) {
    throw new HttpError(415, 'UNSUPPORTED_MEDIA_TYPE', 'Expected Content-Type: application/json.');
  }

  const text = (await readBody(req, limit)).toString('utf8').trim();
  if (text === '') return {};

  try {
    return JSON.parse(text);
  } catch {
    throw new HttpError(400, 'INVALID_JSON', 'Request body is not valid JSON.');
  }
}

export interface WritePrecondition {
  /** `null` asserts the target does not exist; a string asserts its current entity tag. */
  expectedEtag: string | null;
  /** Whether the caller actually supplied a precondition header. */
  supplied: boolean;
}

/** Entity tags travel quoted; accept a bare value too so hand-written requests work. */
function normalizeEtag(value: string): string {
  const trimmed = value.trim();
  return trimmed.startsWith('"') && trimmed.endsWith('"') ? trimmed : `"${trimmed}"`;
}

/**
 * Read `If-Match` / `If-None-Match` into an expectation.
 *
 * `If-Match: <etag>` asserts the entity tag observed on a prior read.
 * `If-None-Match: *` asserts the target does not exist, which is how a create
 * is expressed. A write that supplies neither is refused when
 * `options.require` is set, so a lost update cannot happen by omission.
 */
export function readPrecondition(
  req: IncomingMessage,
  options: { require: boolean },
): WritePrecondition {
  const ifMatch = readHeader(req, 'if-match');
  const ifNoneMatch = readHeader(req, 'if-none-match');

  if (ifMatch !== undefined && ifMatch !== '') {
    if (ifMatch.trim() === '*') {
      throw new HttpError(
        400,
        'UNSUPPORTED_PRECONDITION',
        'If-Match: * is not supported. Supply the entity tag from a prior read.',
      );
    }
    return { expectedEtag: normalizeEtag(ifMatch), supplied: true };
  }

  if (ifNoneMatch !== undefined && ifNoneMatch.trim() === '*') {
    return { expectedEtag: null, supplied: true };
  }

  if (options.require) {
    throw new HttpError(
      428,
      'PRECONDITION_REQUIRED',
      'This write must include If-Match with the entity tag from a prior read, or If-None-Match: * to create.',
    );
  }

  return { expectedEtag: null, supplied: false };
}

export function etagMatches(req: IncomingMessage, etag: string): boolean {
  const ifNoneMatch = readHeader(req, 'if-none-match');
  if (ifNoneMatch === undefined) return false;
  if (ifNoneMatch.trim() === '*') return true;

  return ifNoneMatch
    .split(',')
    .map((candidate) => candidate.trim())
    .includes(etag);
}

export function sendNotModified(res: ServerResponse, etag: string): void {
  res.writeHead(304, { etag, 'cache-control': 'no-cache' });
  res.end();
}
