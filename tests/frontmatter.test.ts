import assert from 'node:assert/strict';
import test from 'node:test';
import {
  FRONTMATTER_FIELDS,
  applyFrontmatterPatch,
  joinRecipeDocument,
  parseFrontmatter,
  readFrontmatter,
  renderFrontmatter,
  splitRecipeDocument,
  toFrontmatterView,
  validateFrontmatter,
} from '../src/core/frontmatter.ts';
import { parseDocument } from 'yaml';
import { expectSyncError } from './assertions.ts';

const SOURCE = [
  'title: Chicken Tikka Masala',
  'description: Creamy tomato-based chicken curry for a comforting weeknight dinner.',
  '# the author left a comment here',
  'aliases:',
  '  - Chicken Tikka',
  'tags:',
  '  - chicken',
  '  - curry',
  'prep_minutes: 20',
  'cook_minutes: 35',
  'servings: 4',
  'difficulty: easy',
  'favorite: true',
  'image: hero.jpg',
  'source:',
  '  name: Example Recipe Source',
  '  url: https://example.com/chicken-tikka-masala',
  'created: 2026-03-01',
  'status: active',
].join('\n');

const BODY = '## Ingredients\n\n- 2 lb chicken thighs\n\n## Instructions\n\n1. Cook it.\n';

const DOCUMENT = `---\n${SOURCE}\n---\n\n${BODY}`;

test('a recipe document splits without normalizing any part of it', () => {
  const parts = splitRecipeDocument(DOCUMENT);

  assert.equal(parts.prefix, '---\n');
  assert.equal(parts.source, SOURCE);
  assert.equal(parts.suffix, `\n---\n\n${BODY}`);
  assert.equal(joinRecipeDocument(parts.prefix, parts.source, parts.suffix), DOCUMENT);
});

test('a document without a frontmatter block is rejected', () => {
  expectSyncError('VALIDATION_FAILED', () => splitRecipeDocument('## Ingredients\n'));
});

test('an unclosed frontmatter block is rejected', () => {
  expectSyncError('VALIDATION_FAILED', () => splitRecipeDocument('---\ntitle: X\n\n## Body\n'));
});

test('source links must be web URLs', () => {
  for (const url of ['not a url', 'javascript:alert(1)', 'file:///private', 'data:text/html,test']) {
    expectSyncError('VALIDATION_FAILED', () => validateFrontmatter({ title: 'X', source: { url } }));
  }
});

test('re-rendering unmodified source is byte-identical', () => {
  // This is the property that keeps diffs clean: an editor that reads and
  // writes without changing anything must not churn the file.
  const parts = splitRecipeDocument(DOCUMENT);
  assert.equal(renderFrontmatter(parseDocument(parts.source)), parts.source);
});

test('an empty patch leaves the document byte-identical', () => {
  const parts = splitRecipeDocument(DOCUMENT);
  assert.equal(applyFrontmatterPatch(parts.source, {}), parts.source);
});

test('a single field patch changes exactly one line', () => {
  const parts = splitRecipeDocument(DOCUMENT);
  const patched = applyFrontmatterPatch(parts.source, { prep_minutes: 25 });

  const before = parts.source.split('\n');
  const after = patched.split('\n');

  assert.equal(after.length, before.length);
  const changed = before.filter((line, index) => line !== after[index]);
  assert.deepEqual(changed, ['prep_minutes: 20']);
  assert.equal(after.includes('prep_minutes: 25'), true);
});

