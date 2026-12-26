import assert from 'node:assert/strict';
import test, { type TestContext } from 'node:test';
import { request as httpRequest } from 'node:http';
import { readFile, readdir, stat, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { parse } from 'yaml';
import { splitRecipeDocument } from '../src/core/frontmatter.ts';
import { startServer, type RunningServer } from '../src/server/server.ts';
import { createContentDirectory, type ContentFixture, type FixtureOptions } from './fixtures.ts';

interface Harness {
  fixture: ContentFixture;
  server: RunningServer;
}

async function withServer(
  t: TestContext,
  fixtureOptions: FixtureOptions = {},
): Promise<Harness> {
  const fixture = await createContentDirectory(fixtureOptions);
  t.after(() => fixture.cleanup());

  const server = await startServer({ contentDir: fixture.root, port: 0 });
  t.after(() => server.close());

  return { fixture, server };
}

/** A request from the manager's own interface: correct Host, plus the proof header. */
function api(server: RunningServer, path: string, init: RequestInit = {}): Promise<Response> {
  const headers = new Headers(init.headers);
  headers.set('x-kitchook-cms', '1');
  return fetch(new URL(path, server.origin), { ...init, headers });
}

function json(server: RunningServer, path: string, method: string, body: unknown, headers: Record<string, string> = {}): Promise<Response> {
  return api(server, path, {
    method,
    headers: { 'content-type': 'application/json', ...headers },
    body: JSON.stringify(body),
  });
}

const scanDraft = {
  reviewed: true, slug: 'fresh-soup', title: 'Soup: "Two"',
  ingredientGroups: [
    { name: 'Stock', ingredients: ['1 cup water', '1/2 onion'] },
    { name: 'Finish', ingredients: ['Salt'] },
  ],
  instructions: ['Simmer.', 'Serve.'],
  notes: ['<script>alert(1)</script>', '[link](https://example.org)'],
};

test('reviewed scan creates a new draft, never overwrites and treats provider markup as text', async (t) => {
  const { server, fixture } = await withServer(t);
  const path = '/api/ingest/draft';
  const created = await json(server, path, 'POST', scanDraft);
  assert.equal(created.status, 201);
  const document = await readFile(recipeFile(fixture, scanDraft.slug), 'utf8');
  assert.match(document, /\nstatus: draft\n/);
  assert.match(document, /### Stock\n\n- 1 cup water\n- 1\/2 onion/);
  assert.match(document, /1\. Simmer\.\n2\. Serve\./);
  assert.ok(!document.includes('<script>') && !document.includes('[link]('));
  const detail = await (await api(server, `/api/recipes/${scanDraft.slug}`)).json() as {
    frontmatter: { title: string }; sections: Array<{ content: { groups: unknown[] } }>;
  };
  assert.equal(detail.frontmatter.title, scanDraft.title);
  assert.equal(detail.sections[0]?.content.groups.length, 2);
  const duplicate = await json(server, path, 'POST', { ...scanDraft, title: 'Different' });
  assert.equal(duplicate.status, 409);
  assert.equal(await readFile(recipeFile(fixture, scanDraft.slug), 'utf8'), document);
});

test('reviewed metadata round-trips as draft YAML and separate literal Markdown sections', async (t) => {
  const { server, fixture } = await withServer(t);
  const metadata = {
    description: 'Soup: "hot" # status: active', tags: ['true', '2026-03-01', '*alias'],
    categories: ['[Soup, stock]'], cuisine: ['French'], meal: ['Lunch', 'Dinner'],
    prepMinutes: 0, cookMinutes: 15, totalMinutes: 25, servings: '04', difficulty: 'easy',
    sourceName: 'Book: "Soups" #2', sourceUrl: 'https://example.org/@chef?p=1&lang=fr#soup',
    equipment: ['<Pot>', '[Spoon](file:///private)'], coolingTime: '10 *minutes*',
    nutrition: ['Protein: 4 g', 'Salt & sugar: <1 g'],
  };
  const response = await json(server, '/api/ingest/draft', 'POST', { ...scanDraft, notes: ['Keep cold.'], metadata });
  assert.equal(response.status, 201);
  const { source, body } = splitRecipeDocument(await readFile(recipeFile(fixture, scanDraft.slug), 'utf8'));
  assert.deepEqual(parse(source), {
    title: scanDraft.title, status: 'draft', description: metadata.description,
    tags: metadata.tags, categories: metadata.categories, cuisine: metadata.cuisine, meal: metadata.meal,
    prep_minutes: 0, cook_minutes: 15, total_minutes: 25, servings: '04', difficulty: 'easy',
    source: { name: metadata.sourceName, url: metadata.sourceUrl },
  });
  assert.equal(body, [
    '', '## Equipment', '', '- \\<Pot\\>', '- \\[Spoon\\](file:///private)',
    '', '## Ingredients', '', '### Stock', '', '- 1 cup water', '- 1/2 onion', '', '### Finish', '', '- Salt',
    '', '## Instructions', '', '1. Simmer.', '2. Serve.',
    '', '## Notes', '', '- Keep cold.', '- Cooling time: 10 \\*minutes\\*',
    '', '## Nutrition', '', '- Protein: 4 g', '- Salt \\& sugar: \\<1 g', '',
  ].join('\n'));
});

test('reviewed scans omit blank fields, allow partial sources and add Notes for cooling alone', async (t) => {
  const { server, fixture } = await withServer(t);
  const empty = { description: ' ', tags: [''], categories: [], equipment: [' '], nutrition: [], servings: '' };
  for (const [slug, fields, expected] of [
    ['no-source', { sourceName: '', sourceUrl: ' ' }, {}],
    ['book', { sourceName: ' Book ', sourceUrl: '' }, { source: { name: 'Book' } }],
    ['website', { sourceUrl: 'http://example.org' }, { source: { url: 'http://example.org' } }],
  ] as const) {
    const metadata = { ...empty, ...fields, coolingTime: slug === 'book' ? '1 hour' : ' ' };
    const response = await json(server, '/api/ingest/draft', 'POST', { ...scanDraft, slug, notes: [], metadata });
    assert.equal(response.status, 201);
    const { source, body } = splitRecipeDocument(await readFile(recipeFile(fixture, slug), 'utf8'));
    assert.deepEqual(parse(source), { title: scanDraft.title, status: 'draft', ...expected });
    assert.doesNotMatch(body, /^## (Equipment|Nutrition)$/m);
    if (slug === 'book') assert.match(body, /## Notes\n\n- Cooling time: 1 hour\n$/);
    else assert.doesNotMatch(body, /## Notes/);
  }
});

test('drafts reject suggestions, non-contract metadata and unsafe sources before writing', async (t) => {
  const { server, fixture } = await withServer(t);
  for (const changes of [
    { suggestions: { tags: ['unreviewed'] } }, { metadata: { suggestions: {} } },
    { metadata: null }, { metadata: [] }, { metadata: { status: 'active' } }, { metadata: { image: 'x.jpg' } },
    { metadata: { prepMinutes: null } }, { metadata: { servings: null } }, { metadata: { difficulty: null } },
    { metadata: { prep_minutes: 5 } }, { metadata: { prepMinutes: -1 } }, { metadata: { cookMinutes: 1.5 } },
    { metadata: { totalMinutes: '10' } }, { metadata: { servings: 4 } }, { metadata: { difficulty: 'expert' } },
    { metadata: { cuisine: 'French' } }, { metadata: { meal: [null] } }, { metadata: { equipment: ['Pan\n## Notes'] } },
    { metadata: { description: 'x\n---\nstatus: active' } }, { metadata: { coolingTime: '1\u2028hour' } },
    { metadata: { nutrition: ['Protein\u202e5g'] } }, { metadata: { sourceName: 'x'.repeat(4097) } },
    ...[
      'javascript:alert(1)', 'file:///private', '//example.com', 'https:missing-slashes', 'http://',
      'https://user@example.com', 'https://:private-password@example.com', 'http://@example.com',
      'https://example.com\\@other.example', 'https://example.com/has spaces',
    ].map(sourceUrl => ({ metadata: { sourceUrl } })),
  ]) {
    const response = await json(server, '/api/ingest/draft', 'POST', { ...scanDraft, ...changes });
    assert.equal(response.status, 422, JSON.stringify(changes));
    const error = await errorOf(response);
    assert.equal(error.code, 'INVALID_DRAFT');
    assert.doesNotMatch(error.message, /private-password/);
  }
  assert.deepEqual(await readdir(fixture.recipesDir), []);
});

test('scan draft creation requires review and rejects unsafe values before touching disk', async (t) => {
  const { server, fixture } = await withServer(t);
  for (const changes of [
    { reviewed: false }, { slug: '../unsafe' }, { status: 'active' }, { title: 'x\nstatus: active' },
    { notes: ['\n## Other\n- injected'] }, { instructions: [] }, { ingredientGroups: [] },
  ]) {
    const response = await json(server, '/api/ingest/draft', 'POST', { ...scanDraft, ...changes });
    assert.ok([400, 422].includes(response.status), `${response.status}: ${JSON.stringify(changes)}`);
  }
  assert.deepEqual(await readdir(fixture.recipesDir), []);
});

test('vision calls need a configured local importer and the CMS request proof', async (t) => {
  const { server } = await withServer(t);
  const previous = process.env.KITCHOOK_INGEST_DIR;
  delete process.env.KITCHOOK_INGEST_DIR;
  t.after(() => { if (previous !== undefined) process.env.KITCHOOK_INGEST_DIR = previous; });
  const path = '/api/ingest';
  assert.deepEqual(await (await api(server, path)).json(), { available: false });
  const untrusted = await fetch(new URL(path, server.origin), { method: 'POST' });
  assert.equal(untrusted.status, 403);
  const response = await json(server, path, 'POST', { apiKey: 'secret-placeholder' });
  assert.equal(response.status, 503);
  assert.ok(!(await response.text()).includes('secret-placeholder'));
});

/** Raw socket request so forbidden headers such as Host can be forged. */
function raw(
  server: RunningServer,
  options: { method?: string; path?: string; headers?: Record<string, string> } = {},
): Promise<{ status: number; body: string }> {
  return new Promise((resolve, reject) => {
    const req = httpRequest(
      {
        host: server.host,
        port: server.port,
        method: options.method ?? 'GET',
        path: options.path ?? '/',
        headers: options.headers ?? {},
      },
      (res) => {
        let body = '';
        res.setEncoding('utf8');
        res.on('data', (chunk) => {
          body += chunk;
        });
        res.on('end', () => resolve({ status: res.statusCode ?? 0, body }));
      },
    );
    req.on('error', reject);
    req.end();
  });
}

async function errorOf(response: Response): Promise<{ code: string; message: string }> {
  const body = (await response.json()) as { error: { code: string; message: string } };
  return body.error;
}

test('health reports the content directory and title', async (t) => {
  const { fixture, server } = await withServer(t);

  const response = await api(server, '/api/health');
  assert.equal(response.status, 200);

  const body = (await response.json()) as { ok: boolean; contentDir: string; title: string };
  assert.equal(body.ok, true);
  assert.equal(body.contentDir, fixture.root);
  assert.equal(body.title, 'Test Cookbook');
});

test('the configuration round-trips with entity tag preconditions', async (t) => {
  const { fixture, server } = await withServer(t);

  const read = await api(server, '/api/config');
  assert.equal(read.status, 200);
  const etag = read.headers.get('etag');
  assert.ok(etag);

  const unchanged = await api(server, '/api/config', { headers: { 'if-none-match': etag } });
  assert.equal(unchanged.status, 304);

  const updated = await json(
    server,
    '/api/config',
    'PUT',
    { config: { title: 'Renamed', description: 'Still a fixture.', canonicalOrigin: 'https://recipes.example.com/' } },
    { 'if-match': etag },
  );
  assert.equal(updated.status, 200);
  assert.notEqual(updated.headers.get('etag'), etag);

  const onDisk = JSON.parse(await readFile(fixture.configFile, 'utf8')) as Record<string, unknown>;
  assert.deepEqual(onDisk, {
    title: 'Renamed',
    description: 'Still a fixture.',
    canonicalOrigin: 'https://recipes.example.com',
  });
});

test('a configuration write without a precondition is refused', async (t) => {
  const { server } = await withServer(t);

  const response = await json(server, '/api/config', 'PUT', {
    config: { title: 'A', description: 'B' },
  });

  assert.equal(response.status, 428);
  assert.equal((await errorOf(response)).code, 'PRECONDITION_REQUIRED');
});

test('a configuration write with a stale entity tag is refused and changes nothing', async (t) => {
  const { fixture, server } = await withServer(t);
  const before = await readFile(fixture.configFile, 'utf8');

  const response = await json(
    server,
    '/api/config',
    'PUT',
    { config: { title: 'A', description: 'B' } },
    { 'if-match': '"not-the-real-etag"' },
  );

  assert.equal(response.status, 412);
  assert.equal((await errorOf(response)).code, 'CONFLICT');
  assert.equal(await readFile(fixture.configFile, 'utf8'), before);
});

test('an invalid configuration is rejected before it reaches disk', async (t) => {
  const { fixture, server } = await withServer(t);
  const read = await api(server, '/api/config');
  const etag = read.headers.get('etag');
  assert.ok(etag);
  const before = await readFile(fixture.configFile, 'utf8');

  const unknownField = await json(
    server,
    '/api/config',
    'PUT',
    { config: { title: 'A', description: 'B', extra: true } },
    { 'if-match': etag },
  );
  assert.equal(unknownField.status, 422);
  assert.equal((await errorOf(unknownField)).code, 'VALIDATION_FAILED');

  const badOrigin = await json(
    server,
    '/api/config',
    'PUT',
    { config: { title: 'A', description: 'B', canonicalOrigin: 'https://example.com/path' } },
    { 'if-match': etag },
  );
  assert.equal(badOrigin.status, 422);

  assert.equal(await readFile(fixture.configFile, 'utf8'), before);
});

test('listing recipes reports entries and problems', async (t) => {
  const { server } = await withServer(t, {
    recipes: { 'good-one': '# Good\n', 'Bad-Slug': '# Bad\n' },
  });

  const response = await api(server, '/api/recipes');
  assert.equal(response.status, 200);

  const body = (await response.json()) as {
    recipes: Array<{ slug: string; validSlug: boolean; hasDocument: boolean }>;
    problems: unknown[];
  };

  assert.equal(body.recipes.length, 2);
  assert.equal(body.recipes.find((entry) => entry.slug === 'good-one')?.validSlug, true);
  assert.equal(body.recipes.find((entry) => entry.slug === 'Bad-Slug')?.validSlug, false);
  assert.deepEqual(body.problems, []);
});

test('creating a recipe scaffolds a draft and refuses a duplicate', async (t) => {
  const { fixture, server } = await withServer(t);

  const created = await json(server, '/api/recipes', 'POST', { slug: 'garlic-butter-pasta' });
  assert.equal(created.status, 201);
  assert.equal(created.headers.get('location'), '/api/recipes/garlic-butter-pasta');
  assert.ok(created.headers.get('etag'));

  const text = await readFile(join(fixture.recipesDir, 'garlic-butter-pasta', 'recipe.md'), 'utf8');
  assert.match(text, /title: "Garlic Butter Pasta"/);
  assert.match(text, /status: draft/);
  assert.match(text, /## Ingredients/);

  const duplicate = await json(server, '/api/recipes', 'POST', { slug: 'garlic-butter-pasta' });
  assert.equal(duplicate.status, 409);
  assert.equal((await errorOf(duplicate)).code, 'ALREADY_EXISTS');
});

test('creating a recipe rejects an invalid slug', async (t) => {
  const { server } = await withServer(t);

  const response = await json(server, '/api/recipes', 'POST', { slug: '../escape' });
  assert.equal(response.status, 400);
  assert.equal((await errorOf(response)).code, 'SLUG_INVALID');
});

test('reading a recipe returns its text, images, and entity tag', async (t) => {
  const { fixture, server } = await withServer(t, { recipes: { 'a-recipe': '# A\n' } });
  await fixture.writeRecipe('a-recipe', 'binary', 'hero.png');

  const response = await api(server, '/api/recipes/a-recipe');
  assert.equal(response.status, 200);
  assert.ok(response.headers.get('etag'));

  const body = (await response.json()) as { slug: string; text: string; images: string[] };
  assert.equal(body.text, '# A\n');
  assert.deepEqual(body.images, ['hero.png']);
});

test('reading a missing recipe is a 404', async (t) => {
  const { server } = await withServer(t);

  const response = await api(server, '/api/recipes/absent-recipe');
  assert.equal(response.status, 404);
  assert.equal((await errorOf(response)).code, 'NOT_FOUND');
});

test('updating a recipe requires a matching entity tag', async (t) => {
  const one = '---\ntitle: One\n---\n\n## Ingredients\n\n- a\n';
  const two = '---\ntitle: Two\n---\n\n## Ingredients\n\n- b\n';
  const { fixture, server } = await withServer(t, { recipes: { 'a-recipe': one } });

  const read = await api(server, '/api/recipes/a-recipe');
  const etag = read.headers.get('etag');
  assert.ok(etag);

  const missing = await json(server, '/api/recipes/a-recipe', 'PUT', { text: two });
  assert.equal(missing.status, 428);

  const stale = await json(server, '/api/recipes/a-recipe', 'PUT', { text: two }, { 'if-match': '"stale"' });
  assert.equal(stale.status, 412);
  assert.equal(await readFile(recipeFile(fixture, 'a-recipe'), 'utf8'), one);

  const updated = await json(server, '/api/recipes/a-recipe', 'PUT', { text: two }, { 'if-match': etag });
  assert.equal(updated.status, 200);
  assert.equal(await readFile(recipeFile(fixture, 'a-recipe'), 'utf8'), two);
});

const BROKEN_RECIPE = '---\ntitle: Broken Recipe\nsurprise: true\n---\n\n## Ingredients\n\n- a\n';

test('a whole-document write is refused when the result would not validate', async (t) => {
  const { fixture, server } = await withServer(t, { recipes: { 'a-recipe': '# One\n' } });
  const before = await readFile(join(fixture.recipesDir, 'a-recipe', 'recipe.md'), 'utf8');
  const etag = (await api(server, '/api/recipes/a-recipe')).headers.get('etag');
  assert.ok(etag);

  const cases = [
    // No frontmatter block at all.
    '## Ingredients\n\n- a\n',
    // Block never closed.
    '---\ntitle: X\n\n## Ingredients\n',
    // Unknown field.
    '---\ntitle: X\nsurprise: true\n---\n\nbody\n',
    // Required field missing.
    '---\ndescription: no title\n---\n\nbody\n',
    // Invalid value.
    '---\ntitle: X\nstatus: published\n---\n\nbody\n',
    // Malformed YAML.
    '---\ntitle: [unclosed\n---\n\nbody\n',
  ];

  for (const text of cases) {
    const response = await json(
      server,
      '/api/recipes/a-recipe',
      'PUT',
      { text },
      { 'if-match': etag },
    );
    assert.equal(response.status, 422, text);
  }

  assert.equal(await readFile(join(fixture.recipesDir, 'a-recipe', 'recipe.md'), 'utf8'), before);
});

test('a broken recipe is repaired through a whole-document write', async (t) => {
  const { fixture, server } = await withServer(t, { recipes: { 'a-recipe': BROKEN_RECIPE } });

  // Reading must succeed so the file can be fixed.
  const read = await api(server, '/api/recipes/a-recipe');
  assert.equal(read.status, 200);

  const detail = (await read.json()) as { frontmatter: unknown; frontmatterError: string; text: string };
  assert.equal(detail.frontmatter, null);
  assert.match(detail.frontmatterError, /recipe contract/);
  assert.equal(detail.text, BROKEN_RECIPE);

  // The structured endpoints cannot operate on it.
  const patchAttempt = await json(
    server,
    '/api/recipes/a-recipe/frontmatter',
    'PUT',
    { patch: { title: 'Fixed' } },
    { 'if-match': read.headers.get('etag') ?? '' },
  );
  assert.equal(patchAttempt.status, 422);

  // A whole-document write repairs it.
  const repaired = BROKEN_RECIPE.replace('surprise: true\n', '');
  const write = await json(
    server,
    '/api/recipes/a-recipe',
    'PUT',
    { text: repaired },
    { 'if-match': read.headers.get('etag') ?? '' },
  );
  assert.equal(write.status, 200);
  assert.equal(await readFile(recipeFile(fixture, 'a-recipe'), 'utf8'), repaired);

  // And it is now structurally editable.
  const after = await api(server, '/api/recipes/a-recipe');
  const afterBody = (await after.json()) as { frontmatter: { title: string } | null; frontmatterError: string | null };
  assert.equal(afterBody.frontmatterError, null);
  assert.equal(afterBody.frontmatter?.title, 'Broken Recipe');
});

test('renaming a recipe moves the directory and reports both URLs', async (t) => {
  const { fixture, server } = await withRichRecipe(t);
  const etag = (await api(server, '/api/recipes/chicken-tikka-masala')).headers.get('etag');
  assert.ok(etag);

  const response = await json(
    server,
    '/api/recipes/chicken-tikka-masala/rename',
    'POST',
    { to: 'tikka-masala' },
    { 'if-match': etag },
  );

  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), {
    from: 'chicken-tikka-masala',
    to: 'tikka-masala',
    previousUrl: '/recipes/chicken-tikka-masala/',
    url: '/recipes/tikka-masala/',
  });

  await assert.rejects(() => stat(join(fixture.recipesDir, 'chicken-tikka-masala')));
  assert.equal(await readFile(recipeFile(fixture, 'tikka-masala'), 'utf8'), RICH_RECIPE);

  const list = (await (await api(server, '/api/recipes')).json()) as {
    recipes: Array<{ slug: string }>;
  };
  assert.deepEqual(
    list.recipes.map((entry) => entry.slug),
    ['tikka-masala'],
  );
});

test('renaming into an occupied slug is refused', async (t) => {
  const second = '---\ntitle: Two\n---\n\n- b\n';
  const { fixture, server } = await withServer(t, { recipes: { one: RICH_RECIPE, two: second } });
  const etag = (await api(server, '/api/recipes/one')).headers.get('etag');
  assert.ok(etag);

  const response = await json(
    server,
    '/api/recipes/one/rename',
    'POST',
    { to: 'two' },
    { 'if-match': etag },
  );

  assert.equal(response.status, 409);
  assert.equal((await errorOf(response)).code, 'ALREADY_EXISTS');

  // Both recipes survive untouched.
  assert.equal(await readFile(recipeFile(fixture, 'one'), 'utf8'), RICH_RECIPE);
  assert.equal(await readFile(recipeFile(fixture, 'two'), 'utf8'), second);
});

test('renaming requires a matching entity tag and a valid target slug', async (t) => {
  const { fixture, server } = await withRichRecipe(t);
  const before = await readFile(recipeFile(fixture), 'utf8');
  const etag = (await api(server, '/api/recipes/chicken-tikka-masala')).headers.get('etag');
  assert.ok(etag);

  const missing = await json(server, '/api/recipes/chicken-tikka-masala/rename', 'POST', {
    to: 'something-else',
  });
  assert.equal(missing.status, 428);

  const stale = await json(
    server,
    '/api/recipes/chicken-tikka-masala/rename',
    'POST',
    { to: 'something-else' },
    { 'if-match': '"stale"' },
  );
  assert.equal(stale.status, 412);

  const badSlug = await json(
    server,
    '/api/recipes/chicken-tikka-masala/rename',
    'POST',
    { to: '../escape' },
    { 'if-match': etag },
  );
  assert.equal(badSlug.status, 400);
  assert.equal((await errorOf(badSlug)).code, 'SLUG_INVALID');

  const same = await json(
    server,
    '/api/recipes/chicken-tikka-masala/rename',
    'POST',
    { to: 'chicken-tikka-masala' },
    { 'if-match': etag },
  );
  assert.equal(same.status, 422);

  assert.equal(await readFile(recipeFile(fixture), 'utf8'), before);
});

test('deleting a recipe moves it into the trash, which can be listed and emptied', async (t) => {
  const { server } = await withServer(t, { recipes: { one: RICH_RECIPE, two: RICH_RECIPE } });

  const empty = (await (await api(server, '/api/trash')).json()) as { entries: unknown[] };
  assert.deepEqual(empty.entries, []);

  await api(server, '/api/recipes/one', { method: 'DELETE' });
  await api(server, '/api/recipes/two', { method: 'DELETE' });

  const listed = (await (await api(server, '/api/trash')).json()) as {
    entries: Array<{ name: string; slug: string }>;
  };
  assert.deepEqual(
    listed.entries.map((entry) => entry.slug).sort(),
    ['one', 'two'],
  );

  const target = listed.entries[0];
  assert.ok(target);

  const removed = await api(server, `/api/trash/${encodeURIComponent(target.name)}`, {
    method: 'DELETE',
  });
  assert.equal(removed.status, 200);

  const afterOne = (await (await api(server, '/api/trash')).json()) as { entries: unknown[] };
  assert.equal(afterOne.entries.length, 1);

  const emptied = await api(server, '/api/trash', { method: 'DELETE' });
  assert.equal(emptied.status, 200);
  assert.deepEqual(await emptied.json(), { removed: 1 });

  const afterAll = (await (await api(server, '/api/trash')).json()) as { entries: unknown[] };
  assert.deepEqual(afterAll.entries, []);
});

test('a trash entry name cannot reach outside the trash directory', async (t) => {
  const { server } = await withServer(t);

  // Encoded separators survive URL parsing and reach the name check.
  for (const name of ['..%2Fescape', 'nested%2Fentry', 'a%2F..%2Fb']) {
    const response = await api(server, `/api/trash/${name}`, { method: 'DELETE' });
    assert.equal(response.status, 400, name);
    assert.equal((await errorOf(response)).code, 'FILENAME_INVALID', name);
  }

  // A segment that is exactly a dot is removed by URL parsing before routing, so
  // the path collapses to the collection. That is a 404, not a traversal.
  for (const name of ['.', '%2e', '%2e%2e']) {
    const collapsed = await api(server, `/api/trash/${name}`, { method: 'DELETE' });
    assert.equal(collapsed.status, 404, name);
  }
});

test('an unreferenced image can be deleted through the API', async (t) => {
  const { fixture, server } = await withRichRecipe(t);
  await fixture.writeRecipe('chicken-tikka-masala', 'binary', 'extra.png');

  const etag = (await api(server, '/api/recipes/chicken-tikka-masala')).headers.get('etag');
  assert.ok(etag);

  const response = await api(server, '/api/recipes/chicken-tikka-masala/images/extra.png', {
    method: 'DELETE',
    headers: { 'if-match': etag },
  });

  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), { slug: 'chicken-tikka-masala', name: 'extra.png' });

  await assert.rejects(() =>
    stat(join(fixture.recipesDir, 'chicken-tikka-masala', 'extra.png')),
  );
});

test('the image named by the frontmatter cannot be deleted through the API', async (t) => {
  const { fixture, server } = await withRichRecipe(t);
  const etag = (await api(server, '/api/recipes/chicken-tikka-masala')).headers.get('etag');
  assert.ok(etag);

  const response = await api(server, '/api/recipes/chicken-tikka-masala/images/hero.jpg', {
    method: 'DELETE',
    headers: { 'if-match': etag },
  });

  assert.equal(response.status, 409);
  assert.match((await errorOf(response)).message, /image field/i);
  assert.equal(
    (await stat(join(fixture.recipesDir, 'chicken-tikka-masala', 'hero.jpg'))).isFile(),
    true,
  );
});

test('deleting an image requires a precondition and a real image name', async (t) => {
  const { server } = await withRichRecipe(t);
  const etag = (await api(server, '/api/recipes/chicken-tikka-masala')).headers.get('etag');
  assert.ok(etag);

  const missing = await api(server, '/api/recipes/chicken-tikka-masala/images/extra.png', {
    method: 'DELETE',
  });
  assert.equal(missing.status, 428);

  const notAnImage = await api(server, '/api/recipes/chicken-tikka-masala/images/recipe.md', {
    method: 'DELETE',
    headers: { 'if-match': etag },
  });
  assert.equal(notAnImage.status, 400);
  assert.equal((await errorOf(notAnImage)).code, 'FILENAME_INVALID');
});

test('a trashed recipe can be restored through the API', async (t) => {
  const { fixture, server } = await withServer(t, { recipes: { one: RICH_RECIPE } });

  await api(server, '/api/recipes/one', { method: 'DELETE' });
  const listed = (await (await api(server, '/api/trash')).json()) as {
    entries: Array<{ name: string }>;
  };
  const entry = listed.entries[0];
  assert.ok(entry);

  // No body: the recipe returns to its recorded slug.
  const restored = await api(server, `/api/trash/${encodeURIComponent(entry.name)}/restore`, {
    method: 'POST',
  });

  assert.equal(restored.status, 200);
  assert.deepEqual(await restored.json(), {
    from: entry.name,
    slug: 'one',
    url: '/recipes/one/',
  });

  assert.equal(await readFile(recipeFile(fixture, 'one'), 'utf8'), RICH_RECIPE);

  const after = (await (await api(server, '/api/trash')).json()) as { entries: unknown[] };
  assert.deepEqual(after.entries, []);

  // And it is listed as a recipe again.
  const recipes = (await (await api(server, '/api/recipes')).json()) as {
    recipes: Array<{ slug: string }>;
  };
  assert.deepEqual(
    recipes.recipes.map((item) => item.slug),
    ['one'],
  );
});

test('a restore can target a different slug when the original is taken', async (t) => {
  const { fixture, server } = await withServer(t, { recipes: { one: RICH_RECIPE } });

  await api(server, '/api/recipes/one', { method: 'DELETE' });
  const entry = (
    (await (await api(server, '/api/trash')).json()) as { entries: Array<{ name: string }> }
  ).entries[0];
  assert.ok(entry);

  // Something else takes the slug.
  await json(server, '/api/recipes', 'POST', { slug: 'one' });

  const collision = await api(server, `/api/trash/${encodeURIComponent(entry.name)}/restore`, {
    method: 'POST',
  });
  assert.equal(collision.status, 409);
  assert.equal((await errorOf(collision)).code, 'ALREADY_EXISTS');

  const renamed = await json(
    server,
    `/api/trash/${encodeURIComponent(entry.name)}/restore`,
    'POST',
    { to: 'one-restored' },
  );
  assert.equal(renamed.status, 200);
  assert.equal(await readFile(recipeFile(fixture, 'one-restored'), 'utf8'), RICH_RECIPE);
});

test('a restore rejects a missing entry, a bad slug, and a malformed body', async (t) => {
  const { fixture, server } = await withServer(t, { recipes: { one: RICH_RECIPE } });

  await api(server, '/api/recipes/one', { method: 'DELETE' });
  const entry = (
    (await (await api(server, '/api/trash')).json()) as { entries: Array<{ name: string }> }
  ).entries[0];
  assert.ok(entry);

  const absent = await api(server, '/api/trash/no-such-entry/restore', { method: 'POST' });
  assert.equal(absent.status, 404);

  const badSlug = await json(server, `/api/trash/${encodeURIComponent(entry.name)}/restore`, 'POST', {
    to: '../escape',
  });
  assert.equal(badSlug.status, 400);
  assert.equal((await errorOf(badSlug)).code, 'SLUG_INVALID');

  const wrongType = await json(server, `/api/trash/${encodeURIComponent(entry.name)}/restore`, 'POST', {
    to: 42,
  });
  assert.equal(wrongType.status, 400);

  // A malformed body must not silently fall back to the recorded slug.
  const malformed = await api(server, `/api/trash/${encodeURIComponent(entry.name)}/restore`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: '{ not json',
  });
  assert.equal(malformed.status, 400);
  assert.equal((await errorOf(malformed)).code, 'INVALID_JSON');

  // Nothing moved at any point.
  assert.equal((await listTrashServed(server)).length, 1);
  await assert.rejects(() => stat(join(fixture.recipesDir, 'one')));
});

async function listTrashServed(server: RunningServer): Promise<Array<{ name: string }>> {
  const body = (await (await api(server, '/api/trash')).json()) as {
    entries: Array<{ name: string }>;
  };
  return body.entries;
}

test('a create that supplies its own text is validated too', async (t) => {
  const { server } = await withServer(t);

  const bad = await json(server, '/api/recipes', 'POST', {
    slug: 'supplied-recipe',
    text: '## Ingredients\n\n- a\n',
  });
  assert.equal(bad.status, 422);

  const good = await json(server, '/api/recipes', 'POST', {
    slug: 'supplied-recipe',
    text: '---\ntitle: Supplied\n---\n\n## Ingredients\n\n- a\n',
  });
  assert.equal(good.status, 201);
});

test('an update body without text is rejected', async (t) => {
  const { server } = await withServer(t, { recipes: { 'a-recipe': '# One\n' } });
  const etag = (await api(server, '/api/recipes/a-recipe')).headers.get('etag');
  assert.ok(etag);

  const response = await json(server, '/api/recipes/a-recipe', 'PUT', { body: 'nope' }, { 'if-match': etag });
  assert.equal(response.status, 400);
  assert.equal((await errorOf(response)).code, 'INVALID_BODY');
});

test('conditional delete refuses to trash a recipe edited since it was opened', async (t) => {
  const { fixture, server } = await withServer(t, { recipes: { one: RICH_RECIPE } });
  const url = '/api/recipes/one';
  const etag = (await api(server, url)).headers.get('etag');
  assert.ok(etag);
  const edited = `${RICH_RECIPE}\nNew notes\n`;
  await writeFile(recipeFile(fixture, 'one'), edited);
  const stale = await api(server, url, { method: 'DELETE', headers: { 'if-match': etag } });
  assert.equal(stale.status, 412);
  assert.equal(await readFile(recipeFile(fixture, 'one'), 'utf8'), edited);
  assert.deepEqual(await listTrashServed(server), []);
  const current = (await api(server, url)).headers.get('etag');
  assert.ok(current);
  assert.equal((await api(server, url, { method: 'DELETE', headers: { 'if-match': current } })).status, 200);
});

test('deleting a recipe moves it to the manager trash', async (t) => {
  const { fixture, server } = await withServer(t, { recipes: { doomed: '# Doomed\n' } });

  const response = await api(server, '/api/recipes/doomed', { method: 'DELETE' });
  assert.equal(response.status, 200);

  const body = (await response.json()) as { slug: string; trashPath: string };
  assert.equal(body.slug, 'doomed');
  assert.ok(body.trashPath.includes('.kitchook-cms'));

  const remaining = await readdir(fixture.recipesDir);
  assert.deepEqual(remaining, []);
  assert.equal(await readFile(join(body.trashPath, 'recipe.md'), 'utf8'), '# Doomed\n');
});

test('deleting a missing recipe is a 404', async (t) => {
  const { server } = await withServer(t);

  const response = await api(server, '/api/recipes/absent-recipe', { method: 'DELETE' });
  assert.equal(response.status, 404);
});

test('an image uploads once and can be replaced with its entity tag', async (t) => {
  const { server } = await withServer(t, { recipes: { 'a-recipe': '# A\n' } });
  const first = new Uint8Array([1, 2, 3, 4]);

  const created = await api(server, '/api/recipes/a-recipe/images?name=hero.png', {
    method: 'POST',
    headers: { 'content-type': 'image/png' },
    body: first,
  });
  assert.equal(created.status, 201);
  const etag = created.headers.get('etag');
  assert.ok(etag);

  const duplicate = await api(server, '/api/recipes/a-recipe/images?name=hero.png', {
    method: 'POST',
    headers: { 'content-type': 'image/png' },
    body: new Uint8Array([9]),
  });
  assert.equal(duplicate.status, 409);

  const replaced = await api(server, '/api/recipes/a-recipe/images?name=hero.png', {
    method: 'POST',
    headers: { 'content-type': 'image/png', 'if-match': etag },
    body: new Uint8Array([5, 6]),
  });
  assert.equal(replaced.status, 201);
});

test('an uploaded image is served with its content type and supports revalidation', async (t) => {
  const { server } = await withServer(t, { recipes: { 'a-recipe': '# A\n' } });
  const bytes = new Uint8Array([137, 80, 78, 71]);

  await api(server, '/api/recipes/a-recipe/images?name=hero.png', {
    method: 'POST',
    headers: { 'content-type': 'image/png' },
    body: bytes,
  });

  const served = await api(server, '/api/recipes/a-recipe/images/hero.png');
  assert.equal(served.status, 200);
  assert.equal(served.headers.get('content-type'), 'image/png');
  assert.deepEqual([...new Uint8Array(await served.arrayBuffer())], [...bytes]);

  const etag = served.headers.get('etag');
  assert.ok(etag);

  const revalidated = await api(server, '/api/recipes/a-recipe/images/hero.png', {
    headers: { 'if-none-match': etag },
  });
  assert.equal(revalidated.status, 304);
});

test('an unsupported image name is rejected', async (t) => {
  const { server } = await withServer(t, { recipes: { 'a-recipe': '# A\n' } });

  const response = await api(server, '/api/recipes/a-recipe/images?name=payload.svg', {
    method: 'POST',
    headers: { 'content-type': 'image/svg+xml' },
    body: new Uint8Array([1]),
  });

  assert.equal(response.status, 400);
  assert.equal((await errorOf(response)).code, 'FILENAME_INVALID');
});

test('mutating requests without the proof header are refused', async (t) => {
  const { server } = await withServer(t);

  const response = await fetch(new URL('/api/recipes', server.origin), {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ slug: 'sneaky-recipe' }),
  });

  assert.equal(response.status, 403);
  assert.equal((await errorOf(response)).code, 'MISSING_REQUEST_HEADER');
});

