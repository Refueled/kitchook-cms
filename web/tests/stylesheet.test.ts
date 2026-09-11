import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';

/**
 * The four accents keep their identity across themes, but `--ink` does not: it
 * flips to near-white in dark mode. So any surface filled with an accent must
 * take `--accent-ink`, which stays dark in both.
 *
 * Reading the palette from the brand package rather than hardcoding it means
 * this cannot drift from the real tokens.
 */

const read = (relative: string): string => readFileSync(new URL(relative, import.meta.url), 'utf8');

const stylesheet = read('../src/styles.css');
const tokens = read('../node_modules/@kitchook/brand/tokens.css');
const dark = read('../node_modules/@kitchook/brand/dark.css');

const ACCENTS = ['yellow', 'coral', 'mint', 'blue'] as const;
const ACCENT_FILL = new RegExp(`background(?:-color)?:\\s*var\\(--(${ACCENTS.join('|')})\\)`);

type Palette = Record<string, string>;

function palette(source: string): Palette {
  const found: Palette = {};
  for (const match of source.matchAll(/--([a-z-]+):\s*(#[0-9a-fA-F]{3,8})/g)) {
    const [, name, value] = match;
    if (name !== undefined && value !== undefined) found[name] = value;
  }
  return found;
}

interface Theme {
  name: string;
  values: Palette;
}

const light = palette(tokens);
const themes: Theme[] = [
  { name: 'light', values: light },
  { name: 'dark', values: { ...light, ...palette(dark) } },
];

function channel(value: number): number {
  const c = value / 255;
  return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
}

function luminance(hex: string): number {
  let value = hex.replace('#', '');
  if (value.length === 3) value = value.split('').map((c) => c + c).join('');
  const r = parseInt(value.slice(0, 2), 16);
  const g = parseInt(value.slice(2, 4), 16);
  const b = parseInt(value.slice(4, 6), 16);
  return 0.2126 * channel(r) + 0.7152 * channel(g) + 0.0722 * channel(b);
}

function contrast(a: string, b: string): number {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x) as [number, number];
  return (hi + 0.05) / (lo + 0.05);
}

interface Rule {
  selector: string;
  body: string;
}

function rules(source: string): Rule[] {
  const found: Rule[] = [];
  for (const match of source.matchAll(/([^{}]+)\{([^}]*)\}/g)) {
    const [, selector, body] = match;
    if (selector !== undefined && body !== undefined) {
      found.push({ selector: selector.trim().replace(/\s+/g, ' '), body });
    }
  }
  return found;
}

/** Resolve `var(--name)` to its hex value in a theme, or null when it flips nothing. */
function resolve(token: string, theme: Theme): string | null {
  const name = /var\(--([a-z-]+)\)/.exec(token)?.[1];
  return name === undefined ? null : (theme.values[name] ?? null);
}

test('the palette this test reads matches the shipped brand tokens', () => {
  // Guards against the regex silently finding nothing and the audit passing
  // vacuously.
  assert.ok(light['accent-ink'], 'accent-ink must be present in tokens.css');
  assert.ok(light['ink'], 'ink must be present in tokens.css');

  const darkValues = themes[1]?.values ?? {};
  assert.notEqual(
    darkValues['ink'],
    light['ink'],
    'dark mode is expected to re-point --ink, which is why it must not be used on accents',
  );
  assert.equal(
    darkValues['accent-ink'],
    light['accent-ink'],
    'dark mode must leave --accent-ink alone, because accents keep their identity',
  );
});

test('every accent-filled surface sets a text colour at all', () => {
  const offenders = rules(stylesheet)
    .filter((rule) => ACCENT_FILL.test(rule.body))
    .filter((rule) => !/(?:^|;)\s*color:\s*[^;]+/.test(rule.body))
    .map((rule) => rule.selector);

  assert.deepEqual(offenders, [], `Accent-filled rules must not inherit their text colour:\n${offenders.join('\n')}`);
});

test('text on an accent is readable in both light and dark mode', () => {
  const failures: string[] = [];

  for (const rule of rules(stylesheet)) {
    const accent = ACCENT_FILL.exec(rule.body);
    if (accent === null) continue;

    const colourToken = /(?:^|;)\s*color:\s*(var\(--[a-z-]+\))/.exec(rule.body)?.[1];
    if (colourToken === undefined) {
      failures.push(`${rule.selector}: no explicit colour`);
      continue;
    }

    for (const theme of themes) {
      const background = resolve(`var(--${accent[1]})`, theme);
      const foreground = resolve(colourToken, theme);
      if (background === null || foreground === null) {
        failures.push(`${rule.selector}: unresolved token in ${theme.name} (${colourToken})`);
        continue;
      }

      // 4.5:1 is the WCAG AA threshold for normal-sized text, and every one of
      // these is small: tags, badges, and notices.
      const ratio = contrast(background, foreground);
      if (ratio < 4.5) {
        failures.push(
          `${rule.selector}: ${ratio.toFixed(2)}:1 in ${theme.name} (${foreground} on ${background})`,
        );
      }
    }
  }

  assert.deepEqual(failures, [], `Accent fills with unreadable text:\n${failures.join('\n')}`);
});
