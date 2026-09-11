import assert from 'node:assert/strict';
import test, { type TestContext } from 'node:test';
import { lstat, mkdir, readdir, stat, symlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { emptyTrash, listTrash, removeTrashEntry } from '../src/core/trash.ts';
import { deleteRecipe, readRecipeDocument, renameRecipe } from '../src/core/recipes.ts';
import { resolveContentPaths, type ContentPaths } from '../src/core/content-dir.ts';
import { createContentDirectory, type ContentFixture } from './fixtures.ts';
import { expectAsyncError, expectSyncError } from './assertions.ts';

const RECIPE = '---\ntitle: One\n---\n\n## Ingredients\n\n- a\n';

interface TrashedHarness {
  fixture: ContentFixture;
  paths: ContentPaths;
}

async function withTrashedRecipe(t: TestContext): Promise<TrashedHarness> {
  const fixture = await createContentDirectory({ recipes: { one: RECIPE, two: RECIPE } });
  t.after(() => fixture.cleanup());

  const paths = await resolveContentPaths({ contentDir: fixture.root });
  await deleteRecipe(paths, 'one');

  return { fixture, paths };
}

test('an untouched collection has an empty trash', async (t) => {
  const fixture = await createContentDirectory({ recipes: { one: RECIPE } });
  t.after(() => fixture.cleanup());

  const paths = await resolveContentPaths({ contentDir: fixture.root });

  // A missing trash directory is normal and must not be an error.
  assert.deepEqual(await listTrash(paths), []);
});

test('a deleted recipe appears in the trash with its slug and time', async (t) => {
  const { paths } = await withTrashedRecipe(t);

  const entries = await listTrash(paths);
  assert.equal(entries.length, 1);

  const entry = entries[0];
  assert.ok(entry);
  assert.equal(entry.slug, 'one');
  assert.match(entry.name, /^one-\d{4}-\d{2}-\d{2}T/);
  assert.equal(entry.deletedAt !== null, true);
});

test('several deleted recipes list newest first', async (t) => {
  const fixture = await createContentDirectory({
    recipes: { alpha: RECIPE, beta: RECIPE, gamma: RECIPE },
  });
  t.after(() => fixture.cleanup());

  const paths = await resolveContentPaths({ contentDir: fixture.root });
  for (const slug of ['alpha', 'beta', 'gamma']) await deleteRecipe(paths, slug);

  const entries = await listTrash(paths);

  assert.deepEqual(
    entries.map((entry) => entry.slug).sort(),
    ['alpha', 'beta', 'gamma'],
  );

  // Names carry the timestamp, so descending name order is newest first.
  const names = entries.map((entry) => entry.name);
  assert.deepEqual(names, [...names].sort((left, right) => right.localeCompare(left, 'en')));
});

test('nested content is recovered intact from the trash', async (t) => {
  const fixture = await createContentDirectory({ recipes: { one: RECIPE } });
  t.after(() => fixture.cleanup());
  await fixture.writeRecipe('one', 'binary', 'hero.jpg');

  const paths = await resolveContentPaths({ contentDir: fixture.root });
  await deleteRecipe(paths, 'one');

  const entry = (await listTrash(paths))[0];
  assert.ok(entry);

  const contents = await readdir(join(paths.trashDir, entry.name));
  assert.deepEqual(contents.sort(), ['hero.jpg', 'recipe.md']);
});

test('one trash entry can be removed without touching the others', async (t) => {
  const fixture = await createContentDirectory({ recipes: { one: RECIPE, two: RECIPE } });
  t.after(() => fixture.cleanup());

  const paths = await resolveContentPaths({ contentDir: fixture.root });
  await deleteRecipe(paths, 'one');
  await deleteRecipe(paths, 'two');

  const entries = await listTrash(paths);
  assert.equal(entries.length, 2);

  const target = entries[0];
  assert.ok(target);
  assert.deepEqual(await removeTrashEntry(paths, target.name), { name: target.name });

  const remaining = await listTrash(paths);
  assert.equal(remaining.length, 1);
  assert.notEqual(remaining[0]?.name, target.name);
});

test('removing a trash entry that does not exist reports not found', async (t) => {
  const { paths } = await withTrashedRecipe(t);

  await expectAsyncError('NOT_FOUND', () => removeTrashEntry(paths, 'not-a-real-entry'));
});

test('a trash entry name cannot escape the trash directory', async (t) => {
  const fixture = await createContentDirectory({ recipes: { one: RECIPE } });
  t.after(() => fixture.cleanup());

  const paths = await resolveContentPaths({ contentDir: fixture.root });

  for (const name of ['../escape', 'nested/entry', '..', '.', '']) {
    await expectAsyncError('FILENAME_INVALID', () => removeTrashEntry(paths, name));
  }
});

test('a symbolic link in the trash is refused rather than followed', async (t) => {
  const fixture = await createContentDirectory({ recipes: { one: RECIPE } });
  t.after(() => fixture.cleanup());

  const paths = await resolveContentPaths({ contentDir: fixture.root });
  await mkdir(paths.trashDir, { recursive: true });

  const precious = join(fixture.root, 'precious.txt');
  await writeFile(precious, 'keep me');
  await symlink(precious, join(paths.trashDir, 'linked-entry'), 'file');

  await expectAsyncError('PATH_NOT_WRITABLE', () => removeTrashEntry(paths, 'linked-entry'));

  // Both the link and its target are untouched.
  assert.equal((await stat(precious)).isFile(), true);
  assert.equal((await lstat(join(paths.trashDir, 'linked-entry'))).isSymbolicLink(), true);
});

test('emptying the trash removes everything and reports the count', async (t) => {
  const fixture = await createContentDirectory({
    recipes: { alpha: RECIPE, beta: RECIPE, gamma: RECIPE },
  });
  t.after(() => fixture.cleanup());

  const paths = await resolveContentPaths({ contentDir: fixture.root });
  for (const slug of ['alpha', 'beta', 'gamma']) await deleteRecipe(paths, slug);

  assert.equal((await listTrash(paths)).length, 3);
  assert.deepEqual(await emptyTrash(paths), { removed: 3 });
  assert.deepEqual(await listTrash(paths), []);
});

test('emptying an empty trash is not an error', async (t) => {
  const fixture = await createContentDirectory({ recipes: { one: RECIPE } });
  t.after(() => fixture.cleanup());

  const paths = await resolveContentPaths({ contentDir: fixture.root });
  assert.deepEqual(await emptyTrash(paths), { removed: 0 });
});

test('a rename moves the recipe without trashing anything', async (t) => {
  const fixture = await createContentDirectory({ recipes: { 'old-name': RECIPE } });
  t.after(() => fixture.cleanup());

  const paths = await resolveContentPaths({ contentDir: fixture.root });
  const document = await readRecipeDocument(paths, 'old-name');
  assert.ok(document.etag);

  await renameRecipe(paths, 'old-name', 'new-name', document.etag);

  assert.deepEqual(await listTrash(paths), []);
  assert.equal((await readdir(fixture.recipesDir)).includes('new-name'), true);
});
