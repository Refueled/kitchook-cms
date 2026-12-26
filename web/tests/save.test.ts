import assert from 'node:assert/strict';
import test from 'node:test';
import {
  canRebasePatch,
  computeBodyPatch,
  describePlan,
  hasPendingChanges,
  planSave,
  type SaveState,
} from '../src/save.ts';
import { toFormState } from '../src/form.ts';
import type { BodySection, FrontmatterView } from '../src/types.ts';

const VIEW: FrontmatterView = {
  title: 'Chicken Tikka Masala',
  description: 'A curry.',
  aliases: [],
  tags: ['chicken'],
  categories: [],
  cuisine: [],
  meal: [],
  prep_minutes: 20,
  cook_minutes: 35,
  total_minutes: 55,
  servings: 4,
  difficulty: 'easy',
  favorite: false,
  image: null,
  source: null,
  created: null,
  updated: null,
  status: 'active',
};

const FORM = toFormState(VIEW);

const SECTIONS: BodySection[] = [
  {
    index: 0,
    heading: 'Ingredients',
    content: { kind: 'ingredients', groups: [{ name: null, items: ['a'] }] },
    raw: '## Ingredients\n\n- a\n\n',
    structured: true,
  },
  {
    index: 1,
    heading: 'Instructions',
    content: { kind: 'instructions', groups: [{ name: null, items: ['Cook.'] }] },
    raw: '## Instructions\n\n1. Cook.\n\n',
    structured: true,
  },
];

function state(overrides: Partial<SaveState> = {}): SaveState {
  return {
    selected: true,
    rawMode: false,
    rawText: null,
    loadedText: null,
    form: FORM,
    initialForm: FORM,
    sections: SECTIONS,
    initialSections: SECTIONS,
    ...overrides,
  };
}

test('stale saves retry only disjoint edits, never a changed section layout', () => {
  const original = { frontmatter: VIEW, body: '## Ingredients' };
  const fields = { kind: 'patch' as const, fields: { tags: ['dinner'] }, sections: {} };
  const both = { ...fields, sections: { '0': { kind: 'list' as const, items: ['rice'] } } };
  const otherTitle = { ...original, frontmatter: { ...VIEW, title: 'New', tags: [...VIEW.tags] } };
  assert.ok(canRebasePatch(both, original, otherTitle));
  const newBody = { ...original, body: '## Notes\n\n## Ingredients' };
  assert.ok(canRebasePatch(fields, original, newBody));
  assert.equal(canRebasePatch(both, original, newBody), false);
  assert.equal(canRebasePatch(fields, original, { ...original, frontmatter: { ...VIEW, tags: [] } }), false);
  assert.equal(canRebasePatch(fields, original, { ...original, frontmatter: null }), false);
});

test('nothing selected plans nothing', () => {
  assert.deepEqual(planSave(state({ selected: false })), { kind: 'idle' });
});

test('an untouched recipe plans no change', () => {
  const plan = planSave(state());

  assert.deepEqual(plan, { kind: 'unchanged' });
  assert.equal(hasPendingChanges(plan), false);
});

test('a changed field plans a frontmatter patch', () => {
  const plan = planSave(state({ form: { ...FORM, prepMinutes: '25' } }));

  assert.deepEqual(plan, { kind: 'patch', fields: { prep_minutes: 25 }, sections: {} });
  assert.equal(hasPendingChanges(plan), true);
});

test('a changed section plans a body patch and leaves the frontmatter alone', () => {
  const edited: BodySection = {
    ...SECTIONS[0]!,
    content: { kind: 'ingredients', groups: [{ name: null, items: ['a', 'b'] }] },
  };

  const plan = planSave(state({ sections: [edited, SECTIONS[1]!] }));

  assert.deepEqual(plan, {
    kind: 'patch',
    fields: {},
    sections: { 0: { kind: 'ingredients', groups: [{ name: null, items: ['a', 'b'] }] } },
  });
});

test('field and section changes are planned together', () => {
  const edited: BodySection = {
    ...SECTIONS[1]!,
    content: { kind: 'instructions', groups: [{ name: null, items: ['Cook.', 'Serve.'] }] },
  };

  const plan = planSave(state({ form: { ...FORM, status: 'draft' }, sections: [SECTIONS[0]!, edited] }));

  assert.equal(plan.kind, 'patch');
  if (plan.kind !== 'patch') return;
  assert.deepEqual(plan.fields, { status: 'draft' });
  assert.deepEqual(Object.keys(plan.sections), ['1']);
});

