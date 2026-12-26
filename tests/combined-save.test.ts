import assert from 'node:assert/strict';
import { readFile, stat, utimes, writeFile } from 'node:fs/promises';
import test, { type TestContext } from 'node:test';
import { startServer } from '../src/server/server.ts';
import { createContentDirectory } from './fixtures.ts';

const ORIGINAL = [
  '---',
  'title: "Tea"',
  '# keep this comment',
  'prep_minutes: 2',
  '---',
  '',
  'A pot for two.',
  '',
  '## Ingredients',
  '',
  '- 1 cup water',
  '',
  '## Instructions',
  '',
  '1) Steep the tea.',
  '',
].join('\n');

const EDIT = {
  fields: { prep_minutes: 5 },
  sections: { 0: { kind: 'ingredients', groups: [{ name: null, items: ['2 cups water'] }] } },
};

async function withRecipe(t: TestContext, text = ORIGINAL) {
  const fixture = await createContentDirectory();
  t.after(() => fixture.cleanup());
  const file = await fixture.writeRecipe('tea', text);
  const server = await startServer({ contentDir: fixture.root, port: 0 });
  t.after(() => server.close());
  const url = new URL('/api/recipes/tea', server.origin);
  const read = await fetch(url);
  assert.equal(read.status, 200);
  const etag = read.headers.get('etag');
  assert.ok(etag);
  await read.json();

  function patch(body: unknown, tag: string | null = etag): Promise<Response> {
    return fetch(url, {
      method: 'PATCH',
      headers: {
        'x-kitchook-cms': '1',
        'content-type': 'application/json',
        ...(tag === null ? {} : { 'if-match': tag }),
      },
      body: JSON.stringify(body),
    });
  }

  return { file, url, etag, patch };
}

test('a combined save returns both saved views and the new document tag', async (t) => {
  const { file, url, etag, patch } = await withRecipe(t);
  const saved = await patch(EDIT);
  assert.equal(saved.status, 200);
  assert.notEqual(saved.headers.get('etag'), etag);
  const expected = ORIGINAL
    .replace('prep_minutes: 2', 'prep_minutes: 5')
    .replace('1 cup water', '2 cups water');
  assert.equal(await readFile(file, 'utf8'), expected);

  const read = await fetch(url);
  assert.equal(saved.headers.get('etag'), read.headers.get('etag'));
  const { frontmatter, sections } = (await read.json()) as { frontmatter: unknown; sections: unknown };
  assert.deepEqual(await saved.json(), { slug: 'tea', frontmatter, sections, changed: true });
});

test('combined edits preserve Windows line endings and untouched trailing whitespace', async (t) => {
  const text = `${ORIGINAL}\n\n`.replace(/\n/g, '\r\n');
  const { file, patch } = await withRecipe(t, text);
  assert.equal((await patch(EDIT)).status, 200);
  assert.equal(await readFile(file, 'utf8'), text
    .replace('prep_minutes: 2', 'prep_minutes: 5')
    .replace('1 cup water', '2 cups water'));
});

test('invalid fields or sections cannot leave the other half saved', async (t) => {
  const { file, patch } = await withRecipe(t);
  for (const body of [
    { fields: EDIT.fields, sections: { ...EDIT.sections, 1: { kind: 'list', items: [] } } },
    { fields: EDIT.fields, sections: { 9: EDIT.sections[0] } },
    { fields: EDIT.fields, sections: { '': EDIT.sections[0] } },
    { fields: EDIT.fields, sections: { '00': EDIT.sections[0] } },
    { fields: { title: null }, sections: EDIT.sections },
    { fields: { unknown: true }, sections: EDIT.sections },
  ]) {
    const response = await patch(body);
    assert.equal(response.status, 422, JSON.stringify(body));
    assert.equal(await readFile(file, 'utf8'), ORIGINAL);
  }
});

test('only one concurrent editor can commit with the same tag', async (t) => {
  const { patch, file } = await withRecipe(t);
  const responses = await Promise.all([3, 4, 5, 6].map((minutes) =>
    patch({ fields: { prep_minutes: minutes }, sections: {} }),
  ));
  assert.deepEqual(responses.map(({ status }) => status).sort(), [200, 412, 412, 412]);
  const winner = responses.findIndex(({ status }) => status === 200);
  assert.equal(await readFile(file, 'utf8'), ORIGINAL.replace('prep_minutes: 2', `prep_minutes: ${winner + 3}`));
});

test('a combined save requires a current tag, even for a no-op', async (t) => {
  const { file, patch } = await withRecipe(t);
  assert.equal((await patch(EDIT, null)).status, 428);
  const external = ORIGINAL.replace('Tea', 'Green tea');
  await writeFile(file, external);
  assert.equal((await patch(EDIT)).status, 412);
  assert.equal((await patch({ fields: {}, sections: {} })).status, 412);
  assert.equal(await readFile(file, 'utf8'), external);
});

test('a byte-identical combined save preserves the file timestamp and tag', async (t) => {
  const { file, etag, patch } = await withRecipe(t);
  await utimes(file, 1000, 1000);
  const before = await stat(file);
  const saved = await patch({
    fields: { prep_minutes: 2 },
    sections: { 0: { kind: 'ingredients', groups: [{ name: null, items: ['1 cup water'] }] } },
  });
  assert.equal(saved.status, 200);
  assert.equal(((await saved.json()) as { changed: boolean }).changed, false);
  assert.equal(saved.headers.get('etag'), etag);
  assert.equal((await stat(file)).mtimeMs, before.mtimeMs);
});

test('an empty field patch preserves the original YAML formatting', async (t) => {
  const text = ORIGINAL.replace('prep_minutes: 2', 'prep_minutes:    2');
  const { file, patch } = await withRecipe(t, text);
  assert.equal((await patch({ fields: {}, sections: EDIT.sections })).status, 200);
  assert.equal(await readFile(file, 'utf8'), text.replace('1 cup water', '2 cups water'));
});

test('a combined save requires exactly two patch objects', async (t) => {
  const { file, patch } = await withRecipe(t);
  for (const body of [
    { fields: EDIT.fields },
    { sections: EDIT.sections },
    { ...EDIT, fields: null },
    { ...EDIT, sections: [] },
    { ...EDIT, extra: true },
  ]) {
    assert.equal((await patch(body)).status, 400, JSON.stringify(body));
  }
  assert.equal(await readFile(file, 'utf8'), ORIGINAL);
});
