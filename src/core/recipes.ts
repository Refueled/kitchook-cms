import { mkdir, readdir, rename, stat, unlink } from 'node:fs/promises';
import { join } from 'node:path';
import { isValidRecipeSlug } from '@kitchook/recipe-schema';
import { CmsError } from './errors.ts';
import {
  RECIPES_README_NAME,
  RECIPE_DOCUMENT_NAME,
  assertImageFileName,
  assertRealPathWithin,
  assertValidSlug,
  assertWritable,
} from './paths.ts';
import {
  readFileSnapshot,
  readTextFileSnapshot,
  writeBinaryFile,
  writeTextFile,
  assertUnchanged,
  type FileSnapshot,
  type TextFileSnapshot,
  type WriteOptions,
} from './file-store.ts';
import {
  applyFrontmatterPatch,
  joinRecipeDocument,
  parseFrontmatter,
  readFrontmatter,
  splitRecipeDocument,
  splitSuffix,
  toFrontmatterView,
  type FrontmatterPatch,
  type FrontmatterView,
} from './frontmatter.ts';
import {
  parseBody,
  parseSectionContent,
  serializeBody,
  type BodySection,
  type BodySectionContent,
} from './recipe-body.ts';
import { assertTrashPaths, type ContentPaths } from './content-dir.ts';

const IMAGE_EXTENSION = /\.(?:avif|gif|jpe?g|png|webp)$/i;

export interface RecipeDirectoryEntry {
  slug: string;
  validSlug: boolean;
  hasDocument: boolean;
  images: string[];
  /** Parsed frontmatter, or `null` when there is no document or it is invalid. */
  frontmatter: FrontmatterView | null;
  /** Why the frontmatter could not be read, when applicable. */
  frontmatterError: string | null;
}

/** Something in `recipes/` the manager refuses to interpret. */
export interface RecipeTreeProblem {
  path: string;
  reason: string;
}

export interface RecipeTree {
  entries: RecipeDirectoryEntry[];
  problems: RecipeTreeProblem[];
}

export function isImageFileName(name: string): boolean {
  return IMAGE_EXTENSION.test(name);
}

/** Recipe directory for a slug that has already been validated by the caller. */
function directoryFor(paths: ContentPaths, name: string): string {
  return join(paths.recipesDir, name);
}

export function recipeDirectory(paths: ContentPaths, slug: string): string {
  return directoryFor(paths, assertValidSlug(slug));
}

export function recipeDocumentPath(paths: ContentPaths, slug: string): string {
  return join(recipeDirectory(paths, slug), RECIPE_DOCUMENT_NAME);
}

export function recipeImagePath(paths: ContentPaths, slug: string, fileName: string): string {
  return join(recipeDirectory(paths, slug), assertImageFileName(fileName));
}

/**
 * Read the recipe tree without throwing on oddities, so a dashboard can show
 * exactly what the generator would object to. Symbolic links are reported
 * rather than followed: the build may resolve them, but the manager never
 * writes through one.
 */
export async function inspectRecipeTree(paths: ContentPaths): Promise<RecipeTree> {
  const entries: RecipeDirectoryEntry[] = [];
  const problems: RecipeTreeProblem[] = [];
  const top = await readdir(paths.recipesDir, { withFileTypes: true });

  for (const entry of top) {
    const path = join(paths.recipesDir, entry.name);

    if (entry.isSymbolicLink()) {
      problems.push({ path, reason: 'Symbolic links are not followed.' });
      continue;
    }

    if (!entry.isDirectory()) {
      // A README beside the recipe directories documents the folder, which the
      // generator ignores. Flagging it would mean reporting a problem on a
      // perfectly valid collection.
      if (entry.name === RECIPES_README_NAME) continue;

      problems.push({ path, reason: `Only directories belong directly in recipes/.` });
      continue;
    }

    if (entry.name.startsWith('.')) continue;

    const contents = await readdir(path, { withFileTypes: true });
    const files = contents.filter((child) => child.isFile()).map((child) => child.name);
    const hasDocument = files.includes(RECIPE_DOCUMENT_NAME);

    // One unreadable recipe must not break the whole listing, so the failure is
    // reported per entry and the dashboard can surface it on that card.
    let frontmatter: FrontmatterView | null = null;
    let frontmatterError: string | null = null;

    if (hasDocument) {
      const document = await readTextFileSnapshot(join(path, RECIPE_DOCUMENT_NAME));
      const read = readFrontmatter(document.text ?? '');
      frontmatter = read.view;
      frontmatterError = read.error;
    }

    entries.push({
      slug: entry.name,
      validSlug: isValidRecipeSlug(entry.name),
      hasDocument,
      images: files.filter(isImageFileName).sort(),
      frontmatter,
      frontmatterError,
    });
  }

  entries.sort((left, right) => left.slug.localeCompare(right.slug, 'en'));

  return { entries, problems };
}