test('a forged Host header is refused, blocking DNS rebinding', async (t) => {
  const { server } = await withServer(t);

  const forged = await raw(server, { path: '/api/recipes', headers: { host: 'evil.example' } });
  assert.equal(forged.status, 403);
  assert.match(forged.body, /HOST_NOT_ALLOWED/);

  const legitimate = await raw(server, {
    path: '/api/recipes',
    headers: { host: `127.0.0.1:${server.port}` },
  });
  assert.equal(legitimate.status, 200);
});

test('a mutating request from a foreign origin is refused', async (t) => {
  const { server } = await withServer(t);

  const response = await raw(server, {
    method: 'DELETE',
    path: '/api/recipes/anything',
    headers: {
      host: `127.0.0.1:${server.port}`,
      origin: 'https://evil.example',
      'x-kitchook-cms': '1',
    },
  });

  assert.equal(response.status, 403);
  assert.match(response.body, /ORIGIN_NOT_ALLOWED/);
});

test('malformed and oversized bodies are rejected', async (t) => {
  const { server } = await withServer(t);

  const malformed = await api(server, '/api/recipes', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: '{ not json',
  });
  assert.equal(malformed.status, 400);
  assert.equal((await errorOf(malformed)).code, 'INVALID_JSON');

  const wrongType = await api(server, '/api/recipes', {
    method: 'POST',
    headers: { 'content-type': 'text/plain' },
    body: 'slug=x',
  });
  assert.equal(wrongType.status, 415);

  const oversized = await api(server, '/api/recipes', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ slug: 'big', text: 'x'.repeat(1_000_001) }),
  });
  assert.equal(oversized.status, 413);
  assert.equal((await errorOf(oversized)).code, 'BODY_TOO_LARGE');
});

