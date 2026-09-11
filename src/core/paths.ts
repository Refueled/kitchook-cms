import { basename, dirname, isAbsolute, relative, sep } from 'node:path';
import { lstat, realpath } from 'node:fs/promises';
import { isValidRecipeSlug } from '@kitchook/recipe-schema';
import { CmsError } from './errors.ts';

/** Names that make up the published content-directory contract. */
export const RECIPES_DIR_NAME = 'recipes';
export const RECIPE_DOCUMENT_NAME = 'recipe.md';
export const INSTANCE_CONFIG_NAME = 'instance.config.json';

/**
 * A README beside the recipe directories documents the folder itself. The
 * generator ignores it, so the manager treats it as expected rather than stray.
 */
export const RECIPES_README_NAME = 'README.md';

/**
 * The single directory the manager creates inside a content directory. It holds
 * soft-deleted recipes. The generator only reads `instance.config.json` and
 * `recipes/`, so this is invisible to a build.
 */
export const CMS_STATE_DIR_NAME = '.kitchook-cms';
export const TRASH_DIR_NAME = 'trash';

/** Conservative file-name rule: no separators, no leading dot, portable across hosts. */
const SAFE_FILE_NAME = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;

const IMAGE_EXTENSIONS = new Set(['.avif', '.gif', '.jpeg', '.jpg', '.png', '.webp']);

/** Recipe directory names are URL slugs, so they follow the published slug rule. */
export function assertValidSlug(slug: unknown): string {
  if (typeof slug !== 'string' || !isValidRecipeSlug(slug)) {
    throw new CmsError(
      'SLUG_INVALID',
      `"${String(slug)}" is not a valid recipe slug. Use lowercase kebab-case, for example "garlic-butter-pasta".`,
    );
  }

  return slug;
}

/** A single path segment that is safe to join under a recipe directory. */
export function assertSafeFileName(name: unknown): string {
  if (typeof name !== 'string' || name !== basename(name) || !SAFE_FILE_NAME.test(name)) {
    throw new CmsError(
      'FILENAME_INVALID',
      `"${String(name)}" is not a safe file name. Use letters, digits, dots, dashes, and underscores, and no path separators.`,
    );
  }

  return name;
}

/** A safe single path segment that is also a supported image. */
export function assertImageFileName(name: unknown): string {
  const safe = assertSafeFileName(name);
  const dot = safe.lastIndexOf('.');
  const extension = dot > 0 ? safe.slice(dot).toLowerCase() : '';

  if (!IMAGE_EXTENSIONS.has(extension)) {
    throw new CmsError(
      'FILENAME_INVALID',
      `"${safe}" must be an image file (${[...IMAGE_EXTENSIONS].join(', ')}).`,
    );
  }

  return safe;
}

/** Convert a path to a forward-slash relative form so comparisons are host independent. */
function toRelative(root: string, target: string): string {
  return relative(root, target).split(sep).join('/');
}

/**
 * Lexical containment check. This runs before any filesystem call so a hostile
 * or buggy slug can never reach `fs`, and it deliberately rejects `target`
 * equal to `root`, since the content root itself is never a write target.
 */
export function assertWithin(root: string, target: string): void {
  const relativePath = toRelative(root, target);

  if (relativePath === '' || relativePath.startsWith('..') || isAbsolute(relativePath)) {
    throw new CmsError(
      'PATH_ESCAPES_ROOT',
      `${target} is outside the content directory ${root}.`,
    );
  }
}

/**
 * The writable allowlist. A recipe collection is the user's source of truth, so
 * the manager refuses to touch anything except the recipe tree, the instance
 * configuration, and its own state directory.
 */
export function assertWritable(root: string, target: string): void {
  assertWithin(root, target);

  const relativePath = toRelative(root, target);

  if (relativePath === INSTANCE_CONFIG_NAME) return;
  if (relativePath.startsWith(`${RECIPES_DIR_NAME}/`)) return;
  if (relativePath.startsWith(`${CMS_STATE_DIR_NAME}/`)) return;

  throw new CmsError(
    'PATH_NOT_WRITABLE',
    `Refusing to write outside ${RECIPES_DIR_NAME}/, ${INSTANCE_CONFIG_NAME}, and ${CMS_STATE_DIR_NAME}/: ${relativePath}`,
  );
}

/** Walk up until a path exists, so a not-yet-created file can still be checked. */
async function nearestExistingPath(target: string): Promise<string> {
  let current = target;

  for (;;) {
    try {
      await lstat(current);
      return current;
    } catch {
      const parent = dirname(current);
      if (parent === current) return current;
      current = parent;
    }
  }
}

/**
 * Physical containment check, run immediately before a write.
 *
 * A lexical check alone cannot see a symbolic link inside `recipes/` that
 * points elsewhere. This resolves the closest existing ancestor and confirms it
 * really is inside the content directory, and it refuses to write through a
 * symbolic link at the target itself. Symlinked ancestors are caught because
 * resolving them moves the real path outside the root.
 */
export async function assertRealPathWithin(root: string, target: string): Promise<void> {
  const existing = await nearestExistingPath(target);

  if (existing === target) {
    const stats = await lstat(target);
    if (stats.isSymbolicLink()) {
      throw new CmsError(
        'PATH_NOT_WRITABLE',
        `Refusing to write through the symbolic link ${target}.`,
      );
    }
  }

  const real = await realpath(existing);
  if (real !== root) assertWithin(root, real);
}
