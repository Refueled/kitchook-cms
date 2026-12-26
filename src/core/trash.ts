import { lstat, readdir, rename, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { CmsError } from './errors.ts';
import { assertRealPathWithin, assertSafeFileName, assertValidSlug, assertWritable } from './paths.ts';
import { assertTrashPaths, type ContentPaths } from './content-dir.ts';

/**
 * The manager's trash holds soft-deleted recipes. Deleting a recipe moves its
 * directory here, so an uncommitted recipe survives a delete; emptying the trash
 * is the only operation in the manager that destroys content permanently.
 */

export interface TrashEntry {
  /** Directory name inside the trash, which is also its identity for removal. */
  name: string;
  /** Recipe slug, recovered from the name. */
  slug: string;
  /** When the recipe was deleted, recovered from the name, or null if unreadable. */
  deletedAt: string | null;
}

/** `<slug>-<ISO timestamp with punctuation replaced>`; slugs contain dashes too. */
const TRASH_NAME = /^(?<slug>.+)-(?<stamp>\d{4}-\d{2}-\d{2}T\d{2}-\d{2}-\d{2}-\d{3}Z)$/;

/**
 * List trashed recipes, newest first.
 *
 * A missing trash directory is normal and means nothing has been deleted yet.
 * Anything whose name is not a safe single path segment is skipped: the manager
 * only ever creates safe names, so such an entry did not come from here.
 */
export async function listTrash(paths: ContentPaths): Promise<TrashEntry[]> {
  await assertTrashPaths(paths);
  let entries;

  try {
    entries = await readdir(paths.trashDir, { withFileTypes: true });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return [];
    throw error;
  }

  const result: TrashEntry[] = [];

  for (const entry of entries) {
    if (!entry.isDirectory()) continue;

    try {
      assertSafeFileName(entry.name);
    } catch {
      continue;
    }

    const match = TRASH_NAME.exec(entry.name);

    result.push({
      name: entry.name,
      slug: match?.groups?.slug ?? entry.name,
      deletedAt: match?.groups?.stamp ?? null,
    });
  }

  return result.sort((left, right) =>
    (right.deletedAt ?? '').localeCompare(left.deletedAt ?? '', 'en') ||
    right.name.localeCompare(left.name, 'en'),
  );
}

/** Permanently remove one trashed recipe. */
export async function removeTrashEntry(paths: ContentPaths, name: string): Promise<{ name: string }> {
  const safe = assertSafeFileName(name);
  await assertTrashPaths(paths);
  const target = join(paths.trashDir, safe);

  let stats;
  try {
    stats = await lstat(target);
  } catch (error) {
    throw new CmsError('NOT_FOUND', `No trash entry named "${safe}".`, { cause: error });
  }

  // `rm -r` does not follow symlinks, but a symlinked entry is refused outright
  // so a link can never be presented as a trashed recipe.
  if (stats.isSymbolicLink()) {
    throw new CmsError('PATH_NOT_WRITABLE', `Refusing to remove the symbolic link ${target}.`);
  }

  if (!stats.isDirectory()) {
    throw new CmsError('VALIDATION_FAILED', `Trash entry "${safe}" is not a directory.`);
  }

  await rm(target, { recursive: true, force: true });

  return { name: safe };
}

/**
 * Permanently remove everything in the trash.
 *
 * Each entry is removed individually so one unreadable entry cannot silently
 * leave the rest behind, and the count reports what actually went.
 */
export async function emptyTrash(paths: ContentPaths): Promise<{ removed: number }> {
  const entries = await listTrash(paths);

  let removed = 0;
  for (const entry of entries) {
    await removeTrashEntry(paths, entry.name);
    removed += 1;
  }

  return { removed };
}

export interface RestoredRecipe {
  /** Trash directory name that was restored. */
  from: string;
  /** Slug the recipe now lives under, which is also its published URL segment. */
  slug: string;
}

/**
 * Move a trashed recipe back into the collection.
 *
 * The destination defaults to the slug recorded in the trash name. It can be
 * overridden, which is the way back when the original slug has since been taken
 * by a different recipe. A restore never overwrites a live recipe: the caller
 * either picks another slug or deals with the collision first.
 */
export async function restoreTrashEntry(
  paths: ContentPaths,
  name: string,
  to?: string,
): Promise<RestoredRecipe> {
  const safe = assertSafeFileName(name);
  await assertTrashPaths(paths);
  const source = join(paths.trashDir, safe);

  let stats;
  try {
    stats = await lstat(source);
  } catch (error) {
    throw new CmsError('NOT_FOUND', `No trash entry named "${safe}".`, { cause: error });
  }

  if (stats.isSymbolicLink()) {
    throw new CmsError('PATH_NOT_WRITABLE', `Refusing to restore the symbolic link ${source}.`);
  }

  if (!stats.isDirectory()) {
    throw new CmsError('VALIDATION_FAILED', `Trash entry "${safe}" is not a directory.`);
  }

  const recorded = TRASH_NAME.exec(safe)?.groups?.slug;
  const slug = assertValidSlug(to ?? recorded ?? safe);
  const destination = join(paths.recipesDir, slug);

  let existing;
  try {
    existing = await lstat(destination);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
    existing = null;
  }

  if (existing !== null) {
    throw new CmsError(
      'ALREADY_EXISTS',
      `A recipe already exists at "${slug}". Restore it under a different slug instead.`,
    );
  }

  assertWritable(paths.root, destination);
  await assertRealPathWithin(paths.root, destination);

  await rename(source, destination);

  return { from: safe, slug };
}