/** Image file names already present in a recipe directory, sorted. */
export async function listRecipeImages(paths: ContentPaths, slug: string): Promise<string[]> {
  const contents = await readdir(recipeDirectory(paths, slug), { withFileTypes: true });

  return contents
    .filter((entry) => entry.isFile() && isImageFileName(entry.name))
    .map((entry) => entry.name)
    .sort();
}

export async function readRecipeDocument(
  paths: ContentPaths,
  slug: string,
): Promise<TextFileSnapshot> {
  const path = recipeDocumentPath(paths, slug);
  const snapshot = await readTextFileSnapshot(path);

  if (!snapshot.exists || snapshot.text === null) {
    throw new CmsError('NOT_FOUND', `Recipe "${slug}" has no ${RECIPE_DOCUMENT_NAME}.`);
  }

  return snapshot;
}

/**
 * Write `recipe.md`. `options.expectedEtag` of `null` creates a new recipe and
 * fails if one already exists; passing the etag from a prior read updates it
 * and fails if anything changed in the meantime. A missing recipe directory is
 * created, which is how a new recipe comes into being.
 */
export async function writeRecipeDocument(
  paths: ContentPaths,
  slug: string,
  text: string,
  options: WriteOptions,
): Promise<TextFileSnapshot> {
  return writeTextFile(paths.root, recipeDocumentPath(paths, slug), text, options);
}

interface PatchResult {
  slug: string;
  etag: string | null;
  /** False when the patch changed nothing, in which case the file was not rewritten. */
  changed: boolean;
}

export interface PatchedFrontmatter extends PatchResult {
  frontmatter: FrontmatterView;
}

export interface PatchedBody extends PatchResult {
  sections: BodySection[];
}

/** All structured edits use a single snapshot and commit only the finished document. */
async function prepareRecipePatch(paths: ContentPaths, slug: string, expectedEtag: string | null) {
  const current = await readRecipeDocument(paths, slug);
  // Check even for a no-op. The file store checks again before replacing the file.
  assertUnchanged(current, expectedEtag);
  const parts = splitRecipeDocument(current.text ?? '');

  async function save(changes: { source?: string; body?: string }): Promise<PatchResult> {
    const { source = parts.source, body = parts.body } = changes;
    if (source === parts.source && body === parts.body) {
      return { slug, etag: current.etag, changed: false };
    }

    const { closer } = splitSuffix(parts);
    // One-line YAML has no internal newline to infer its style from.
    const yaml = !parts.source.includes('\n') && parts.prefix.endsWith('\r\n')
      ? source.replace(/\r?\n/g, '\r\n') : source;
    const text = joinRecipeDocument(parts.prefix, yaml, closer + body);
    const written = await writeTextFile(paths.root, current.path, text, { expectedEtag });
    return { slug, etag: written.etag, changed: true };
  }

  return { source: parts.source, body: parts.body, save };
}

/**
 * Apply a frontmatter patch while preserving everything the patch does not
 * mention.
 *
 * The body, the delimiters, untouched keys, and any comments or quoting in the
 * YAML block all survive, because the patch is applied through the document API
 * rather than re-serializing a plain object. A patch that changes nothing is
 * detected and skipped entirely, so an accidental save leaves no diff and does
 * not even update the file's timestamp.
 */
