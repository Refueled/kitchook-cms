import assert from 'node:assert/strict';
import test, { type TestContext } from 'node:test';
import { readFile, readdir, stat } from 'node:fs/promises';
import { join } from 'node:path';
import {
  deleteRecipe,
  deleteRecipeImage,
  inspectRecipeTree,
  recipeDirectory,
  recipeDocumentPath,
  recipeImagePath,
  readRecipeDocument,
  renameRecipe,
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

test('a README beside the recipes is expected rather than a problem', async (t) => {
  const fixture = await createContentDirectory({ recipes: { real: '# Real\n' } });
  t.after(() => fixture.cleanup());

  // Cookbooks commonly document the folder, including the generator's own
  // bundled examples, so reporting it would mean flagging a valid collection.
  const { writeFile } = await import('node:fs/promises');
  await writeFile(join(fixture.recipesDir, 'README.md'), '# Recipes\n');

  const paths = await resolveContentPaths({ contentDir: fixture.root });
  const tree = await inspectRecipeTree(paths);

  assert.deepEqual(tree.problems, []);
  assert.deepEqual(
    tree.entries.map((entry) => entry.slug),
    ['real'],
  );
});

test('other stray files are still reported', async (t) => {
  const fixture = await createContentDirectory({ recipes: { real: '# Real\n' } });
  t.after(() => fixture.cleanup());

  const { writeFile } = await import('node:fs/promises');
  await writeFile(join(fixture.recipesDir, 'notes.txt'), 'scratch\n');

  const paths = await resolveContentPaths({ contentDir: fixture.root });
  const tree = await inspectRecipeTree(paths);

  assert.equal(tree.problems.length, 1);
  assert.match(tree.problems[0]?.path ?? '', /notes\.txt$/);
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

async function etagOf(paths: Awaited<ReturnType<typeof resolveContentPaths>>, slug: string): Promise<string> {
  const snapshot = await readRecipeDocument(paths, slug);
  assert.ok(snapshot.etag);
  return snapshot.etag;
}

test('renaming moves the whole recipe directory', async (t) => {
  const fixture = await createContentDirectory({ recipes: { 'old-name': '# Old\n' } });
  t.after(() => fixture.cleanup());
  await fixture.writeRecipe('old-name', 'binary', 'hero.jpg');

  const paths = await resolveContentPaths({ contentDir: fixture.root });
  const result = await renameRecipe(paths, 'old-name', 'new-name', await etagOf(paths, 'old-name'));

  assert.deepEqual(result, { from: 'old-name', to: 'new-name' });
  await assert.rejects(() => stat(join(fixture.recipesDir, 'old-name')));

  const moved = await readdir(join(fixture.recipesDir, 'new-name'));
  assert.deepEqual(moved.sort(), ['hero.jpg', 'recipe.md']);
  assert.equal(await readFile(join(fixture.recipesDir, 'new-name', 'recipe.md'), 'utf8'), '# Old\n');
});

test('renaming refuses to overwrite an existing recipe', async (t) => {
  const fixture = await createContentDirectory({ recipes: { 'one': '# One\n', 'two': '# Two\n' } });
  t.after(() => fixture.cleanup());

  const paths = await resolveContentPaths({ contentDir: fixture.root });
  const etag = await etagOf(paths, 'one');

  await expectAsyncError('ALREADY_EXISTS', () => renameRecipe(paths, 'one', 'two', etag));

  // Both recipes are untouched.
  assert.equal(await readFile(join(fixture.recipesDir, 'one', 'recipe.md'), 'utf8'), '# One\n');
  assert.equal(await readFile(join(fixture.recipesDir, 'two', 'recipe.md'), 'utf8'), '# Two\n');
});

test('renaming a missing recipe reports not found', async (t) => {
  const fixture = await createContentDirectory();
  t.after(() => fixture.cleanup());

  const paths = await resolveContentPaths({ contentDir: fixture.root });
  await expectAsyncError('NOT_FOUND', () => renameRecipe(paths, 'absent', 'something', 'etag'));
});

test('renaming to the same slug is refused', async (t) => {
  const fixture = await createContentDirectory({ recipes: { 'a-recipe': '# A\n' } });
  t.after(() => fixture.cleanup());

  const paths = await resolveContentPaths({ contentDir: fixture.root });
  const etag = await etagOf(paths, 'a-recipe');

  await expectAsyncError('VALIDATION_FAILED', () => renameRecipe(paths, 'a-recipe', 'a-recipe', etag));
});

test('renaming requires a matching entity tag', async (t) => {
  const fixture = await createContentDirectory({ recipes: { 'a-recipe': '# A\n' } });
  t.after(() => fixture.cleanup());

  const paths = await resolveContentPaths({ contentDir: fixture.root });

  await expectAsyncError('VALIDATION_FAILED', () => renameRecipe(paths, 'a-recipe', 'b-recipe', null));
  await expectAsyncError('CONFLICT', () => renameRecipe(paths, 'a-recipe', 'b-recipe', '"stale"'));

  // The directory was not moved.
  assert.equal(await readFile(join(fixture.recipesDir, 'a-recipe', 'recipe.md'), 'utf8'), '# A\n');
});

test('renaming validates both slugs', async (t) => {
  const fixture = await createContentDirectory({ recipes: { 'a-recipe': '# A\n' } });
  t.after(() => fixture.cleanup());

  const paths = await resolveContentPaths({ contentDir: fixture.root });
  const etag = await etagOf(paths, 'a-recipe');

  expectSyncError('SLUG_INVALID', () => recipeDirectory(paths, '../escape'));
  await expectAsyncError('SLUG_INVALID', () => renameRecipe(paths, 'a-recipe', '../escape', etag));
  await expectAsyncError('SLUG_INVALID', () => renameRecipe(paths, 'a-recipe', 'Bad Slug', etag));
});

const WITH_IMAGE = '---\ntitle: With Image\nimage: hero.jpg\n---\n\n## Ingredients\n\n- a\n';

async function withImages(t: TestContext) {
  const fixture = await createContentDirectory({ recipes: { 'a-recipe': WITH_IMAGE } });
  t.after(() => fixture.cleanup());
  await fixture.writeRecipe('a-recipe', 'binary', 'hero.jpg');
  await fixture.writeRecipe('a-recipe', 'binary', 'extra.png');

  const paths = await resolveContentPaths({ contentDir: fixture.root });
  return { fixture, paths };
}

test('an unreferenced image can be deleted', async (t) => {
  const { fixture, paths } = await withImages(t);

  const result = await deleteRecipeImage(paths, 'a-recipe', 'extra.png', await etagOf(paths, 'a-recipe'));

  assert.deepEqual(result, { slug: 'a-recipe', name: 'extra.png' });
  await assert.rejects(() => stat(join(fixture.recipesDir, 'a-recipe', 'extra.png')));

  // The referenced image and the document are untouched.
  assert.equal((await stat(join(fixture.recipesDir, 'a-recipe', 'hero.jpg'))).isFile(), true);
  assert.equal(await readFile(join(fixture.recipesDir, 'a-recipe', 'recipe.md'), 'utf8'), WITH_IMAGE);
});

test('the image named by the frontmatter cannot be deleted', async (t) => {
  const { fixture, paths } = await withImages(t);
  const etag = await etagOf(paths, 'a-recipe');

  // A missing referenced image fails the build, so this is refused outright.
  await expectAsyncError('IN_USE', () => deleteRecipeImage(paths, 'a-recipe', 'hero.jpg', etag));

  assert.equal((await stat(join(fixture.recipesDir, 'a-recipe', 'hero.jpg'))).isFile(), true);
});

test('deleting a missing image reports not found', async (t) => {
  const { paths } = await withImages(t);
  const etag = await etagOf(paths, 'a-recipe');

  await expectAsyncError('NOT_FOUND', () =>
    deleteRecipeImage(paths, 'a-recipe', 'absent.png', etag),
  );
});

test('deleting an image requires a matching entity tag', async (t) => {
  const { fixture, paths } = await withImages(t);

  await expectAsyncError('VALIDATION_FAILED', () =>
    deleteRecipeImage(paths, 'a-recipe', 'extra.png', null),
  );
  await expectAsyncError('CONFLICT', () =>
    deleteRecipeImage(paths, 'a-recipe', 'extra.png', '"stale"'),
  );

  assert.equal((await stat(join(fixture.recipesDir, 'a-recipe', 'extra.png'))).isFile(), true);
});

test('an image cannot be deleted when the frontmatter cannot be checked', async (t) => {
  const fixture = await createContentDirectory({
    recipes: { 'a-recipe': '---\ntitle: X\nsurprise: true\n---\n\n- a\n' },
  });
  t.after(() => fixture.cleanup());
  await fixture.writeRecipe('a-recipe', 'binary', 'extra.png');

  const paths = await resolveContentPaths({ contentDir: fixture.root });
  const etag = await etagOf(paths, 'a-recipe');

  // Without a readable block the manager cannot tell whether the file is referenced.
  await expectAsyncError('VALIDATION_FAILED', () =>
    deleteRecipeImage(paths, 'a-recipe', 'extra.png', etag),
  );

  assert.equal((await stat(join(fixture.recipesDir, 'a-recipe', 'extra.png'))).isFile(), true);
});

test('only image files can be deleted from a recipe directory', async (t) => {
  const { paths } = await withImages(t);
  const etag = await etagOf(paths, 'a-recipe');

  await expectAsyncError('FILENAME_INVALID', () =>
    deleteRecipeImage(paths, 'a-recipe', 'recipe.md', etag),
  );
  await expectAsyncError('FILENAME_INVALID', () =>
    deleteRecipeImage(paths, 'a-recipe', '../escape.png', etag),
  );
});
