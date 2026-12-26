import assert from 'node:assert/strict';
import test from 'node:test';
import {
  parseBody,
  parseSectionContent,
  renderSection,
  serializeBody,
  type BodySection,
  type BodySectionContent,
} from '../src/core/recipe-body.ts';
import { expectSyncError } from './assertions.ts';

const BODY = [
  '',
  '## Ingredients',
  '',
  '### Chicken',
  '',
  '- 2 lb chicken thighs',
  '- 1 cup plain yogurt',
  '',
  '### Sauce',
  '',
  '- 1 can crushed tomatoes',
  '',
  '## Instructions',
  '',
  '### Prepare',
  '',
  '1. Mix the marinade.',
  '2. Marinate the chicken.',
  '',
  '### Cook',
  '',
  '1. Brown the chicken.',
  '',
  '## Notes',
  '',
  '- Serve with rice.',
  '',
].join('\n');

function sectionOf(body: string, heading: string): BodySection {
  const section = parseBody(body).sections.find((candidate) => candidate.heading === heading);
  assert.ok(section, `expected a section named ${heading}`);
  return section;
}

function serializeWith(body: string, heading: string, content: BodySectionContent): string {
  const parsed = parseBody(body);
  const section = parsed.sections.find((candidate) => candidate.heading === heading);
  assert.ok(section);
  return serializeBody(parsed, new Map([[section.index, content]]));
}

test('examples and hidden headings never become editable sections', () => {
  const text = [
    '````md', '## Ingredients', '```', '## Notes', '````',
    '<!--', '## Steps', '-->', 'Use `<!--` literally.',
    '## Ingredients', '', '- Salt', '', '## Notes', '',
    '~~~', '## Ingredients', '- example', '~~~',
  ].join('\n');
  const parsed = parseBody(text);
  assert.deepEqual(parsed.sections.map(({ heading }) => heading), ['Ingredients', 'Notes']);
  assert.equal(parsed.sections[1]?.content.kind, 'raw');
  assert.equal(serializeBody(parsed, new Map()), text);
});

test('a canonical body parses into sections by level-two heading', () => {
  const parsed = parseBody(BODY);

  assert.equal(parsed.preamble, '\n');
  assert.deepEqual(
    parsed.sections.map((section) => section.heading),
    ['Ingredients', 'Instructions', 'Notes'],
  );
  assert.deepEqual(
    parsed.sections.map((section) => section.content.kind),
    ['ingredients', 'instructions', 'list'],
  );
});

test('group headings become named groups in both ingredients and instructions', () => {
  const ingredients = sectionOf(BODY, 'Ingredients').content;
  assert.deepEqual(ingredients, {
    kind: 'ingredients',
    groups: [
      { name: 'Chicken', items: ['2 lb chicken thighs', '1 cup plain yogurt'] },
      { name: 'Sauce', items: ['1 can crushed tomatoes'] },
    ],
  });

  const instructions = sectionOf(BODY, 'Instructions').content;
  assert.deepEqual(instructions, {
    kind: 'instructions',
    groups: [
      { name: 'Prepare', items: ['Mix the marinade.', 'Marinate the chicken.'] },
      { name: 'Cook', items: ['Brown the chicken.'] },
    ],
  });
});

test('a flat section parses as a single unnamed group', () => {
  const body = '\n## Ingredients\n\n- one\n- two\n';

  assert.deepEqual(sectionOf(body, 'Ingredients').content, {
    kind: 'ingredients',
    groups: [{ name: null, items: ['one', 'two'] }],
  });
});

test('a no-op serialization reproduces the body byte for byte', () => {
  assert.equal(serializeBody(parseBody(BODY), new Map()), BODY);
});

test('re-rendering every structured section is stable', () => {
  const parsed = parseBody(BODY);
  const updates = new Map<number, BodySectionContent>();
  for (const section of parsed.sections) updates.set(section.index, section.content);

  const twice = parseBody(serializeBody(parsed, updates));

  assert.deepEqual(
    twice.sections.map((section) => [section.heading, section.content]),
    parsed.sections.map((section) => [section.heading, section.content]),
  );
});