export async function patchRecipeFrontmatter(
  paths: ContentPaths,
  slug: string,
  patch: FrontmatterPatch,
  expectedEtag: string | null,
): Promise<PatchedFrontmatter> {
  const recipe = await prepareRecipePatch(paths, slug, expectedEtag);
  const source = applyFrontmatterPatch(recipe.source, patch);
  const frontmatter = toFrontmatterView(parseFrontmatter(source));
  return { ...(await recipe.save({ source })), frontmatter };
}

/**
 * Sections are addressed by their position in the document. A section whose
 * shape the parser could not recognise is exposed as raw Markdown and may only
 * be edited as raw Markdown, so an edit can never silently restructure it.
 */
function applyBodyPatch(
  slug: string,
  body: string,
  patch: Record<string, unknown>,
): { body: string; sections: BodySection[] } {
  const parsed = parseBody(body);

  const updates = new Map<number, BodySectionContent>();

  for (const [key, value] of Object.entries(patch)) {
    const index = Number(key);

    if (!Number.isSafeInteger(index) || index < 0 || String(index) !== key) {
      throw new CmsError(
        'VALIDATION_FAILED',
        `Body patches are keyed by section index; received "${key}".`,
      );
    }

    const section = parsed.sections[index];
    if (section === undefined) {
      throw new CmsError('VALIDATION_FAILED', `Recipe "${slug}" has no section ${index}.`);
    }

    updates.set(index, parseSectionContent(section, value));
  }

  const nextBody = serializeBody(parsed, updates);
  const sections = nextBody === body ? parsed.sections : parseBody(nextBody).sections;
  return { body: nextBody, sections };
}

/** Apply a body patch without re-rendering or validating the frontmatter. */
export async function patchRecipeBody(
  paths: ContentPaths,
  slug: string,
  patch: Record<string, unknown>,
  expectedEtag: string | null,
): Promise<PatchedBody> {
  const recipe = await prepareRecipePatch(paths, slug, expectedEtag);
  const { body, sections } = applyBodyPatch(slug, recipe.body, patch);
  return { ...(await recipe.save({ body })), sections };
}

/** Validate both halves before a single atomic replacement of recipe.md. */
export async function patchRecipe(
  paths: ContentPaths,
  slug: string,
  patch: { fields: FrontmatterPatch; sections: Record<string, unknown> },
  expectedEtag: string | null,
): Promise<PatchedFrontmatter & PatchedBody> {
  const recipe = await prepareRecipePatch(paths, slug, expectedEtag);
  // A body-only edit must not normalize even unusually formatted YAML.
  const source = Object.keys(patch.fields).length === 0
    ? recipe.source
    : applyFrontmatterPatch(recipe.source, patch.fields);
  const frontmatter = toFrontmatterView(parseFrontmatter(source));
  const { body, sections } = applyBodyPatch(slug, recipe.body, patch.sections);
  return { ...(await recipe.save({ source, body })), frontmatter, sections };
}

export async function writeRecipeImage(
  paths: ContentPaths,
  slug: string,
  fileName: string,
  data: Uint8Array,
  options: WriteOptions,
): Promise<FileSnapshot> {
  return writeBinaryFile(paths.root, recipeImagePath(paths, slug, fileName), data, options);
}

export interface DeletedImage {
  slug: string;
  name: string;
}

/**
 * Permanently remove an image from a recipe directory.
 *
 * Two situations are refused rather than risked. An image named by the recipe's
 * `image` field cannot be deleted, because the generator fails a build when the
 * referenced file is missing, so that field must be cleared first. And a recipe
 * whose frontmatter does not parse cannot be checked at all, so deletion is
 * refused instead of possibly leaving a dangling reference.
 *
 * The precondition is the recipe document's entity tag, which proves the caller
 * is looking at the current recipe. Image bytes change only through an explicit
 * upload, which is itself guarded by the image's own tag.
 */