test('unknown routes and unsupported methods are reported distinctly', async (t) => {
  const { server } = await withServer(t);

  const missing = await api(server, '/api/nothing-here');
  assert.equal(missing.status, 404);
  assert.equal((await errorOf(missing)).code, 'ROUTE_NOT_FOUND');

  const wrongMethod = await api(server, '/api/recipes', { method: 'PATCH' });
  assert.equal(wrongMethod.status, 405);
  assert.match(wrongMethod.headers.get('allow') ?? '', /GET/);
  assert.match(wrongMethod.headers.get('allow') ?? '', /POST/);
});

test('serving an image that links outside the collection is refused', async (t) => {
  const { fixture, server } = await withServer(t, { recipes: { 'a-recipe': '# A\n' } });
  const outside = await createContentDirectory();
  t.after(() => outside.cleanup());

  const { symlink, rm, writeFile } = await import('node:fs/promises');
  const link = join(fixture.recipesDir, 'a-recipe', 'hero.png');
  await writeFile(join(outside.root, 'secret.png'), 'secret');
  await rm(link).catch(() => undefined);
  await symlink(join(outside.root, 'secret.png'), link);

  const response = await api(server, '/api/recipes/a-recipe/images/hero.png');
  assert.equal(response.status, 403);
});

const RICH_RECIPE = [
  '---',
  'title: Chicken Tikka Masala',
  'description: Creamy tomato-based chicken curry for a comforting weeknight dinner.',
  '# keep this comment',
  'tags:',
  '  - chicken',
  '  - curry',
  'prep_minutes: 20',
  'favorite: true',
  'image: hero.jpg',
  'created: 2026-03-01',
  'status: active',
  '---',
  '',
  '## Ingredients',
  '',
  '- 2 lb chicken thighs',
  '',
  '## Instructions',
  '',
  '1. Cook it.',
  '',
].join('\n');

