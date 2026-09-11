import assert from 'node:assert/strict';
import test from 'node:test';
import { readFile, readdir, stat } from 'node:fs/promises';
import { join } from 'node:path';
import {
  deleteRecipe,
  inspectRecipeTree,
  recipeDirectory,
  recipeDocumentPath,
  recipeImagePath,
  readRecipeDocument,
  writeRecipeDocument,
  writeRecipeImage,
} from '../src/core/recipes.ts';
import { resolveContentPaths } from '../src/core/content-dir.ts';
import { createContentDirectory } from './fixtures.ts';
import { expectAsyncError, expectSyncError } from './assertions.ts';

test('the recipe tree reports documents, images, and invalid directory names', async (t) => {
  const fixture = await createContentDirectory({
    recipes: {
      'garlic-butter-pasta': '# Pasta\n',
      'mango-avocado-salsa-salad': '# Salad\n',
      'Not-A-Slug': '# Bad\n',
      'no-document': '',
    },
  });
  t.after(() => fixture.cleanup());

  await fixture.writeRecipe('garlic-butter-pasta', 'binary', 'hero.jpg');
  await fixture.writeRecipe('garlic-butter-pasta', 'notes', 'cook-notes.txt');
  const { rm } = await import('node:fs/promises');
  await rm(join(fixture.recipesDir, 'no-document', 'recipe.md'));

  const paths = await resolveContentPaths({ contentDir: fixture.root });
  const tree = await inspectRecipeTree(paths);

  assert.deepEqual(
    [...tree.entries.map((entry) => entry.slug)].sort(),
    ['Not-A-Slug', 'garlic-butter-pasta', 'mango-avocado-salsa-salad', 'no-document'].sort(),
  );

  const pasta = tree.entries.find((entry) => entry.slug === 'garlic-butter-pasta');
  assert.ok(pasta);
  assert.equal(pasta.validSlug, true);
  assert.equal(pasta.hasDocument, true);
  assert.deepEqual(pasta.images, ['hero.jpg']);

  const invalid = tree.entries.find((entry) => entry.slug === 'Not-A-Slug');
  assert.ok(invalid);
  assert.equal(invalid.validSlug, false);

  const missing = tree.entries.find((entry) => entry.slug === 'no-document');
  assert.ok(missing);
  assert.equal(missing.hasDocument, false);

  assert.deepEqual(tree.problems, []);
});

test('the recipe tree reports stray files and symbolic links instead of following them', async (t) => {
  const fixture = await createContentDirectory({ recipes: { real: '# Real\n' } });
  t.after(() => fixture.cleanup());

  const { writeFile, symlink } = await import('node:fs/promises');
  await writeFile(join(fixture.recipesDir, 'loose.md'), '# Loose\n');
  await symlink(join(fixture.recipesDir, 'real'), join(fixture.recipesDir, 'linked'), 'dir');

  const paths = await resolveContentPaths({ contentDir: fixture.root });
  const tree = await inspectRecipeTree(paths);

  assert.deepEqual(
    tree.entries.map((entry) => entry.slug),
    ['real'],
  );
  assert.equal(tree.problems.length, 2);
  assert.ok(tree.problems.some((problem) => problem.reason.includes('Only directories')));
  assert.ok(tree.problems.some((problem) => problem.reason.includes('Symbolic links')));
});

test('reading a missing recipe document reports not found', async (t) => {
  const fixture = await createContentDirectory();
  t.after(() => fixture.cleanup());

  const paths = await resolveContentPaths({ contentDir: fixture.root });
  await expectAsyncError('NOT_FOUND', () => readRecipeDocument(paths, 'absent-recipe'));
});

