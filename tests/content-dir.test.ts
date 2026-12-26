import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtemp, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { requestedContentRoot, resolveContentPaths } from '../src/core/content-dir.ts';
import { createContentDirectory } from './fixtures.ts';
import { expectAsyncError } from './assertions.ts';

test('an explicit content directory resolves to its real path with derived locations', async (t) => {
  const fixture = await createContentDirectory();
  t.after(() => fixture.cleanup());

  const paths = await resolveContentPaths({ contentDir: fixture.root });

  assert.equal(paths.root, await realpath(fixture.root));
  assert.equal(paths.configFile, join(paths.root, 'instance.config.json'));
  assert.equal(paths.recipesDir, join(paths.root, 'recipes'));
  assert.equal(paths.stateDir, join(paths.root, '.kitchook-cms'));
  assert.equal(paths.trashDir, join(paths.root, '.kitchook-cms', 'trash'));
});

test('KITCHOOK_CONTENT_DIR is used when no explicit directory is given', async (t) => {
  const fixture = await createContentDirectory();
  t.after(() => fixture.cleanup());

  const paths = await resolveContentPaths({ env: { KITCHOOK_CONTENT_DIR: fixture.root }, cwd: '/' });

  assert.equal(paths.root, await realpath(fixture.root));
});

test('the working directory is used when nothing else selects a collection', async (t) => {
  const fixture = await createContentDirectory();
  t.after(() => fixture.cleanup());

  const paths = await resolveContentPaths({ env: {}, cwd: fixture.root });

  assert.equal(paths.root, await realpath(fixture.root));
});

test('an explicit directory overrides the environment variable', async (t) => {
  const selected = await createContentDirectory();
  t.after(() => selected.cleanup());

  const ignored = await createContentDirectory();
  t.after(() => ignored.cleanup());

  const paths = await resolveContentPaths({
    contentDir: selected.root,
    env: { KITCHOOK_CONTENT_DIR: ignored.root },
  });

  assert.equal(paths.root, await realpath(selected.root));
});

test('a relative selection resolves against the working directory', () => {
  const cwd = resolve('base');
  const absolute = resolve('abs', 'cookbook');
  assert.equal(requestedContentRoot({ contentDir: 'cookbook', cwd }), join(cwd, 'cookbook'));
  assert.equal(requestedContentRoot({ contentDir: absolute, cwd }), absolute);
  assert.equal(requestedContentRoot({ env: {}, cwd }), cwd);
});

test('a missing instance configuration is rejected', async (t) => {
  const fixture = await createContentDirectory({ omitConfig: true });
  t.after(() => fixture.cleanup());

  await expectAsyncError('CONTENT_DIR_INVALID', () => resolveContentPaths({ contentDir: fixture.root }));
});

test('a missing recipes directory is rejected', async (t) => {
  const fixture = await createContentDirectory({ withRecipesDir: false });
  t.after(() => fixture.cleanup());

  await expectAsyncError('CONTENT_DIR_INVALID', () => resolveContentPaths({ contentDir: fixture.root }));
});

test('a content directory that is a file is rejected', async (t) => {
  const directory = await mkdtemp(join(tmpdir(), 'kitchook-cms-test-'));
  t.after(() => rm(directory, { recursive: true, force: true }));

  const file = join(directory, 'not-a-directory');
  await writeFile(file, 'nope\n');

  await expectAsyncError('CONTENT_DIR_INVALID', () => resolveContentPaths({ contentDir: file }));
});

test('a nonexistent content directory is rejected', async () => {
  await expectAsyncError('CONTENT_DIR_INVALID', () =>
    resolveContentPaths({ contentDir: '/definitely/not/here' }),
  );
});

test('a symlinked content directory resolves to the real location', async (t) => {
  const fixture = await createContentDirectory();
  t.after(() => fixture.cleanup());

  const paths = await resolveContentPaths({ contentDir: fixture.root });

  assert.equal(paths.root, await realpath(fixture.root));
  assert.ok(!paths.root.includes('..'));
});
