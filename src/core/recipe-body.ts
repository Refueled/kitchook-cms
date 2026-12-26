import { CmsError } from './errors.ts';

/**
 * Body parsing for the structured editor.
 *
 * The generator treats Markdown as canonical and only reads ingredients from
 * it, so anything else is prose the author owns. The parser therefore keeps
 * every section's original text and only re-renders a section the caller
 * actually changed. A section that does not cleanly match a known shape is
 * exposed as raw Markdown rather than forced into a structure that would
 * rewrite it.
 */

const H2 = /^##(?!#)\s+(.+?)\s*$/;
const H3 = /^###(?!#)\s+(.+?)\s*$/;
// Leading whitespace is rejected on purpose: an indented item is a nested list,
// and flattening it would silently lose structure.
const BULLET = /^[-*+]\s+(.*)$/;
const ORDERED = /^\d+[.)]\s+(.*)$/;

const INGREDIENT_HEADING = /ingredients$/i;
const INSTRUCTION_HEADING = /^(?:instructions?|directions?|method|steps)$/i;
const LIST_HEADING = /^(?:notes?|variations?)$/i;

export interface BodyGroup {
  /** `###` group name, or `null` for a flat list. */
  name: string | null;
  items: string[];
}

export type BodySectionContent =
  | { kind: 'ingredients'; groups: BodyGroup[] }
  | { kind: 'instructions'; groups: BodyGroup[] }
  | { kind: 'list'; items: string[] }
  | { kind: 'raw'; markdown: string };

export interface BodySection {
  /** Position in the document, used to identify the section being edited. */
  index: number;
  heading: string;
  content: BodySectionContent;
  /** Exact original text including the heading line. Preserved unless edited. */
  raw: string;
  /** False when the section was exposed as raw because it did not parse cleanly. */
  structured: boolean;
}

export interface ParsedBody {
  /** Text before the first level-two heading, usually just a blank line. */
  preamble: string;
  sections: BodySection[];
}

interface LineInfo {
  text: string;
  start: number;
  end: number;
}

function splitLines(body: string): LineInfo[] {
  const lines: LineInfo[] = [];
  let start = 0;

  for (;;) {
    if (start >= body.length) break;
    const newline = body.indexOf('\n', start);

    if (newline === -1) {
      lines.push({ text: body.slice(start), start, end: body.length });
      break;
    }

    lines.push({ text: body.slice(start, newline).replace(/\r$/, ''), start, end: newline + 1 });
    start = newline + 1;
  }

  return lines;
}

function collectGroups(lines: LineInfo[], itemPattern: RegExp): BodyGroup[] | null {
  const groups: BodyGroup[] = [];
  let current: BodyGroup | null = null;

  for (const line of lines) {
    if (line.text.trim() === '') continue;

    const group = H3.exec(line.text);
    if (group !== null) {
      current = { name: group[1]?.trim() ?? '', items: [] };
      groups.push(current);
      continue;
    }

    const item = itemPattern.exec(line.text);
    if (item !== null) {
      if (current === null) {
        current = { name: null, items: [] };
        groups.push(current);
      }
      current.items.push((item[1] ?? '').trim());
      continue;
    }

    // Anything else means this section is not a clean list; refuse rather than
    // guess, so the caller falls back to raw Markdown.
    return null;
  }

  return groups;
}

function collectItems(lines: LineInfo[]): string[] | null {
  const items: string[] = [];

  for (const line of lines) {
    if (line.text.trim() === '') continue;
    if (H3.test(line.text)) return null;

    const item = BULLET.exec(line.text);
    if (item === null) return null;
    items.push((item[1] ?? '').trim());
  }

  return items;
}

function rawContent(lines: LineInfo[]): string {
  return lines.map((line) => line.text).join('\n');
}

