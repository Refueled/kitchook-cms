import { createHash } from 'node:crypto';
import { open } from 'node:fs/promises';
import { CmsError } from './errors.ts';
import { assertRealPathWithin, assertWritable } from './paths.ts';
import { writeFileAtomic } from './atomic-write.ts';

/** File identity when content is not decoded, used for images. */
export interface FileSnapshot {
  path: string;
  exists: boolean;
  etag: string | null;
  modifiedMs: number | null;
  size: number | null;
}

/** File identity plus decoded UTF-8 text, used for Markdown and JSON. */
export interface TextFileSnapshot extends FileSnapshot {
  text: string | null;
}

/** File identity plus raw bytes, used for images. */
export interface BinaryFileSnapshot extends FileSnapshot {
  bytes: Buffer | null;
}

/**
 * A content hash rather than a timestamp, so the token is stable when the file
 * is rewritten with identical bytes and meaningful when it is not. Quoted to
 * match HTTP entity-tag syntax, which the future server layer reuses verbatim.
 */
export function etagFor(data: string | Uint8Array): string {
  return `"${createHash('sha256').update(data).digest('base64url')}"`;
}

interface LoadedFile {
  bytes: Buffer;
  modifiedMs: number;
  size: number;
}

async function loadFile(path: string): Promise<LoadedFile | null> {
  let handle;

  try {
    handle = await open(path, 'r');
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code === 'ENOENT') return null;
    if (code === 'EISDIR') {
      throw new CmsError('NOT_FOUND', `${path} is a directory, not a file.`);
    }
    throw error;
  }

  try {
    const stats = await handle.stat();
    const bytes = await handle.readFile();
    return { bytes, modifiedMs: stats.mtimeMs, size: stats.size };
  } finally {
    await handle.close();
  }
}

function absent(path: string): FileSnapshot {
  return { path, exists: false, etag: null, modifiedMs: null, size: null };
}

/** Read file identity without decoding contents. */
export async function readFileSnapshot(path: string): Promise<FileSnapshot> {
  const loaded = await loadFile(path);
  if (!loaded) return absent(path);

  return {
    path,
    exists: true,
    etag: etagFor(loaded.bytes),
    modifiedMs: loaded.modifiedMs,
    size: loaded.size,
  };
}

/** Read file identity and decoded UTF-8 text. */
export async function readTextFileSnapshot(path: string): Promise<TextFileSnapshot> {
  const loaded = await loadFile(path);
  if (!loaded) return { ...absent(path), text: null };

  return {
    path,
    exists: true,
    etag: etagFor(loaded.bytes),
    modifiedMs: loaded.modifiedMs,
    size: loaded.size,
    text: loaded.bytes.toString('utf8'),
  };
}

/** Read file identity and raw bytes. */
export async function readBinaryFileSnapshot(path: string): Promise<BinaryFileSnapshot> {
  const loaded = await loadFile(path);
  if (!loaded) return { ...absent(path), bytes: null };

  return {
    path,
    exists: true,
    etag: etagFor(loaded.bytes),
    modifiedMs: loaded.modifiedMs,
    size: loaded.size,
    bytes: loaded.bytes,
  };
}

/**
 * Compare the caller's expectation against what is on disk.
 *
 * `null` means "this file must not exist yet", which is how a create is
 * expressed. Any other value must match the current content hash. This is what
 * stops the manager from overwriting edits made in another editor while a
 * recipe was open.
 */
export function assertUnchanged(current: FileSnapshot, expectedEtag: string | null): void {
  if (expectedEtag === null) {
    if (current.exists) {
      throw new CmsError('ALREADY_EXISTS', `${current.path} already exists.`);
    }
    return;
  }

  if (!current.exists) {
    throw new CmsError(
      'CONFLICT',
      `${current.path} was removed by another editor, so this save was rejected.`,
    );
  }

  if (current.etag !== expectedEtag) {
    throw new CmsError(
      'CONFLICT',
      `${current.path} changed on disk since it was loaded, so this save was rejected. Reload it and reapply your edits.`,
    );
  }
}

export interface WriteOptions {
  /** `null` asserts the file does not exist; a string asserts its current content hash. */
  expectedEtag: string | null;
  mode?: number;
}

function atomicOptions(options: WriteOptions): { mode?: number } {
  return options.mode === undefined ? {} : { mode: options.mode };
}

/** Validate, check the caller's expectation, then atomically replace text. */
export async function writeTextFile(
  root: string,
  path: string,
  text: string,
  options: WriteOptions,
): Promise<TextFileSnapshot> {
  assertWritable(root, path);
  await assertRealPathWithin(root, path);
  assertUnchanged(await readFileSnapshot(path), options.expectedEtag);

  await writeFileAtomic(path, text, atomicOptions(options));

  return readTextFileSnapshot(path);
}

/** Validate, check the caller's expectation, then atomically replace binary data. */
export async function writeBinaryFile(
  root: string,
  path: string,
  data: Uint8Array,
  options: WriteOptions,
): Promise<FileSnapshot> {
  assertWritable(root, path);
  await assertRealPathWithin(root, path);
  assertUnchanged(await readFileSnapshot(path), options.expectedEtag);

  await writeFileAtomic(path, data, atomicOptions(options));

  return readFileSnapshot(path);
}