test('a recipe document can be created and then updated with its entity tag', async (t) => {
  const fixture = await createContentDirectory();
  t.after(() => fixture.cleanup());

  const paths = await resolveContentPaths({ contentDir: fixture.root });

  const created = await writeRecipeDocument(paths, 'new-recipe', '# New\n', { expectedEtag: null });
  assert.equal(created.exists, true);
  assert.ok(created.etag);

  const updated = await writeRecipeDocument(paths, 'new-recipe', '# Updated\n', {
    expectedEtag: created.etag,
  });
  assert.equal(updated.text, '# Updated\n');
  assert.notEqual(updated.etag, created.etag);

  const reread = await readRecipeDocument(paths, 'new-recipe');
  assert.equal(reread.text, '# Updated\n');
});

test('images are written into the recipe directory and non-images are refused', async (t) => {
  const fixture = await createContentDirectory({ recipes: { a: '# A\n' } });
  t.after(() => fixture.cleanup());

  const paths = await resolveContentPaths({ contentDir: fixture.root });
  const bytes = new Uint8Array([0x89, 0x50, 0x4e, 0x47]);

  const written = await writeRecipeImage(paths, 'a', 'hero.png', bytes, { expectedEtag: null });
  assert.equal(written.exists, true);
  assert.equal(written.size, bytes.byteLength);

  const stored = await readFile(join(fixture.recipesDir, 'a', 'hero.png'));
  assert.deepEqual([...stored], [...bytes]);

  await expectAsyncError('FILENAME_INVALID', () =>
    writeRecipeImage(paths, 'a', 'malicious.svg', bytes, { expectedEtag: null }),
  );
});

test('recipe paths reject traversal through an invalid slug', async (t) => {
  const fixture = await createContentDirectory();
  t.after(() => fixture.cleanup());

  const paths = await resolveContentPaths({ contentDir: fixture.root });

  for (const slug of ['../escape', 'a/b', 'Uppercase', '.hidden']) {
    expectSyncError('SLUG_INVALID', () => recipeDirectory(paths, slug));
    expectSyncError('SLUG_INVALID', () => recipeDocumentPath(paths, slug));
    expectSyncError('SLUG_INVALID', () => recipeImagePath(paths, slug, 'hero.jpg'));
  }
});

test('writing into a recipe directory that symlinks outside the collection is refused', async (t) => {
  const fixture = await createContentDirectory();
  t.after(() => fixture.cleanup());

  const outside = await createContentDirectory();
  t.after(() => outside.cleanup());

  const { symlink } = await import('node:fs/promises');
  await symlink(outside.recipesDir, join(fixture.recipesDir, 'sneaky'), 'dir');

  const paths = await resolveContentPaths({ contentDir: fixture.root });

  await expectAsyncError('PATH_ESCAPES_ROOT', () =>
    writeRecipeDocument(paths, 'sneaky', '# Escape\n', { expectedEtag: null }),
  );
});

test('deleting a recipe moves the whole directory into the manager trash', async (t) => {
  const fixture = await createContentDirectory({ recipes: { doomed: '# Doomed\n' } });
  t.after(() => fixture.cleanup());

  await fixture.writeRecipe('doomed', 'binary', 'hero.jpg');

  const paths = await resolveContentPaths({ contentDir: fixture.root });
  const result = await deleteRecipe(paths, 'doomed');

  assert.equal(result.slug, 'doomed');
  assert.ok(result.trashPath.startsWith(paths.trashDir));

  await assert.rejects(() => stat(join(fixture.recipesDir, 'doomed')));

  const trashed = await readdir(result.trashPath);
  assert.deepEqual(trashed.sort(), ['hero.jpg', 'recipe.md']);
  assert.equal(await readFile(join(result.trashPath, 'recipe.md'), 'utf8'), '# Doomed\n');
});

test('deleting a recipe that does not exist reports not found', async (t) => {
  const fixture = await createContentDirectory();
  t.after(() => fixture.cleanup());

  const paths = await resolveContentPaths({ contentDir: fixture.root });
  await expectAsyncError('NOT_FOUND', () => deleteRecipe(paths, 'absent-recipe'));
});