function parseContent(
  heading: string,
  lines: LineInfo[],
): { content: BodySectionContent; structured: boolean } {
  const name = heading.trim();

  if (INGREDIENT_HEADING.test(name)) {
    const groups = collectGroups(lines, BULLET);
    if (groups !== null) return { content: { kind: 'ingredients', groups }, structured: true };
    return { content: { kind: 'raw', markdown: rawContent(lines) }, structured: false };
  }

  if (INSTRUCTION_HEADING.test(name)) {
    const groups = collectGroups(lines, ORDERED);
    if (groups !== null) return { content: { kind: 'instructions', groups }, structured: true };
    return { content: { kind: 'raw', markdown: rawContent(lines) }, structured: false };
  }

  if (LIST_HEADING.test(name)) {
    const items = collectItems(lines);
    if (items !== null) return { content: { kind: 'list', items }, structured: true };
    return { content: { kind: 'raw', markdown: rawContent(lines) }, structured: false };
  }

  return { content: { kind: 'raw', markdown: rawContent(lines) }, structured: false };
}

export function parseBody(body: string): ParsedBody {
  const lines = splitLines(body);
  const headings: number[] = [];

  // A heading shown in an example or hidden in a comment is not an
  // independently editable section. Keep its original bytes with the prose.
  let fence = '';
  let inComment = false;
  for (const [index, { text }] of lines.entries()) {
    if (fence) {
      const close = /^ {0,3}(`{3,}|~{3,})[ \t]*$/.exec(text);
      if (close?.[1]?.startsWith(fence)) fence = '';
      continue;
    }
    if (!inComment) {
      const open = /^ {0,3}(`{3,})[^`]*$|^ {0,3}(~{3,})/.exec(text);
      if (open) {
        fence = open[1] ?? open[2] ?? '';
        continue;
      }
      if (H2.test(text)) headings.push(index);
    }
    // Treat inline code as literal, not an opening comment.
    const prose = text.replace(/(?<!`)(`+)(?!`).*?(?<!`)\1(?!`)/g, '');
    for (const marker of prose.matchAll(/<!--|-->/g)) inComment = marker[0] === '<!--';
  }

  const firstHeading = headings[0];
  const preamble = firstHeading === undefined ? body : body.slice(0, lines[firstHeading]?.start ?? 0);
  const sections: BodySection[] = [];

  headings.forEach((lineIndex, position) => {
    const headingLine = lines[lineIndex];
    if (headingLine === undefined) return;

    const match = H2.exec(headingLine.text);
    const heading = match?.[1]?.trim() ?? '';
    const nextIndex = headings[position + 1];
    const rawEnd = nextIndex === undefined ? body.length : (lines[nextIndex]?.start ?? body.length);

    sections.push({
      index: sections.length,
      heading,
      raw: body.slice(headingLine.start, rawEnd),
      ...parseContent(heading, lines.slice(lineIndex + 1, nextIndex ?? lines.length)),
    });
  });

  return { preamble, sections };
}

function renderGroupSection(heading: string, groups: BodyGroup[], ordered: boolean): string {
  const lines: string[] = [`## ${heading}`, ''];

  const usable = groups.filter(
    (group) => group.items.length > 0 || (group.name !== null && group.name.trim() !== ''),
  );

  usable.forEach((group, groupIndex) => {
    if (groupIndex > 0) lines.push('');

    if (group.name !== null && group.name.trim() !== '') {
      lines.push(`### ${group.name.trim()}`, '');
    }

    // Numbering restarts inside each group, matching how the recipes read.
    group.items.forEach((item, itemIndex) => {
      lines.push(ordered ? `${itemIndex + 1}. ${item}` : `- ${item}`);
    });
  });

  return `${lines.join('\n').replace(/\n+$/, '')}\n\n`;
}

export function renderSection(heading: string, content: BodySectionContent): string {
  switch (content.kind) {
    case 'ingredients':
      return renderGroupSection(heading, content.groups, false);

    case 'instructions':
      return renderGroupSection(heading, content.groups, true);

    case 'list':
      return renderGroupSection(heading, [{ name: null, items: content.items }], false);

    case 'raw': {
      const markdown = content.markdown.trim();
      const headingLine = heading.trim() === '' ? '' : `## ${heading.trim()}\n\n`;
      return `${headingLine}${markdown}\n\n`;
    }
  }
}