export async function deleteRecipeImage(
  paths: ContentPaths,
  slug: string,
  fileName: string,
  expectedEtag: string | null,
): Promise<DeletedImage> {
  const path = recipeImagePath(paths, slug, fileName);

  if (expectedEtag === null) {
    throw new CmsError(
      'VALIDATION_FAILED',
      'Deleting an image requires the entity tag from a prior read of the recipe.',
    );
  }

  const document = await readTextFileSnapshot(recipeDocumentPath(paths, slug));

  if (!document.exists) {
    throw new CmsError('NOT_FOUND', `Recipe "${slug}" has no ${RECIPE_DOCUMENT_NAME}.`);
  }

  assertUnchanged(document, expectedEtag);

  const read = readFrontmatter(document.text ?? '');
  if (read.error !== null) {
    throw new CmsError(
      'VALIDATION_FAILED',
      `Recipe "${slug}" frontmatter does not parse, so its image references cannot be checked: ${read.error}`,
    );
  }

  if (read.view?.image === fileName) {
    // A state conflict rather than a failed precondition: the request is
    // well-formed and current, it simply contradicts what the recipe says.
    throw new CmsError(
      'IN_USE',
      `"${fileName}" is the recipe's image. Clear the image field before deleting the file, because a missing referenced image fails the build.`,
    );
  }

  await assertRealPathWithin(paths.root, path);

  const snapshot = await readFileSnapshot(path);
  if (!snapshot.exists) {
    throw new CmsError('NOT_FOUND', `Image "${fileName}" was not found in recipe "${slug}".`);
  }

  await unlink(path);

  return { slug, name: fileName };
}

export interface RenamedRecipe {
  from: string;
  to: string;
}

/**
 * Rename a recipe directory, which is also its published URL.
 *
 * The recipe must exist, its document must be unchanged since it was read, and
 * the destination must not already hold a recipe. Nothing overwrites anything:
 * a collision is an error rather than a merge.
 *
 * The old URL stops existing. Recipe aliases feed search only, so nothing in the
 * content can preserve an existing link, which is why this is a deliberate
 * action rather than a rename-on-title-change convenience.
 */
export async function renameRecipe(
  paths: ContentPaths,
  slug: string,
  nextSlug: string,
  expectedEtag: string | null,
): Promise<RenamedRecipe> {
  const from = recipeDirectory(paths, slug);
  const to = recipeDirectory(paths, nextSlug);

  if (slug === nextSlug) {
    throw new CmsError('VALIDATION_FAILED', `Recipe "${slug}" already has that slug.`);
  }

  if (expectedEtag === null) {
    throw new CmsError(
      'VALIDATION_FAILED',
      'Renaming requires the entity tag from a prior read, so the recipe cannot be renamed blind.',
    );
  }

  const document = await readTextFileSnapshot(recipeDocumentPath(paths, slug));

  if (!document.exists) {
    throw new CmsError('NOT_FOUND', `Recipe "${slug}" has no ${RECIPE_DOCUMENT_NAME}.`);
  }

  assertUnchanged(document, expectedEtag);

  let destination;
  try {
    destination = await stat(to);
  } catch {
    destination = null;
  }

  if (destination !== null) {
    throw new CmsError('ALREADY_EXISTS', `A recipe already exists at "${nextSlug}".`);
  }

  assertWritable(paths.root, to);
  await assertRealPathWithin(paths.root, to);

  await rename(from, to);

  return { from: slug, to: nextSlug };
}

/**
 * Soft delete: move the whole recipe directory into the manager's own state
 * directory rather than removing it. Git remains the real safety net, but an
 * uncommitted recipe is still recoverable from here.
 */
export async function deleteRecipe(
  paths: ContentPaths,
  slug: string,
  expectedEtag?: string | null,
): Promise<{ slug: string; trashPath: string }> {
  const directory = recipeDirectory(paths, slug);
  await assertRealPathWithin(paths.root, directory);
  await assertTrashPaths(paths);

  let stats;
  try {
    stats = await stat(directory);
  } catch (error) {
    throw new CmsError('NOT_FOUND', `Recipe "${slug}" does not exist.`, { cause: error });
  }

  if (!stats.isDirectory()) {
    throw new CmsError('NOT_FOUND', `Recipe "${slug}" is not a directory.`);
  }

  if (expectedEtag !== undefined) {
    assertUnchanged(await readRecipeDocument(paths, slug), expectedEtag);
  }

  const trashName = `${slug}-${new Date().toISOString().replace(/[:.]/g, '-')}`;
  const trashPath = join(paths.trashDir, trashName);

  assertWritable(paths.root, trashPath);
  await mkdir(paths.trashDir, { recursive: true });
  await rename(directory, trashPath);

  return { slug, trashPath };
}
