import assert from 'node:assert/strict';
import test, { type TestContext } from 'node:test';
import { lstat, mkdir, readFile, readdir, stat, symlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { emptyTrash, listTrash, removeTrashEntry, restoreTrashEntry } from '../src/core/trash.ts';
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
  for (const name of ['gamma-2026-01-01T00-00-00-000Z', 'alpha-2026-02-01T00-00-00-000Z', 'beta-2026-03-01T00-00-00-000Z']) {
    await mkdir(join(paths.trashDir, name), { recursive: true });
  }
  const entries = await listTrash(paths);
  assert.deepEqual(entries.map((entry) => entry.slug), ['beta', 'alpha', 'gamma']);
});

test('a linked trash directory cannot expose or remove live recipes', async (t) => {
  const fixture = await createContentDirectory({ recipes: { one: RECIPE } });
  t.after(() => fixture.cleanup());
  const paths = await resolveContentPaths({ contentDir: fixture.root });
  await mkdir(paths.stateDir, { recursive: true });
  await symlink(paths.recipesDir, paths.trashDir, 'junction');
  await expectAsyncError('PATH_NOT_WRITABLE', () => listTrash(paths));
  await expectAsyncError('PATH_NOT_WRITABLE', () => emptyTrash(paths));
  await expectAsyncError('PATH_NOT_WRITABLE', () => removeTrashEntry(paths, 'one'));
  await expectAsyncError('PATH_NOT_WRITABLE', () => restoreTrashEntry(paths, 'one', 'another'));
  await expectAsyncError('PATH_NOT_WRITABLE', () => deleteRecipe(paths, 'one'));
  assert.equal(await readFile(join(paths.recipesDir, 'one', 'recipe.md'), 'utf8'), RECIPE);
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

test('restoring a trashed recipe puts it back under its recorded slug', async (t) => {
  const fixture = await createContentDirectory({ recipes: { one: RECIPE } });
  t.after(() => fixture.cleanup());
  await fixture.writeRecipe('one', 'binary', 'hero.jpg');

  const paths = await resolveContentPaths({ contentDir: fixture.root });
  await deleteRecipe(paths, 'one');

  const entry = (await listTrash(paths))[0];
  assert.ok(entry);

  assert.deepEqual(await restoreTrashEntry(paths, entry.name), {
    from: entry.name,
    slug: 'one',
  });

  // The recipe and its image are back, and the trash is empty.
  assert.deepEqual(await listTrash(paths), []);
  assert.deepEqual(
    (await readdir(join(fixture.recipesDir, 'one'))).sort(),
    ['hero.jpg', 'recipe.md'],
  );
  assert.equal(await readFile(join(fixture.recipesDir, 'one', 'recipe.md'), 'utf8'), RECIPE);
});

test('restoring refuses to overwrite a recipe that now holds the slug', async (t) => {
  const fixture = await createContentDirectory({ recipes: { one: RECIPE } });
  t.after(() => fixture.cleanup());

  const paths = await resolveContentPaths({ contentDir: fixture.root });
  await deleteRecipe(paths, 'one');

  // A new recipe takes the slug while the old one sits in the trash.
  await writeFile(join(fixture.root, 'placeholder'), 'x');
  const replacement = join(fixture.recipesDir, 'one');
  await mkdir(replacement, { recursive: true });
  await writeFile(join(replacement, 'recipe.md'), '---\ntitle: Replacement\n---\n\n- b\n');

  const entry = (await listTrash(paths))[0];
  assert.ok(entry);

  await expectAsyncError('ALREADY_EXISTS', () => restoreTrashEntry(paths, entry.name));

  // The live recipe is untouched and the trashed one is still recoverable.
  assert.equal(
    await readFile(join(replacement, 'recipe.md'), 'utf8'),
    '---\ntitle: Replacement\n---\n\n- b\n',
  );
  assert.equal((await listTrash(paths)).length, 1);
});

test('a collision can be resolved by restoring under a different slug', async (t) => {
  const fixture = await createContentDirectory({ recipes: { one: RECIPE } });
  t.after(() => fixture.cleanup());

  const paths = await resolveContentPaths({ contentDir: fixture.root });
  await deleteRecipe(paths, 'one');

  const replacement = join(fixture.recipesDir, 'one');
  await mkdir(replacement, { recursive: true });
  await writeFile(join(replacement, 'recipe.md'), '---\ntitle: Replacement\n---\n\n- b\n');

  const entry = (await listTrash(paths))[0];
  assert.ok(entry);

  assert.deepEqual(await restoreTrashEntry(paths, entry.name, 'one-restored'), {
    from: entry.name,
    slug: 'one-restored',
  });

  assert.equal(
    await readFile(join(fixture.recipesDir, 'one-restored', 'recipe.md'), 'utf8'),
    RECIPE,
  );
  // The replacement still owns the original slug.
  assert.equal(
    await readFile(join(replacement, 'recipe.md'), 'utf8'),
    '---\ntitle: Replacement\n---\n\n- b\n',
  );
});

test('restoring a missing entry reports not found', async (t) => {
  const fixture = await createContentDirectory({ recipes: { one: RECIPE } });
  t.after(() => fixture.cleanup());

  const paths = await resolveContentPaths({ contentDir: fixture.root });
  await expectAsyncError('NOT_FOUND', () => restoreTrashEntry(paths, 'no-such-entry'));
});

test('restoring refuses a name that would escape and a symbolic link', async (t) => {
  const fixture = await createContentDirectory({ recipes: { one: RECIPE } });
  t.after(() => fixture.cleanup());

  const paths = await resolveContentPaths({ contentDir: fixture.root });
  await mkdir(paths.trashDir, { recursive: true });

  const precious = join(fixture.root, 'precious.txt');
  await writeFile(precious, 'keep me');
  await symlink(precious, join(paths.trashDir, 'linked-entry'), 'file');

  await expectAsyncError('PATH_NOT_WRITABLE', () => restoreTrashEntry(paths, 'linked-entry'));
  await expectAsyncError('FILENAME_INVALID', () => restoreTrashEntry(paths, '../escape'));

  assert.equal((await stat(precious)).isFile(), true);
});

test('a trashed recipe whose recorded slug is unusable needs an explicit target', async (t) => {
  const fixture = await createContentDirectory({ recipes: { one: RECIPE } });
  t.after(() => fixture.cleanup());

  const paths = await resolveContentPaths({ contentDir: fixture.root });

  // Simulate an entry whose recorded slug is not a valid slug.
  const awkward = join(paths.trashDir, 'Bad-Slug-2026-09-11T00-00-00-000Z');
  await mkdir(awkward, { recursive: true });
  await writeFile(join(awkward, 'recipe.md'), RECIPE);

  await expectAsyncError('SLUG_INVALID', () => restoreTrashEntry(paths, 'Bad-Slug-2026-09-11T00-00-00-000Z'));

  assert.deepEqual(
    await restoreTrashEntry(paths, 'Bad-Slug-2026-09-11T00-00-00-000Z', 'fixed-slug'),
    { from: 'Bad-Slug-2026-09-11T00-00-00-000Z', slug: 'fixed-slug' },
  );
});

test('restoring validates an explicit target slug', async (t) => {
  const { paths } = await withTrashedRecipe(t);
  const entry = (await listTrash(paths))[0];
  assert.ok(entry);

  await expectAsyncError('SLUG_INVALID', () => restoreTrashEntry(paths, entry.name, 'Bad Slug'));
  await expectAsyncError('SLUG_INVALID', () => restoreTrashEntry(paths, entry.name, '../escape'));
});

test('a restored recipe can be deleted again and restored repeatedly', async (t) => {
  const fixture = await createContentDirectory({ recipes: { one: RECIPE } });
  t.after(() => fixture.cleanup());

  const paths = await resolveContentPaths({ contentDir: fixture.root });

  for (let cycle = 0; cycle < 3; cycle += 1) {
    await deleteRecipe(paths, 'one');
    const entry = (await listTrash(paths))[0];
    assert.ok(entry);

    await restoreTrashEntry(paths, entry.name);
    assert.deepEqual(await listTrash(paths), []);
    assert.equal(await readFile(join(fixture.recipesDir, 'one', 'recipe.md'), 'utf8'), RECIPE);
  }
});
