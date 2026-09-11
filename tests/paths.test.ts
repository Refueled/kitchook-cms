import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdir, rm, symlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import {
  CMS_STATE_DIR_NAME,
  INSTANCE_CONFIG_NAME,
  assertImageFileName,
  assertRealPathWithin,
  assertSafeFileName,
  assertValidSlug,
  assertWithin,
  assertWritable,
} from '../src/core/paths.ts';
import { createContentDirectory } from './fixtures.ts';
import { expectAsyncError, expectSyncError } from './assertions.ts';

test('recipe slugs accept exactly lowercase kebab-case', () => {
  for (const slug of ['a', '7', 'garlic-butter-pasta', 'x1-y2-z3']) {
    assert.equal(assertValidSlug(slug), slug);
  }

  for (const slug of ['', 'Uppercase', 'has space', 'trailing-', '-leading', 'double--dash', '../evil', 'a/b', '.hidden', null, 42]) {
    expectSyncError('SLUG_INVALID', () => assertValidSlug(slug));
  }
});

test('file names cannot carry a path or hide as dotfiles', () => {
  for (const name of ['hero.jpg', 'recipe.md', 'a_b-c.1.png', 'IMG_0001.JPG']) {
    assert.equal(assertSafeFileName(name), name);
  }

  for (const name of ['dir/hero.jpg', '../hero.jpg', '..', '.', '.hidden', '', 'a b.jpg', '/abs.png', null]) {
    expectSyncError('FILENAME_INVALID', () => assertSafeFileName(name));
  }
});

test('only supported image extensions are accepted for images', () => {
  for (const name of ['hero.jpg', 'hero.JPEG', 'hero.png', 'hero.webp', 'hero.avif', 'hero.gif']) {
    assert.equal(assertImageFileName(name), name);
  }

  for (const name of ['hero.txt', 'hero', 'recipe.md', 'hero.svg', 'hero.png.exe', 'notes.markdown']) {
    expectSyncError('FILENAME_INVALID', () => assertImageFileName(name));
  }
});

test('lexical containment rejects traversal and the content root itself', () => {
  const root = '/cookbook';

  assert.doesNotThrow(() => assertWithin(root, '/cookbook/recipes/a/recipe.md'));
  assert.doesNotThrow(() => assertWithin(root, '/cookbook/instance.config.json'));

  for (const target of [
    '/cookbook',
    '/cookbook/../escape',
    '/cookbook/recipes/../../escape',
    '/etc/passwd',
    '/cookbook-other/recipes/a/recipe.md',
  ]) {
    expectSyncError('PATH_ESCAPES_ROOT', () => assertWithin(root, target));
  }
});

test('the writable allowlist covers only recipes, the config, and manager state', () => {
  const root = '/cookbook';

  assert.doesNotThrow(() => assertWritable(root, '/cookbook/recipes/a/recipe.md'));
  assert.doesNotThrow(() => assertWritable(root, '/cookbook/recipes/a/hero.jpg'));
  assert.doesNotThrow(() => assertWritable(root, `/cookbook/${INSTANCE_CONFIG_NAME}`));
  assert.doesNotThrow(() => assertWritable(root, `/cookbook/${CMS_STATE_DIR_NAME}/trash/a-2026`));

  for (const target of [
    '/cookbook/README.md',
    '/cookbook/docs/contracts.md',
    '/cookbook/recipes',
    '/cookbook/package.json',
    '/cookbook/.git/config',
  ]) {
    expectSyncError('PATH_NOT_WRITABLE', () => assertWritable(root, target));
  }
});

test('physical containment allows new paths under recipes/', async (t) => {
  const fixture = await createContentDirectory();
  t.after(() => fixture.cleanup());

  await assert.doesNotReject(() =>
    assertRealPathWithin(fixture.root, join(fixture.recipesDir, 'brand-new', 'recipe.md')),
  );
});

test('physical containment refuses to write through a symlinked target', async (t) => {
  const fixture = await createContentDirectory({ recipes: { 'a-recipe': '# A\n' } });
  t.after(() => fixture.cleanup());

  const outside = await createContentDirectory();
  t.after(() => outside.cleanup());

  const target = join(fixture.recipesDir, 'a-recipe', 'recipe.md');
  await writeFile(join(outside.root, 'target.md'), '# Outside\n');
  // Replace the real document with a link pointing outside the collection.
  await rm(target);
  await symlink(join(outside.root, 'target.md'), target);

  await expectAsyncError('PATH_NOT_WRITABLE', () => assertRealPathWithin(fixture.root, target));
});

test('physical containment refuses to write through a symlinked directory that escapes', async (t) => {
  const fixture = await createContentDirectory();
  t.after(() => fixture.cleanup());

  const outside = await createContentDirectory();
  t.after(() => outside.cleanup());

  await symlink(outside.recipesDir, join(fixture.recipesDir, 'escaped'), 'dir');

  await expectAsyncError('PATH_ESCAPES_ROOT', () =>
    assertRealPathWithin(fixture.root, join(fixture.recipesDir, 'escaped', 'recipe.md')),
  );
});

test('a symbolic link that stays inside the content directory is still traversable', async (t) => {
  const fixture = await createContentDirectory({ recipes: { real: '# Real\n' } });
  t.after(() => fixture.cleanup());

  await mkdir(join(fixture.root, 'shared'), { recursive: true });
  await symlink(join(fixture.root, 'shared'), join(fixture.recipesDir, 'alias'), 'dir');

  await assert.doesNotReject(() =>
    assertRealPathWithin(fixture.root, join(fixture.recipesDir, 'alias', 'recipe.md')),
  );
});
