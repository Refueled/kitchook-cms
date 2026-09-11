/**
 * Every failure the content manager can produce carries a stable code. The
 * future HTTP layer maps {@link CmsError.status} directly to a response, and
 * tests assert on codes rather than on message wording.
 */
export type CmsErrorCode =
  /** The selected content directory is missing, unreadable, or structurally wrong. */
  | 'CONTENT_DIR_INVALID'
  /** The target is lexically or physically outside the content directory. */
  | 'PATH_ESCAPES_ROOT'
  /** The target is inside the content directory but outside the writable allowlist. */
  | 'PATH_NOT_WRITABLE'
  /** A recipe slug is not lowercase kebab-case. */
  | 'SLUG_INVALID'
  /** A file name is unsafe, or is not an accepted image. */
  | 'FILENAME_INVALID'
  /** The requested recipe, file, or directory does not exist. */
  | 'NOT_FOUND'
  /** A create target already exists. */
  | 'ALREADY_EXISTS'
  /** The file changed on disk after it was loaded. */
  | 'CONFLICT'
  /** The request contradicts the current state, such as deleting an image a recipe still points at. */
  | 'IN_USE'
  /** Data is well-formed but violates the content contracts. */
  | 'VALIDATION_FAILED';

const STATUS: Record<CmsErrorCode, number> = {
  CONTENT_DIR_INVALID: 500,
  PATH_ESCAPES_ROOT: 403,
  PATH_NOT_WRITABLE: 403,
  SLUG_INVALID: 400,
  FILENAME_INVALID: 400,
  NOT_FOUND: 404,
  ALREADY_EXISTS: 409,
  CONFLICT: 409,
  IN_USE: 409,
  VALIDATION_FAILED: 422,
};

export interface CmsErrorOptions {
  cause?: unknown;
}

export class CmsError extends Error {
  readonly code: CmsErrorCode;
  readonly status: number;

  constructor(code: CmsErrorCode, message: string, options: CmsErrorOptions = {}) {
    super(message, options.cause === undefined ? undefined : { cause: options.cause });
    this.name = 'CmsError';
    this.code = code;
    this.status = STATUS[code];
  }
}

/**
 * Narrow an unknown thrown value to a {@link CmsError}. Anything else is a bug
 * in the manager rather than a content problem, and is surfaced as such.
 */
export function isCmsError(error: unknown): error is CmsError {
  return error instanceof CmsError;
}
