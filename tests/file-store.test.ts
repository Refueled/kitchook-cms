import assert from 'node:assert/strict';
import test from 'node:test';
import { chmod, readdir, readFile, stat } from 'node:fs/promises';
import { join } from 'node:path';
import { etagFor, readFileSnapshot, readTextFileSnapshot, writeTextFile } from '../src/core/file-store.ts';
import { writeFileAtomic } from '../src/core/atomic-write.ts';
import { createContentDirectory } from './fixtures.ts';
import { expectAsyncError } from './assertions.ts';

test('an absent file reads as a null snapshot rather than throwing', async (t) => {
  const fixture = await createContentDirectory();
  t.after(() => fixture.cleanup());

  const snapshot = await readFileSnapshot(join(fixture.recipesDir, 'nope.md'));

  assert.equal(snapshot.exists, false);
  assert.equal(snapshot.etag, null);
  assert.equal(snapshot.size, null);
  assert.equal(snapshot.modifiedMs, null);
});

test('entity tags are stable for identical content and change with content', () => {
  assert.equal(etagFor('same'), etagFor('same'));
  assert.notEqual(etagFor('same'), etagFor('different'));
  assert.match(etagFor('x'), /^"[A-Za-z0-9_-]+"$/);
});

test('creating a file with a null expectation writes it and creates parents', async (t) => {
  const fixture = await createContentDirectory();
  t.after(() => fixture.cleanup());

  const target = join(fixture.recipesDir, 'brand-new', 'recipe.md');
  const written = await writeTextFile(fixture.root, target, '# New\n', { expectedEtag: null });

  assert.equal(written.exists, true);
  assert.equal(written.text, '# New\n');
  assert.equal(written.etag, etagFor('# New\n'));
  assert.equal(await readFile(target, 'utf8'), '# New\n');
});

test('creating a file that already exists is refused', async (t) => {
  const fixture = await createContentDirectory({ recipes: { existing: '# Existing\n' } });
  t.after(() => fixture.cleanup());

  const target = join(fixture.recipesDir, 'existing', 'recipe.md');
  await expectAsyncError('ALREADY_EXISTS', () =>
    writeTextFile(fixture.root, target, '# Replacement\n', { expectedEtag: null }),
  );
  assert.equal(await readFile(target, 'utf8'), '# Existing\n');
});

test('updating with the current entity tag succeeds and rotates the tag', async (t) => {
  const fixture = await createContentDirectory({ recipes: { a: '# One\n' } });
  t.after(() => fixture.cleanup());

  const target = join(fixture.recipesDir, 'a', 'recipe.md');
  const before = await readTextFileSnapshot(target);
  assert.ok(before.etag);

  const after = await writeTextFile(fixture.root, target, '# Two\n', { expectedEtag: before.etag });

  assert.equal(after.text, '# Two\n');
  assert.equal(after.etag, etagFor('# Two\n'));
  assert.notEqual(after.etag, before.etag);
});

test('updating with a stale entity tag is refused and leaves the file untouched', async (t) => {
  const fixture = await createContentDirectory({ recipes: { a: '# One\n' } });
  t.after(() => fixture.cleanup());

  const target = join(fixture.recipesDir, 'a', 'recipe.md');
  const stale = (await readTextFileSnapshot(target)).etag;
  assert.ok(stale);

  // Another editor changes the file after it was loaded.
  await writeTextFile(fixture.root, target, '# Edited elsewhere\n', { expectedEtag: stale });

  await expectAsyncError('CONFLICT', () =>
    writeTextFile(fixture.root, target, '# Stale save\n', { expectedEtag: stale }),
  );
  assert.equal(await readFile(target, 'utf8'), '# Edited elsewhere\n');
});

test('updating a file that was removed underneath the caller is refused', async (t) => {
  const fixture = await createContentDirectory({ recipes: { a: '# One\n' } });
  t.after(() => fixture.cleanup());

  const target = join(fixture.recipesDir, 'a', 'recipe.md');
  const etag = (await readTextFileSnapshot(target)).etag;
  assert.ok(etag);

  const { rm } = await import('node:fs/promises');
  await rm(target);

  await expectAsyncError('CONFLICT', () =>
    writeTextFile(fixture.root, target, '# Recreated\n', { expectedEtag: etag }),
  );
});

test('writes outside the allowlist are refused before touching the disk', async (t) => {
  const fixture = await createContentDirectory();
  t.after(() => fixture.cleanup());

  await expectAsyncError('PATH_NOT_WRITABLE', () =>
    writeTextFile(fixture.root, join(fixture.root, 'README.md'), 'nope\n', { expectedEtag: null }),
  );
  await expectAsyncError('PATH_ESCAPES_ROOT', () =>
    writeTextFile(fixture.root, join(fixture.root, '..', 'escape.md'), 'nope\n', {
      expectedEtag: null,
    }),
  );
});

test('an existing file keeps its permission bits', { skip: process.platform === 'win32' && 'Requires POSIX mode bits' }, async (t) => {
  const fixture = await createContentDirectory({ recipes: { a: '# One\n' } });
  t.after(() => fixture.cleanup());

  const target = join(fixture.recipesDir, 'a', 'recipe.md');
  await chmod(target, 0o600);

  const etag = (await readTextFileSnapshot(target)).etag;
  await writeTextFile(fixture.root, target, '# Two\n', { expectedEtag: etag });

  assert.equal((await stat(target)).mode & 0o777, 0o600);
});

test('atomic writes leave no temporary files behind', async (t) => {
  const fixture = await createContentDirectory({ recipes: { a: '# One\n' } });
  t.after(() => fixture.cleanup());

  const directory = join(fixture.recipesDir, 'a');
  const target = join(directory, 'recipe.md');

  for (let attempt = 0; attempt < 5; attempt += 1) {
    const etag = (await readTextFileSnapshot(target)).etag;
    await writeTextFile(fixture.root, target, `# Revision ${attempt}\n`, { expectedEtag: etag });
  }

  const entries = await readdir(directory);
  assert.deepEqual(entries.filter((name) => name.endsWith('.tmp')), []);
  assert.deepEqual(entries.sort(), ['recipe.md']);
});

test('atomic writes replace content in a single step', async (t) => {
  const fixture = await createContentDirectory();
  t.after(() => fixture.cleanup());

  const target = join(fixture.root, 'instance.config.json');
  const original = await readFile(target, 'utf8');

  await writeFileAtomic(target, 'replacement\n');

  assert.equal(await readFile(target, 'utf8'), 'replacement\n');
  assert.notEqual(await readFile(target, 'utf8'), original);
});