async function withRichRecipe(t: TestContext): Promise<Harness> {
  const harness = await withServer(t, { recipes: { 'chicken-tikka-masala': RICH_RECIPE } });
  await harness.fixture.writeRecipe('chicken-tikka-masala', 'binary', 'hero.jpg');
  return harness;
}

function recipeFile(fixture: ContentFixture, slug = 'chicken-tikka-masala'): string {
  return join(fixture.recipesDir, slug, 'recipe.md');
}

test('listing recipes includes parsed frontmatter for each entry', async (t) => {
  const { server } = await withRichRecipe(t);

  const body = (await (await api(server, '/api/recipes')).json()) as {
    recipes: Array<{ slug: string; frontmatter: { title: string; tags: string[] } | null; frontmatterError: string | null }>;
  };

  const entry = body.recipes[0];
  assert.ok(entry);
  assert.equal(entry.frontmatter?.title, 'Chicken Tikka Masala');
  assert.deepEqual(entry.frontmatter?.tags, ['chicken', 'curry']);
  assert.equal(entry.frontmatterError, null);
});

test('reading a recipe returns frontmatter and the body separately', async (t) => {
  const { server } = await withRichRecipe(t);

  const response = await api(server, '/api/recipes/chicken-tikka-masala');
  assert.equal(response.status, 200);

  const body = (await response.json()) as {
    frontmatter: { title: string; prep_minutes: number; image: string; created: string };
    frontmatterError: string | null;
    body: string;
    text: string;
  };

  assert.equal(body.frontmatter.title, 'Chicken Tikka Masala');
  assert.equal(body.frontmatter.prep_minutes, 20);
  assert.equal(body.frontmatter.image, 'hero.jpg');
  assert.equal(body.frontmatter.created, '2026-03-01');
  assert.equal(body.frontmatterError, null);
  assert.match(body.body, /## Ingredients/);
  assert.doesNotMatch(body.body, /title:/);
  assert.match(body.text, /^---/);
});

test('a recipe with broken frontmatter is still readable so it can be repaired', async (t) => {
  const broken = '---\ntitle: X\nsurprise: true\n---\n\n## Ingredients\n';
  const { server } = await withServer(t, { recipes: { 'a-recipe': broken } });

  const response = await api(server, '/api/recipes/a-recipe');
  assert.equal(response.status, 200);

  const body = (await response.json()) as { frontmatter: unknown; frontmatterError: string; text: string };
  assert.equal(body.frontmatter, null);
  assert.match(body.frontmatterError, /recipe contract/);
  assert.equal(body.text, broken);
});

test('a frontmatter patch updates fields and preserves the rest of the file', async (t) => {
  const { fixture, server } = await withRichRecipe(t);

  const read = await api(server, '/api/recipes/chicken-tikka-masala');
  const etag = read.headers.get('etag');
  assert.ok(etag);

  const response = await json(
    server,
    '/api/recipes/chicken-tikka-masala/frontmatter',
    'PUT',
    { patch: { prep_minutes: 25, tags: ['chicken', 'quick'], source: { name: 'Somewhere' } } },
    { 'if-match': etag },
  );

  assert.equal(response.status, 200);
  const body = (await response.json()) as { changed: boolean; frontmatter: { prep_minutes: number; tags: string[] } };
  assert.equal(body.changed, true);
  assert.equal(body.frontmatter.prep_minutes, 25);
  assert.deepEqual(body.frontmatter.tags, ['chicken', 'quick']);
  assert.notEqual(response.headers.get('etag'), etag);

  const onDisk = await readFile(recipeFile(fixture), 'utf8');
  assert.match(onDisk, /prep_minutes: 25/);
  assert.match(onDisk, /# keep this comment/);
  assert.match(onDisk, /## Ingredients\n\n- 2 lb chicken thighs/);
  assert.match(onDisk, /^title: Chicken Tikka Masala$/m);
});

test('a frontmatter patch that changes nothing leaves the file untouched', async (t) => {
  const { fixture, server } = await withRichRecipe(t);
  const before = await readFile(recipeFile(fixture), 'utf8');

  const read = await api(server, '/api/recipes/chicken-tikka-masala');
  const etag = read.headers.get('etag');
  assert.ok(etag);

  const response = await json(
    server,
    '/api/recipes/chicken-tikka-masala/frontmatter',
    'PUT',
    { patch: { prep_minutes: 20 } },
    { 'if-match': etag },
  );

  assert.equal(response.status, 200);
  assert.equal(((await response.json()) as { changed: boolean }).changed, false);
  // The entity tag is unchanged precisely because the bytes are unchanged.
  assert.equal(response.headers.get('etag'), etag);
  assert.equal(await readFile(recipeFile(fixture), 'utf8'), before);
});

test('a frontmatter patch requires a matching entity tag', async (t) => {
  const { fixture, server } = await withRichRecipe(t);
  const before = await readFile(recipeFile(fixture), 'utf8');

  const missing = await json(server, '/api/recipes/chicken-tikka-masala/frontmatter', 'PUT', {
    patch: { prep_minutes: 99 },
  });
  assert.equal(missing.status, 428);

  const stale = await json(
    server,
    '/api/recipes/chicken-tikka-masala/frontmatter',
    'PUT',
    { patch: { prep_minutes: 99 } },
    { 'if-match': '"stale"' },
  );
  assert.equal(stale.status, 412);

  assert.equal(await readFile(recipeFile(fixture), 'utf8'), before);
});

test('an invalid patch is rejected without touching the file', async (t) => {
  const { fixture, server } = await withRichRecipe(t);
  const before = await readFile(recipeFile(fixture), 'utf8');

  const read = await api(server, '/api/recipes/chicken-tikka-masala');
  const etag = read.headers.get('etag');
  assert.ok(etag);

  const unknown = await json(
    server,
    '/api/recipes/chicken-tikka-masala/frontmatter',
    'PUT',
    { patch: { not_a_field: 1 } },
    { 'if-match': etag },
  );
  assert.equal(unknown.status, 422);

  // Removing the required title must be refused, because the result would not
  // satisfy the contract the generator enforces.
  const noTitle = await json(
    server,
    '/api/recipes/chicken-tikka-masala/frontmatter',
    'PUT',
    { patch: { title: null } },
    { 'if-match': etag },
  );
  assert.equal(noTitle.status, 422);
  assert.match((await errorOf(noTitle)).message, /title/);

  const badDifficulty = await json(
    server,
    '/api/recipes/chicken-tikka-masala/frontmatter',
    'PUT',
    { patch: { difficulty: 'extreme' } },
    { 'if-match': etag },
  );
  assert.equal(badDifficulty.status, 422);

  assert.equal(await readFile(recipeFile(fixture), 'utf8'), before);
});

test('a frontmatter patch body without a patch object is rejected', async (t) => {
  const { server } = await withRichRecipe(t);
  const etag = (await api(server, '/api/recipes/chicken-tikka-masala')).headers.get('etag');
  assert.ok(etag);

  const response = await json(
    server,
    '/api/recipes/chicken-tikka-masala/frontmatter',
    'PUT',
    { fields: {} },
    { 'if-match': etag },
  );
  assert.equal(response.status, 400);
});

test('reading a recipe returns its body sections', async (t) => {
  const { server } = await withRichRecipe(t);

  const body = (await (await api(server, '/api/recipes/chicken-tikka-masala')).json()) as {
    sections: Array<{ index: number; heading: string; structured: boolean; content: { kind: string } }>;
  };

  assert.deepEqual(
    body.sections.map((section) => [section.heading, section.content.kind, section.structured]),
    [
      ['Ingredients', 'ingredients', true],
      ['Instructions', 'instructions', true],
    ],
  );
});

test('a body patch edits one section and leaves the frontmatter untouched', async (t) => {
  const { fixture, server } = await withRichRecipe(t);
  const etag = (await api(server, '/api/recipes/chicken-tikka-masala')).headers.get('etag');
  assert.ok(etag);

  const response = await json(
    server,
    '/api/recipes/chicken-tikka-masala/body',
    'PUT',
    {
      patch: {
        0: {
          kind: 'ingredients',
          groups: [{ name: null, items: ['3 lb chicken thighs', '1 cup yogurt'] }],
        },
      },
    },
    { 'if-match': etag },
  );

  assert.equal(response.status, 200);
  assert.equal(((await response.json()) as { changed: boolean }).changed, true);
  assert.notEqual(response.headers.get('etag'), etag);

  const onDisk = await readFile(recipeFile(fixture), 'utf8');
  assert.match(onDisk, /- 3 lb chicken thighs/);
  assert.match(onDisk, /- 1 cup yogurt/);
  assert.match(onDisk, /1\. Cook it\./);
  assert.match(onDisk, /# keep this comment/);
  assert.match(onDisk, /^title: Chicken Tikka Masala$/m);
});

test('a body patch that changes nothing leaves the file untouched', async (t) => {
  const { fixture, server } = await withRichRecipe(t);
  const before = await readFile(recipeFile(fixture), 'utf8');
  const read = await api(server, '/api/recipes/chicken-tikka-masala');
  const etag = read.headers.get('etag');
  assert.ok(etag);

  const { sections } = (await read.json()) as { sections: Array<{ index: number; content: unknown }> };
  const patch = Object.fromEntries(sections.map((section) => [String(section.index), section.content]));

  const response = await json(
    server,
    '/api/recipes/chicken-tikka-masala/body',
    'PUT',
    { patch },
    { 'if-match': etag },
  );

  assert.equal(response.status, 200);
  assert.equal(((await response.json()) as { changed: boolean }).changed, false);
  assert.equal(response.headers.get('etag'), etag);
  assert.equal(await readFile(recipeFile(fixture), 'utf8'), before);
});

test('a body patch requires a matching entity tag', async (t) => {
  const { fixture, server } = await withRichRecipe(t);
  const before = await readFile(recipeFile(fixture), 'utf8');
  const patch = { 0: { kind: 'ingredients', groups: [{ name: null, items: ['x'] }] } };

  const missing = await json(server, '/api/recipes/chicken-tikka-masala/body', 'PUT', { patch });
  assert.equal(missing.status, 428);

  const stale = await json(
    server,
    '/api/recipes/chicken-tikka-masala/body',
    'PUT',
    { patch },
    { 'if-match': '"stale"' },
  );
  assert.equal(stale.status, 412);
  assert.equal(await readFile(recipeFile(fixture), 'utf8'), before);
});

test('an invalid body patch is rejected without touching the file', async (t) => {
  const { fixture, server } = await withRichRecipe(t);
  const before = await readFile(recipeFile(fixture), 'utf8');
  const etag = (await api(server, '/api/recipes/chicken-tikka-masala')).headers.get('etag');
  assert.ok(etag);

  const cases: Array<Record<string, unknown>> = [
    // Unknown section index.
    { 9: { kind: 'ingredients', groups: [] } },
    // Kind does not match the section on disk.
    { 0: { kind: 'list', items: ['x'] } },
    // A value that would become a heading.
    { 1: { kind: 'instructions', groups: [{ name: null, items: ['## Injected'] }] } },
    // A value that would add a second line.
    { 1: { kind: 'instructions', groups: [{ name: null, items: ['ok\n## Injected'] }] } },
    // Non-numeric key.
    { ingredients: { kind: 'ingredients', groups: [] } },
  ];

  for (const patch of cases) {
    const response = await json(
      server,
      '/api/recipes/chicken-tikka-masala/body',
      'PUT',
      { patch },
      { 'if-match': etag },
    );
    assert.equal(response.status, 422, JSON.stringify(patch));
  }

  assert.equal(await readFile(recipeFile(fixture), 'utf8'), before);
});

test('an unrecognised section can only be edited as raw Markdown', async (t) => {
  const odd = [
    '---',
    'title: Odd Recipe',
    '---',
    '',
    '## Optional Ingredients',
    'Vegetables: whatever is in the fridge.',
    '',
    '## Instructions',
    '',
    '1. Cook.',
    '',
  ].join('\n');

  const { server } = await withServer(t, { recipes: { 'odd-recipe': odd } });
  const read = await api(server, '/api/recipes/odd-recipe');
  const etag = read.headers.get('etag');
  assert.ok(etag);

  const { sections } = (await read.json()) as {
    sections: Array<{ index: number; heading: string; structured: boolean; content: { kind: string } }>;
  };
  assert.equal(sections[0]?.content.kind, 'raw');
  assert.equal(sections[0]?.structured, false);

  // Restructuring it would silently change the author's prose into a list.
  const restructured = await json(
    server,
    '/api/recipes/odd-recipe/body',
    'PUT',
    { patch: { 0: { kind: 'ingredients', groups: [{ name: null, items: ['Vegetables'] }] } } },
    { 'if-match': etag },
  );
  assert.equal(restructured.status, 422);

  const asRaw = await json(
    server,
    '/api/recipes/odd-recipe/body',
    'PUT',
    { patch: { 0: { kind: 'raw', markdown: 'Vegetables: whatever is left.' } } },
    { 'if-match': etag },
  );
  assert.equal(asRaw.status, 200);
});