/**
 * Reassemble the body, replacing only the sections the caller changed. Every
 * other section is emitted from its original text, so an edit in one section
 * cannot disturb another.
 */
export function serializeBody(parsed: ParsedBody, updates: Map<number, BodySectionContent>): string {
  let output = parsed.preamble;

  for (const section of parsed.sections) {
    const updated = updates.get(section.index);
    if (updated === undefined) {
      output += section.raw;
      continue;
    }
    const newline = section.raw.includes('\r\n') ? '\r\n' : '\n';
    let rendered = renderSection(section.heading, updated);
    // Only trim the separator on a final section we actually rewrote.
    if (section === parsed.sections.at(-1)) rendered = rendered.replace(/\n+$/, '\n');
    output += rendered.replace(/\r?\n/g, newline);
  }
  return output;
}

/**
 * A list item or group name must stay on one line and must not look like a
 * heading, otherwise a value could restructure the document.
 */
function assertSafeValue(value: unknown, label: string): string {
  if (typeof value !== 'string') {
    throw new CmsError('VALIDATION_FAILED', `${label} must be a string.`);
  }

  const trimmed = value.trim();

  if (/[\r\n]/.test(value)) {
    throw new CmsError('VALIDATION_FAILED', `${label} must fit on a single line.`);
  }
  if (trimmed.startsWith('#')) {
    throw new CmsError('VALIDATION_FAILED', `${label} must not start with "#", which would become a heading.`);
  }

  return trimmed;
}

function readStringArray(value: unknown, label: string): string[] {
  if (!Array.isArray(value)) {
    throw new CmsError('VALIDATION_FAILED', `${label} must be an array.`);
  }

  return value
    .map((item) => assertSafeValue(item, `${label} entry`))
    .filter((item) => item !== '');
}

function readGroups(value: unknown, label: string): BodyGroup[] {
  if (!Array.isArray(value)) {
    throw new CmsError('VALIDATION_FAILED', `${label} must be an array.`);
  }

  return value.map((entry) => {
    if (typeof entry !== 'object' || entry === null || Array.isArray(entry)) {
      throw new CmsError('VALIDATION_FAILED', `${label} entries must be objects.`);
    }

    const record = entry as Record<string, unknown>;
    const name = record.name === null || record.name === undefined ? null : assertSafeValue(record.name, `${label} name`);

    return { name: name === '' ? null : name, items: readStringArray(record.items, `${label} items`) };
  });
}

/**
 * Validate a section payload from a client. The kind must match what the
 * section currently is, so an edit cannot silently change a section's shape.
 */
export function parseSectionContent(
  section: BodySection,
  value: unknown,
): BodySectionContent {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw new CmsError('VALIDATION_FAILED', `Section "${section.heading}" must be an object.`);
  }

  const record = value as Record<string, unknown>;
  const kind = record.kind;

  if (kind !== section.content.kind) {
    throw new CmsError(
      'VALIDATION_FAILED',
      `Section "${section.heading}" is ${section.content.kind}; received ${String(kind)}.`,
    );
  }

  switch (kind) {
    case 'ingredients':
      return { kind: 'ingredients', groups: readGroups(record.groups, 'groups') };
    case 'instructions':
      return { kind: 'instructions', groups: readGroups(record.groups, 'groups') };
    case 'list':
      return { kind: 'list', items: readStringArray(record.items, 'items') };
    case 'raw':
      if (typeof record.markdown !== 'string') {
        throw new CmsError('VALIDATION_FAILED', 'Raw section markdown must be a string.');
      }
      return { kind: 'raw', markdown: record.markdown };
    default:
      throw new CmsError('VALIDATION_FAILED', `Unsupported section kind ${String(kind)}.`);
  }
}