test('a patch preserves comments, quoting, and key order', () => {
  const parts = splitRecipeDocument(DOCUMENT);
  const patched = applyFrontmatterPatch(parts.source, { favorite: false });

  assert.match(patched, /# the author left a comment here/);
  assert.equal(patched.split('\n')[0], 'title: Chicken Tikka Masala');
  assert.equal(patched.split('\n')[2], '# the author left a comment here');

  // Untouched keys keep their original position rather than being reordered.
  assert.ok(patched.indexOf('title:') < patched.indexOf('tags:'));
  assert.ok(patched.indexOf('tags:') < patched.indexOf('source:'));
});

test('a patch replaces a list in place and keeps block style', () => {
  const parts = splitRecipeDocument(DOCUMENT);
  const patched = applyFrontmatterPatch(parts.source, { tags: ['chicken', 'quick'] });

  assert.match(patched, /tags:\n {2}- chicken\n {2}- quick\n/);
  assert.doesNotMatch(patched, /\[/);
});

test('a patch writes nested mappings in block style', () => {
  const parts = splitRecipeDocument(DOCUMENT);
  const patched = applyFrontmatterPatch(parts.source, {
    source: { name: 'New Source', url: 'https://example.com/new' },
  });

  assert.match(patched, /source:\n {2}name: New Source\n {2}url: https:\/\/example\.com\/new\n/);
});

test('null and empty values remove a field', () => {
  const parts = splitRecipeDocument(DOCUMENT);
  const patched = applyFrontmatterPatch(parts.source, {
    source: null,
    favorite: null,
    aliases: [],
    image: '',
  });

  assert.doesNotMatch(patched, /^source:/m);
  assert.doesNotMatch(patched, /^favorite:/m);
  assert.doesNotMatch(patched, /^aliases:/m);
  assert.doesNotMatch(patched, /^image:/m);
});

test('a new field is appended without disturbing existing keys', () => {
  const parts = splitRecipeDocument(DOCUMENT);
  const patched = applyFrontmatterPatch(parts.source, { updated: '2026-09-11' });

  assert.match(patched, /\nupdated: 2026-09-11$/);
  assert.ok(patched.startsWith(SOURCE));
});

test('unknown fields are refused rather than written', () => {
  const parts = splitRecipeDocument(DOCUMENT);
  expectSyncError('VALIDATION_FAILED', () => applyFrontmatterPatch(parts.source, { nope: 1 }));
  expectSyncError('VALIDATION_FAILED', () => applyFrontmatterPatch(parts.source, { hero: 'x.jpg' }));
});

test('every contract field is patchable', () => {
  const expected = ['title', 'description', 'aliases', 'tags', 'categories', 'cuisine', 'meal', 'prep_minutes', 'cook_minutes', 'total_minutes', 'servings', 'difficulty', 'favorite', 'image', 'source', 'created', 'updated', 'status'];
  assert.deepEqual([...FRONTMATTER_FIELDS].sort(), expected.sort());
});

test('parsing applies the documented defaults', () => {
  const parsed = parseFrontmatter('title: Just A Title');

  assert.equal(parsed.title, 'Just A Title');
  assert.deepEqual(parsed.aliases, []);
  assert.deepEqual(parsed.tags, []);
  assert.equal(parsed.favorite, false);
  assert.equal(parsed.status, 'active');
  assert.equal(parsed.image, undefined);
});

test('parsing rejects unknown fields and missing titles', () => {
  expectSyncError('VALIDATION_FAILED', () => parseFrontmatter('title: X\nsurprise: true'));
  expectSyncError('VALIDATION_FAILED', () => parseFrontmatter('description: no title'));
  expectSyncError('VALIDATION_FAILED', () => parseFrontmatter('title: "  "'));
  expectSyncError('VALIDATION_FAILED', () => parseFrontmatter('title: X\nstatus: published'));
  expectSyncError('VALIDATION_FAILED', () => parseFrontmatter('title: [unclosed'));
});

test('the validated schema matches what the generator enforces', () => {
  // `image` is the one field the shared package omits, because the generator
  // resolves it through Astro's image() helper.
  const withoutImage = validateFrontmatter({ title: 'X' });
  assert.equal(withoutImage.image, undefined);

  const withImage = validateFrontmatter({ title: 'X', image: 'hero.jpg' });
  assert.equal(withImage.image, 'hero.jpg');

  expectSyncError('VALIDATION_FAILED', () => validateFrontmatter({ title: 'X', image: '' }));
});

test('the view is JSON friendly with dates as calendar days', () => {
  const view = toFrontmatterView(parseFrontmatter(SOURCE));

  assert.equal(view.title, 'Chicken Tikka Masala');
  assert.deepEqual(view.tags, ['chicken', 'curry']);
  assert.equal(view.prep_minutes, 20);
  assert.equal(view.favorite, true);
  assert.equal(view.image, 'hero.jpg');
  assert.deepEqual(view.source, {
    name: 'Example Recipe Source',
    url: 'https://example.com/chicken-tikka-masala',
  });
  assert.equal(view.created, '2026-03-01');
  assert.equal(view.updated, null);
  assert.equal(view.status, 'active');
  assert.equal(view.description?.startsWith('Creamy tomato-based'), true);
});

test('reading tolerates a broken document so it can still be repaired', () => {
  const broken = readFrontmatter('---\ntitle: X\noops: true\n---\n\nBody\n');

  assert.equal(broken.view, null);
  assert.equal(broken.frontmatter, null);
  assert.match(broken.error ?? '', /recipe contract/);
  assert.match(broken.error ?? '', /oops/);
  assert.equal(broken.body, '---\ntitle: X\noops: true\n---\n\nBody\n');

  const missing = readFrontmatter('## No frontmatter\n');
  assert.match(missing.error ?? '', /must begin with a frontmatter block/);

  const good = readFrontmatter(DOCUMENT);
  assert.equal(good.error, null);
  assert.equal(good.body, `\n${BODY}`);
});
