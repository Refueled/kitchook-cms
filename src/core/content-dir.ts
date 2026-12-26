import { stat, realpath } from 'node:fs/promises';
import { isAbsolute, join, resolve } from 'node:path';
import { CmsError } from './errors.ts';
import {
  assertRealPathWithin,
  CMS_STATE_DIR_NAME,
  INSTANCE_CONFIG_NAME,
  RECIPES_DIR_NAME,
  TRASH_DIR_NAME,
} from './paths.ts';

/** Absolute, fully resolved locations inside one content directory. */
export interface ContentPaths {
  /** Real path of the content directory itself. */
  root: string;
  configFile: string;
  recipesDir: string;
  stateDir: string;
  trashDir: string;
}

export interface ResolveOptions {
  /** Explicit selection, for example from `--content-dir`. */
  contentDir?: string;
  /** Defaults to `process.env`; injected in tests. */
  env?: Record<string, string | undefined>;
  /** Defaults to `process.cwd()`; injected in tests. */
  cwd?: string;
}

/**
 * Selection order mirrors the generator exactly so the same environment
 * variable points both tools at the same collection: explicit flag, then
 * `KITCHOOK_CONTENT_DIR`, then the working directory.
 */
export function requestedContentRoot(options: ResolveOptions = {}): string {
  const env = options.env ?? process.env;
  const cwd = options.cwd ?? process.cwd();
  const candidate = options.contentDir ?? env.KITCHOOK_CONTENT_DIR ?? cwd;

  return isAbsolute(candidate) ? candidate : resolve(cwd, candidate);
}

/** Never treat a linked directory (even one pointing at live recipes) as disposable trash. */
export async function assertTrashPaths(paths: ContentPaths): Promise<void> {
  await assertRealPathWithin(paths.root, paths.stateDir);
  await assertRealPathWithin(paths.root, paths.trashDir);
}

async function requireDirectory(path: string, describe: string): Promise<void> {
  let stats;
  try {
    stats = await stat(path);
  } catch (error) {
    throw new CmsError('CONTENT_DIR_INVALID', `${describe} is missing: ${path}`, { cause: error });
  }

  if (!stats.isDirectory()) {
    throw new CmsError('CONTENT_DIR_INVALID', `${describe} is not a directory: ${path}`);
  }
}

async function requireFile(path: string, describe: string): Promise<void> {
  let stats;
  try {
    stats = await stat(path);
  } catch (error) {
    throw new CmsError('CONTENT_DIR_INVALID', `${describe} is missing: ${path}`, { cause: error });
  }

  if (!stats.isFile()) {
    throw new CmsError('CONTENT_DIR_INVALID', `${describe} is not a regular file: ${path}`);
  }
}

/**
 * Resolve and validate a content directory.
 *
 * Resolution happens against {@link requestedContentRoot} and the result is
 * `realpath`-ed, so every later containment check compares against a root with
 * no symbolic links in it. Only structure is checked here; the instance
 * configuration is parsed separately so this stays a pure filesystem concern.
 */
export async function resolveContentPaths(options: ResolveOptions = {}): Promise<ContentPaths> {
  const requested = requestedContentRoot(options);

  let root: string;
  try {
    root = await realpath(requested);
  } catch (error) {
    throw new CmsError('CONTENT_DIR_INVALID', `Content directory does not exist: ${requested}`, {
      cause: error,
    });
  }

  await requireDirectory(root, 'Content directory');
  await assertRealPathWithin(root, join(root, INSTANCE_CONFIG_NAME));
  await requireFile(join(root, INSTANCE_CONFIG_NAME), `Instance configuration`);

  const recipesDir = join(root, RECIPES_DIR_NAME);
  await assertRealPathWithin(root, recipesDir);
  await requireDirectory(recipesDir, `${RECIPES_DIR_NAME}/`);

  const stateDir = join(root, CMS_STATE_DIR_NAME);

  return {
    root,
    configFile: join(root, INSTANCE_CONFIG_NAME),
    recipesDir,
    stateDir,
    trashDir: join(stateDir, TRASH_DIR_NAME),
  };
}