test('editing one section leaves the others byte-identical', () => {
  const edited = serializeWith(BODY, 'Ingredients', {
    kind: 'ingredients',
    groups: [{ name: 'Chicken', items: ['3 lb chicken thighs'] }],
  });

  // Instructions and Notes keep their original text verbatim.
  assert.match(edited, /## Instructions\n\n### Prepare\n\n1\. Mix the marinade\.\n2\. Marinate the chicken\.\n\n### Cook\n\n1\. Brown the chicken\.\n\n/);
  assert.match(edited, /## Notes\n\n- Serve with rice\.\n$/);
  assert.equal(edited.startsWith('\n## Ingredients\n'), true);
});

test('instruction numbering restarts inside each group', () => {
  const rendered = renderSection('Instructions', {
    kind: 'instructions',
    groups: [
      { name: 'First', items: ['a', 'b'] },
      { name: 'Second', items: ['c'] },
    ],
  });

  assert.equal(
    rendered,
    '## Instructions\n\n### First\n\n1. a\n2. b\n\n### Second\n\n1. c\n\n',
  );
});

test('editing an ingredient changes only that line', () => {
  const edited = serializeWith(BODY, 'Ingredients', {
    kind: 'ingredients',
    groups: [
      { name: 'Chicken', items: ['2 lb chicken thighs', '1 cup plain yogurt'] },
      { name: 'Sauce', items: ['2 cans crushed tomatoes'] },
    ],
  });

  const before = BODY.split('\n');
  const after = edited.split('\n');
  const changed = before.filter((line, index) => line !== after[index]);

  assert.deepEqual(changed, ['- 1 can crushed tomatoes']);
  assert.equal(after.length, before.length);
});

test('an ingredients section with prose falls back to raw instead of guessing', () => {
  // This is the real shape of "Optional Ingredients" in the corpus: the heading
  // matches the generator's ingredient rule but the content is prose.
  const body = '\n## Optional Ingredients\nVegetables: bell peppers, carrots.\nEgg: for richness.\n\n## Instructions\n\n1. Cook.\n';
  const section = sectionOf(body, 'Optional Ingredients');

  assert.equal(section.content.kind, 'raw');
  assert.equal(section.structured, false);
  assert.match((section.content as { markdown: string }).markdown, /Vegetables: bell peppers/);

  // The prose is preserved verbatim until deliberately edited.
  assert.equal(serializeBody(parseBody(body), new Map()), body);
});

test('an indented nested list falls back to raw rather than being flattened', () => {
  const body = '\n## Ingredients\n\n- one\n  - nested detail\n';

  assert.equal(sectionOf(body, 'Ingredients').content.kind, 'raw');
  assert.equal(serializeBody(parseBody(body), new Map()), body);
});

test('an unknown heading is exposed as raw Markdown', () => {
  const section = sectionOf(BODY.replace('## Notes', '## Storage'), 'Storage');

  assert.equal(section.content.kind, 'raw');
  assert.equal(section.structured, false);
});

test('the preamble is preserved and precedes the sections', () => {
  const body = 'Some introductory prose.\n\n## Notes\n\n- a\n';

  assert.equal(parseBody(body).preamble, 'Some introductory prose.\n\n');
  assert.equal(serializeBody(parseBody(body), new Map()), body);
});

test('a section kind must match what is on disk', () => {
  const section = sectionOf(BODY, 'Notes');

  expectSyncError('VALIDATION_FAILED', () =>
    parseSectionContent(section, { kind: 'ingredients', groups: [] }),
  );
});

test('list values cannot introduce a heading or a second line', () => {
  const section = sectionOf(BODY, 'Notes');

  expectSyncError('VALIDATION_FAILED', () =>
    parseSectionContent(section, { kind: 'list', items: ['fine\n## Injected'] }),
  );
  expectSyncError('VALIDATION_FAILED', () =>
    parseSectionContent(section, { kind: 'list', items: ['## Injected'] }),
  );
  expectSyncError('VALIDATION_FAILED', () =>
    parseSectionContent(section, { kind: 'list', items: [42] }),
  );
});

test('group names are validated the same way as items', () => {
  const section = sectionOf(BODY, 'Ingredients');

  expectSyncError('VALIDATION_FAILED', () =>
    parseSectionContent(section, {
      kind: 'ingredients',
      groups: [{ name: '### Injected', items: [] }],
    }),
  );

  expectSyncError('VALIDATION_FAILED', () =>
    parseSectionContent(section, { kind: 'ingredients', groups: 'nope' }),
  );
});

test('values are trimmed and blank entries are dropped', () => {
  const section = sectionOf(BODY, 'Notes');
  const parsed = parseSectionContent(section, {
    kind: 'list',
    items: ['  padded  ', '   ', ''],
  });

  assert.deepEqual(parsed, { kind: 'list', items: ['padded'] });
});

test('a section reduced to no items still renders a valid heading', () => {
  const rendered = renderSection('Notes', { kind: 'list', items: [] });
  assert.equal(rendered, '## Notes\n\n');
});
