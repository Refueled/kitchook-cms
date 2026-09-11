import assert from 'node:assert/strict';
import test from 'node:test';
import { buildPatch, isDirty, toFormState } from '../src/form.ts';
import type { FrontmatterView } from '../src/types.ts';

const VIEW: FrontmatterView = {
  title: 'Chicken Tikka Masala',
  description: 'Creamy tomato-based chicken curry.',
  aliases: ['Chicken Tikka'],
  tags: ['chicken', 'curry'],
  categories: ['dinner'],
  cuisine: ['indian'],
  meal: ['dinner'],
  prep_minutes: 20,
  cook_minutes: 35,
  total_minutes: 85,
  servings: 4,
  difficulty: 'easy',
  favorite: true,
  image: 'hero.jpg',
  source: { name: 'Example', url: 'https://example.com/recipe' },
  created: '2026-03-01',
  updated: null,
  status: 'active',
};

test('the form state captures every contract field', () => {
  const form = toFormState(VIEW);

  assert.equal(form.title, 'Chicken Tikka Masala');
  assert.equal(form.prepMinutes, '20');
  assert.equal(form.servings, '4');
  assert.equal(form.sourceName, 'Example');
  assert.deepEqual(form.tags, ['chicken', 'curry']);
  assert.equal(form.updated, '');
  assert.equal(form.status, 'active');
});

test('an untouched form produces an empty patch', () => {
  const initial = toFormState(VIEW);
  const result = buildPatch(initial, toFormState(VIEW));

  assert.deepEqual(result.patch, {});
  assert.deepEqual(result.errors, []);
  assert.equal(isDirty(result), false);
});

test('only changed fields reach the patch', () => {
  const initial = toFormState(VIEW);
  const current = { ...initial, prepMinutes: '25' };
  const result = buildPatch(initial, current);

  assert.deepEqual(result.patch, { prep_minutes: 25 });
  assert.equal(isDirty(result), true);
});

test('clearing a value removes the field rather than writing an empty one', () => {
  const initial = toFormState(VIEW);
  const result = buildPatch(initial, {
    ...initial,
    description: '   ',
    image: '',
    sourceName: '',
    sourceUrl: '',
    tags: [],
    difficulty: '',
  });

  assert.deepEqual(result.patch, {
    description: null,
    difficulty: null,
    image: null,
    source: null,
    tags: null,
  });
});

test('numeric-looking servings become numbers and other text stays a string', () => {
  const initial = toFormState(VIEW);

  assert.deepEqual(buildPatch(initial, { ...initial, servings: '6' }).patch, { servings: 6 });
  assert.deepEqual(buildPatch(initial, { ...initial, servings: 'Makes 2 loaves' }).patch, {
    servings: 'Makes 2 loaves',
  });
  assert.deepEqual(buildPatch(initial, { ...initial, servings: '' }).patch, { servings: null });
});

test('minutes must be whole numbers', () => {
  const initial = toFormState(VIEW);

  const invalid = buildPatch(initial, { ...initial, prepMinutes: '20 minutes' });
  assert.equal(invalid.errors.length, 1);
  assert.equal(invalid.errors[0]?.field, 'prepMinutes');
  assert.match(invalid.errors[0]?.message ?? '', /Prep minutes/);
  assert.deepEqual(invalid.patch, {});
  assert.equal(isDirty(invalid), false);

  const negative = buildPatch(initial, { ...initial, cookMinutes: '-5' });
  assert.equal(negative.errors.length, 1);
});

test('an empty title is refused and blocks the save', () => {
  const initial = toFormState(VIEW);
  const result = buildPatch(initial, { ...initial, title: '   ', prepMinutes: '25' });

  assert.equal(result.errors.length, 1);
  assert.equal(result.errors[0]?.field, 'title');
  assert.match(result.errors[0]?.message ?? '', /title/i);
  assert.equal(isDirty(result), false);
});

test('a partially filled source keeps only the fields that were provided', () => {
  const initial = toFormState(VIEW);

  assert.deepEqual(
    buildPatch(initial, { ...initial, sourceName: '', sourceUrl: 'https://example.org/x' }).patch,
    { source: { url: 'https://example.org/x' } },
  );

  assert.deepEqual(
    buildPatch(initial, { ...initial, sourceUrl: '' }).patch,
    { source: { name: 'Example' } },
  );
});

test('list values are trimmed and blank entries are dropped', () => {
  const initial = toFormState(VIEW);
  const result = buildPatch(initial, { ...initial, tags: ['  chicken  ', '  ', 'quick'] });

  assert.deepEqual(result.patch, { tags: ['chicken', 'quick'] });
});

test('reordering a list counts as a change', () => {
  const initial = toFormState(VIEW);
  const result = buildPatch(initial, { ...initial, tags: ['curry', 'chicken'] });

  assert.deepEqual(result.patch, { tags: ['curry', 'chicken'] });
});

test('boolean and status changes are written explicitly', () => {
  const initial = toFormState(VIEW);
  const result = buildPatch(initial, { ...initial, favorite: false, status: 'draft' });

  assert.deepEqual(result.patch, { favorite: false, status: 'draft' });
});

test('calendar fields pass through as strings and clear to null', () => {
  const initial = toFormState(VIEW);

  assert.deepEqual(buildPatch(initial, { ...initial, updated: '2026-09-11' }).patch, {
    updated: '2026-09-11',
  });
  assert.deepEqual(buildPatch(initial, { ...initial, created: '' }).patch, { created: null });
});
