import { lstat, realpath } from 'node:fs/promises';
import { join } from 'node:path';
import type { ContentPaths } from './content-dir.ts';
import { isCmsError } from './errors.ts';
import { readInstanceConfig } from './instance-config.ts';
import {
  RECIPE_DOCUMENT_NAME,
  assertImageFileName,
  assertRealPathWithin,
  assertWithin,
} from './paths.ts';
import {
  inspectRecipeTree,
  type RecipeDirectoryEntry,
  type RecipeTreeProblem,
} from './recipes.ts';

export interface DoctorRecipeEntry extends RecipeDirectoryEntry {
  /** Why the recipe's referenced image is invalid, missing, or unsafe. */
  imageError: string | null;
}

export interface DoctorReport {
  contentDir: string;
  title: string;
  description: string;
  canonicalOrigin: string | null;
  recipes: DoctorRecipeEntry[];
  problems: RecipeTreeProblem[];
  ok: boolean;
}

interface ImageCheckResult {
  imageError: string | null;
  problem: RecipeTreeProblem | null;
}

const NO_IMAGE_ISSUE: ImageCheckResult = { imageError: null, problem: null };

async function checkSymlinkTarget(root: string, imagePath: string, safeName: string): Promise<string> {
  try {
    const resolved = await realpath(imagePath);
    assertWithin(root, resolved);
  } catch (error) {
    if (isCmsError(error) && error.code === 'PATH_ESCAPES_ROOT') {
      return `Referenced image "${safeName}" is a symbolic link pointing outside the content directory.`;
    }
    const code = (error as NodeJS.ErrnoException).code;
    if (code === 'ENOENT') {
      return `Referenced image "${safeName}" is a broken symbolic link and will not be followed.`;
    }
  }

  return `Referenced image "${safeName}" is a symbolic link and will not be followed.`;
}

async function checkRecipeImage(
  paths: ContentPaths,
  entry: RecipeDirectoryEntry,
): Promise<ImageCheckResult> {
  const image = entry.frontmatter?.image;
  if (image === null || image === undefined) return NO_IMAGE_ISSUE;

  const recipeDir = join(paths.recipesDir, entry.slug);
  const documentPath = join(recipeDir, RECIPE_DOCUMENT_NAME);

  try {
    assertWithin(paths.recipesDir, recipeDir);
    await assertRealPathWithin(paths.root, recipeDir);
  } catch (error) {
    if (!isCmsError(error)) throw error;
    const reason = `Recipe directory is unsafe to inspect: ${error.message}`;
    return { imageError: reason, problem: { path: recipeDir, reason } };
  }

  let safeName: string;
  try {
    safeName = assertImageFileName(image);
  } catch (error) {
    if (!isCmsError(error)) throw error;
    const reason = `Unsafe image reference "${image}": ${error.message}`;
    return { imageError: reason, problem: { path: documentPath, reason } };
  }

  const imagePath = join(recipeDir, safeName);

  try {
    assertWithin(recipeDir, imagePath);
    assertWithin(paths.root, imagePath);
  } catch (error) {
    if (!isCmsError(error)) throw error;
    const reason = `Unsafe image reference "${image}": ${error.message}`;
    return { imageError: reason, problem: { path: documentPath, reason } };
  }

  let stats;
  try {
    stats = await lstat(imagePath);
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code === 'ENOENT' || code === 'ENOTDIR') {
      const reason = `Referenced image "${safeName}" is missing.`;
      return { imageError: reason, problem: { path: imagePath, reason } };
    }
    throw error;
  }

  if (stats.isSymbolicLink()) {
    const reason = await checkSymlinkTarget(paths.root, imagePath, safeName);
    return { imageError: reason, problem: { path: imagePath, reason } };
  }

  if (!stats.isFile()) {
    const reason = `Referenced image "${safeName}" is not a regular file.`;
    return { imageError: reason, problem: { path: imagePath, reason } };
  }

  try {
    await assertRealPathWithin(paths.root, imagePath);
  } catch (error) {
    if (!isCmsError(error)) throw error;
    const reason = `Unsafe image reference "${safeName}": ${error.message}`;
    return { imageError: reason, problem: { path: imagePath, reason } };
  }

  // `lstat` is case-insensitive on Windows and macOS; checking the directory
  // listing catches casing mismatches that fail on case-sensitive builds.
  if (!entry.images.includes(safeName)) {
    const reason = `Referenced image "${safeName}" is missing (filename casing does not match).`;
    return { imageError: reason, problem: { path: imagePath, reason } };
  }

  return NO_IMAGE_ISSUE;
}

/**
 * Validate a content directory's configuration, recipe tree, frontmatter, and
 * referenced images without modifying any files or following symbolic links.
 */
export async function runDoctor(paths: ContentPaths): Promise<DoctorReport> {
  const { config } = await readInstanceConfig(paths);
  const tree = await inspectRecipeTree(paths);
  const problems: RecipeTreeProblem[] = [...tree.problems];
  const recipes: DoctorRecipeEntry[] = [];

  for (const entry of tree.entries) {
    if (entry.hasDocument && entry.frontmatterError !== null) {
      problems.push({
        path: join(paths.recipesDir, entry.slug, RECIPE_DOCUMENT_NAME),
        reason: `Invalid frontmatter: ${entry.frontmatterError}`,
      });
    }

    const imageCheck = await checkRecipeImage(paths, entry);
    if (imageCheck.problem !== null) {
      problems.push(imageCheck.problem);
    }

    recipes.push({
      ...entry,
      imageError: imageCheck.imageError,
    });
  }

  const ok =
    problems.length === 0 &&
    recipes.length > 0 &&
    recipes.every(
      (entry) =>
        entry.validSlug &&
        entry.hasDocument &&
        entry.frontmatterError === null &&
        entry.imageError === null,
    );

  return {
    contentDir: paths.root,
    title: config.title,
    description: config.description,
    canonicalOrigin: config.canonicalOrigin ?? null,
    recipes,
    problems,
    ok,
  };
}