test('raw mode with the document untouched plans no change', () => {
  const plan = planSave(state({ rawMode: true, rawText: 'x', loadedText: 'x' }));

  assert.deepEqual(plan, { kind: 'unchanged' });
});

test('raw mode with an edited document plans a whole-document write', () => {
  const plan = planSave(state({ rawMode: true, rawText: 'fixed', loadedText: 'broken' }));

  assert.deepEqual(plan, { kind: 'document', text: 'fixed' });
  assert.equal(hasPendingChanges(plan), true);
  assert.equal(describePlan(plan), 'the document');
});

test('raw mode is reachable when there is no form state', () => {
  // Regression: the form is built from parsed frontmatter, so a recipe with an
  // unparseable block has no form. An earlier version guarded on the form first
  // and made raw editing unreachable, silently disabling saving for exactly the
  // recipes that needed it.
  const plan = planSave(
    state({
      rawMode: true,
      form: null,
      initialForm: null,
      sections: null,
      initialSections: null,
      rawText: 'fixed',
      loadedText: 'broken',
    }),
  );

  assert.equal(plan.kind, 'document');
});

test('raw mode works on a valid recipe that also has a form', () => {
  // Raw editing is a mode, not a repair-only fallback, so a parsed recipe can be
  // edited as text too. The form being present must not divert the plan.
  const plan = planSave(state({ rawMode: true, rawText: 'edited', loadedText: 'original' }));

  assert.deepEqual(plan, { kind: 'document', text: 'edited' });
});

test('raw mode with nothing loaded plans nothing', () => {
  const plan = planSave(
    state({
      rawMode: true,
      form: null,
      initialForm: null,
      rawText: null,
      loadedText: null,
    }),
  );

  assert.deepEqual(plan, { kind: 'idle' });
});

test('an invalid change blocks the save and explains why', () => {
  const plan = planSave(state({ form: { ...FORM, title: '   ' } }));

  assert.equal(plan.kind, 'blocked');
  if (plan.kind !== 'blocked') return;
  assert.equal(plan.errors.length, 1);
  assert.equal(plan.errors[0]?.field, 'title');
  assert.match(plan.errors[0]?.message ?? '', /title/i);

  // The action stays available so the reason can be shown, rather than being
  // disabled with no explanation.
  assert.equal(hasPendingChanges(plan), true);
});

test('an invalid change blocks even when other valid changes are present', () => {
  const plan = planSave(
    state({ form: { ...FORM, title: '', tags: ['chicken', 'quick'] } }),
  );

  // Saving only the tag would silently keep the old title, so nothing is written.
  assert.equal(plan.kind, 'blocked');
});

test('a change that produces no patch is not offered as a save', () => {
  const plan = planSave(state({ form: { ...FORM, title: '  Chicken Tikka Masala  ' } }));

  assert.deepEqual(plan, { kind: 'unchanged' });
});

test('a missing form on a valid recipe plans nothing rather than throwing', () => {
  assert.deepEqual(planSave(state({ form: null })), { kind: 'idle' });
  assert.deepEqual(planSave(state({ initialForm: null })), { kind: 'idle' });
});

test('the body patch only includes sections whose content differs', () => {
  const edited: BodySection = {
    ...SECTIONS[1]!,
    content: { kind: 'instructions', groups: [{ name: null, items: ['Cook.', 'Serve.'] }] },
  };

  const patch = computeBodyPatch([SECTIONS[0]!, edited], SECTIONS);

  assert.deepEqual(Object.keys(patch), ['1']);
});

test('the body patch tolerates missing section lists', () => {
  assert.deepEqual(computeBodyPatch(null, SECTIONS), {});
  assert.deepEqual(computeBodyPatch(SECTIONS, null), {});
});

test('a section that disappeared from the working copy is not patched', () => {
  const patch = computeBodyPatch([SECTIONS[0]!], SECTIONS);

  assert.deepEqual(patch, {});
});

test('plans describe themselves for the confirmation notice', () => {
  assert.equal(
    describePlan({
      kind: 'patch',
      fields: { a: 1, b: 2 },
      sections: { 0: { kind: 'list', items: [] } },
    }),
    '2 fields and 1 section',
  );

  assert.equal(describePlan({ kind: 'patch', fields: { a: 1 }, sections: {} }), '1 field');
  assert.equal(describePlan({ kind: 'patch', fields: {}, sections: {} }), 'nothing');
  assert.equal(describePlan({ kind: 'unchanged' }), 'nothing');
  assert.equal(describePlan({ kind: 'idle' }), 'nothing');
});
