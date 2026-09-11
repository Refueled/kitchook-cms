import { mkdir, open, rename, stat, unlink } from 'node:fs/promises';
import { basename, dirname, join } from 'node:path';
import { randomUUID } from 'node:crypto';

const DEFAULT_FILE_MODE = 0o644;

async function existingMode(target: string): Promise<number | undefined> {
  try {
    const stats = await stat(target);
    return stats.mode & 0o777;
  } catch {
    return undefined;
  }
}

/**
 * Flush the directory entry so the rename itself survives a crash. Not every
 * platform or filesystem allows opening a directory, so this is best effort.
 */
async function syncDirectory(directory: string): Promise<void> {
  let handle;
  try {
    handle = await open(directory, 'r');
    await handle.sync();
  } catch {
    return;
  } finally {
    if (handle) {
      try {
        await handle.close();
      } catch {
        // Closing a read-only directory handle has no useful failure mode.
      }
    }
  }
}

/**
 * Replace a file atomically: write a sibling temporary file, flush it, then
 * rename it over the target. A reader therefore sees either the previous
 * contents or the complete new contents, never a partial write, and an
 * interrupted build can never observe a half-written `recipe.md`.
 *
 * The caller is responsible for validating that `target` is an allowed write
 * location before calling. Never call this with unvalidated input.
 */
export async function writeFileAtomic(
  target: string,
  data: string | Uint8Array,
  options: { mode?: number } = {},
): Promise<void> {
  const directory = dirname(target);
  await mkdir(directory, { recursive: true });

  const mode = options.mode ?? (await existingMode(target)) ?? DEFAULT_FILE_MODE;
  // Leading dot keeps the temporary file out of casual listings and out of the
  // generator's `recipe.md` pattern.
  const temporary = join(directory, `.${basename(target)}.${randomUUID()}.tmp`);

  let handle;
  try {
    handle = await open(temporary, 'wx', mode);
    await handle.writeFile(data);
    await handle.sync();
    await handle.close();
    handle = undefined;
    await rename(temporary, target);
  } catch (error) {
    if (handle) {
      try {
        await handle.close();
      } catch {
        // The original failure is the one worth reporting.
      }
    }
    try {
      await unlink(temporary);
    } catch {
      // The temporary file may never have been created.
    }
    throw error;
  }

  await syncDirectory(directory);
}
