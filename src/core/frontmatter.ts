import { parseDocument } from 'yaml';
import { z } from 'zod';
import {
  recipeFrontmatterFields,
  type RecipeDifficulty,
  type RecipeFrontmatter as SharedRecipeFrontmatter,
  type RecipeStatus,
} from '@kitchook/recipe-schema';
import { CmsError } from './errors.ts';

const OPENER = /^---\r?\n/;
const CLOSER = /\r?\n---(?:\r?\n|$)/;

/**
 * Frontmatter is validated against the published contract, with `image` added
 * back. The shared package deliberately omits `image` because the generator
 * resolves it through Astro's `image()` helper; every other consumer sees a
 * plain relative path.
 */
export const recipeFrontmatterSchema = z
  .object({
    ...recipeFrontmatterFields(z),
    image: z.string().trim().min(1).optional(),
  })
  .strict()
  // The pinned 0.1.0 schema accepts non-web protocols. Keep links compatible
  // with the builder until the stricter shared schema is published.
  .refine((data) => {
    const url = (data as RecipeFrontmatter).source?.url;
    return url === undefined || z.url({ protocol: /^https?$/ }).safeParse(url).success;
  }, {
    path: ['source', 'url'],
    message: 'Use an HTTP or HTTPS source URL.',
  });

/**
 * The validated frontmatter after defaults are applied.
 *
 * The shared package builds its field list at runtime and declares the factory
 * as `Record<string, any>`, so the schema above carries no inferred field
 * information. This type states the contract that the runtime schema already
 * enforces, and {@link validateFrontmatter} is the single place that asserts it.
 */
export type RecipeFrontmatter = SharedRecipeFrontmatter & { image?: string };

/** Field names a patch may touch. Anything else is rejected outright. */
export const FRONTMATTER_FIELDS = new Set<string>([
  ...Object.keys(recipeFrontmatterFields(z)),
  'image',
]);

export interface SplitRecipeDocument {
  /** Opening delimiter line, for example `---\n`. */
  prefix: string;
  /** Raw YAML between the delimiters, without a trailing newline. */
  source: string;
  /** Closing delimiter and everything after it, preserved byte for byte. */
  suffix: string;
  /** Markdown body, for display. */
  body: string;
}

/**
 * Split a recipe document without normalizing any part of it. The body and the
 * closing delimiter are kept as raw substrings so a frontmatter-only edit can
 * never disturb the prose below it.
 */
export function splitRecipeDocument(text: string): SplitRecipeDocument {
  const opener = OPENER.exec(text);
  if (opener === null) {
    throw new CmsError(
      'VALIDATION_FAILED',
      'Recipe Markdown must begin with a frontmatter block delimited by ---.',
    );
  }

  const offset = opener[0].length;
  const closer = CLOSER.exec(text.slice(offset));
  if (closer === null) {
    throw new CmsError('VALIDATION_FAILED', 'Recipe frontmatter is not closed with ---.');
  }

  const closeStart = offset + closer.index;

  return {
    prefix: text.slice(0, offset),
    source: text.slice(offset, closeStart),
    suffix: text.slice(closeStart),
    body: text.slice(closeStart + closer[0].length),
  };
}

export function joinRecipeDocument(prefix: string, source: string, suffix: string): string {
  return `${prefix}${source}${suffix}`;
}

/**
 * The closing delimiter and body, without the frontmatter. Because the suffix
 * ends with the body, the delimiter is whatever precedes it, which keeps the
 * separator between them byte-exact when only the body is rewritten.
 */
export function splitSuffix(parts: SplitRecipeDocument): { closer: string; body: string } {
  return {
    closer: parts.suffix.slice(0, parts.suffix.length - parts.body.length),
    body: parts.body,
  };
}

/**
 * Serialize a parsed document back to YAML source.
 *
 * `lineWidth: 0` disables folding, which would otherwise rewrap long values at
 * 80 columns, and the trailing newline is dropped because the closing delimiter
 * already supplies one. With both, re-rendering unmodified source is
 * byte-identical, so a save that changes nothing produces no diff.
 */
export function renderFrontmatter(document: ReturnType<typeof parseDocument>): string {
  return document.toString({ lineWidth: 0 }).replace(/\n$/, '');
}

function parseSource(source: string) {
  const document = parseDocument(source);

  const error = document.errors[0];
  if (error !== undefined) {
    throw new CmsError('VALIDATION_FAILED', `Frontmatter is not valid YAML: ${error.message}`);
  }

  return document;
}

export function validateFrontmatter(data: unknown): RecipeFrontmatter {
  const result = recipeFrontmatterSchema.safeParse(data);

  if (!result.success) {
    const details = result.error.issues
      .map((issue) => `${issue.path.join('.') || 'frontmatter'}: ${issue.message}`)
      .join('; ');
    throw new CmsError(
      'VALIDATION_FAILED',
      `Frontmatter does not match the recipe contract: ${details}`,
    );
  }

  return result.data as RecipeFrontmatter;
}

export function parseFrontmatter(source: string): RecipeFrontmatter {
  return validateFrontmatter(parseSource(source).toJS() ?? {});
}

/**
 * Validate a complete recipe document: a well-formed frontmatter block that
 * satisfies the contract, followed by anything at all.
 *
 * This is the check applied before a whole-document write, so a raw edit can
 * never commit a file the generator would reject.
 */
export function assertValidRecipeDocument(text: string): { source: string; body: string } {
  const parts = splitRecipeDocument(text);
  parseFrontmatter(parts.source);

  return { source: parts.source, body: parts.body };
}

export interface FrontmatterRead {
  frontmatter: RecipeFrontmatter | null;
  view: FrontmatterView | null;
  error: string | null;
  body: string;
}

/**
 * Read a recipe document without throwing on a broken frontmatter block.
 *
 * A recipe with invalid frontmatter is exactly the recipe a user needs to open
 * and repair, so reading it must succeed; the error travels alongside the raw
 * text instead of replacing it.
 */
export function readFrontmatter(text: string): FrontmatterRead {
  try {
    const parts = splitRecipeDocument(text);
    const parsed = parseFrontmatter(parts.source);

    return { frontmatter: parsed, view: toFrontmatterView(parsed), error: null, body: parts.body };
  } catch (error) {
    return {
      frontmatter: null,
      view: null,
      error: error instanceof Error ? error.message : String(error),
      body: text,
    };
  }
}

function dateOnly(value: Date | undefined): string | null {
  return value === undefined ? null : value.toISOString().slice(0, 10);
}

/** A JSON-friendly, fully defaulted view of the frontmatter for a form. */
export interface FrontmatterView {
  title: string;
  description: string | null;
  aliases: string[];
  tags: string[];
  categories: string[];
  cuisine: string[];
  meal: string[];
  prep_minutes: number | null;
  cook_minutes: number | null;
  total_minutes: number | null;
  servings: number | string | null;
  difficulty: RecipeDifficulty | null;
  favorite: boolean;
  image: string | null;
  source: { name: string | null; url: string | null } | null;
  created: string | null;
  updated: string | null;
  status: RecipeStatus;
}

export function toFrontmatterView(frontmatter: RecipeFrontmatter): FrontmatterView {
  return {
    title: frontmatter.title,
    description: frontmatter.description ?? null,
    aliases: [...frontmatter.aliases],
    tags: [...frontmatter.tags],
    categories: [...frontmatter.categories],
    cuisine: [...frontmatter.cuisine],
    meal: [...frontmatter.meal],
    prep_minutes: frontmatter.prep_minutes ?? null,
    cook_minutes: frontmatter.cook_minutes ?? null,
    total_minutes: frontmatter.total_minutes ?? null,
    servings: frontmatter.servings ?? null,
    difficulty: frontmatter.difficulty ?? null,
    favorite: frontmatter.favorite,
    image: frontmatter.image ?? null,
    source:
      frontmatter.source === undefined
        ? null
        : {
            name: frontmatter.source.name ?? null,
            url: frontmatter.source.url ?? null,
          },
    created: dateOnly(frontmatter.created),
    updated: dateOnly(frontmatter.updated),
    status: frontmatter.status,
  };
}

/** A patch maps field names to new values; `null` removes a field entirely. */
export type FrontmatterPatch = Record<string, unknown>;

function assertPatchKeys(patch: FrontmatterPatch): void {
  const unknown = Object.keys(patch).filter((key) => !FRONTMATTER_FIELDS.has(key));

  if (unknown.length > 0) {
    throw new CmsError(
      'VALIDATION_FAILED',
      `Unknown frontmatter field(s): ${unknown.join(', ')}.`,
    );
  }
}

function isRemoval(value: unknown): boolean {
  return (
    value === null ||
    value === undefined ||
    value === '' ||
    (Array.isArray(value) && value.length === 0)
  );
}

/**
 * Apply a patch to the raw YAML source.
 *
 * Values are set through the document API rather than re-serialized from a
 * plain object, so untouched keys keep their original quoting, indentation, and
 * comments, and new keys are appended rather than reordering the block.
 */
export function applyFrontmatterPatch(source: string, patch: FrontmatterPatch): string {
  assertPatchKeys(patch);

  const document = parseSource(source);

  for (const [key, value] of Object.entries(patch)) {
    if (isRemoval(value)) document.delete(key);
    else document.set(key, value);
  }

  const rendered = renderFrontmatter(document);
  return source.includes('\r\n') ? rendered.replace(/\n/g, '\r\n') : rendered;
}
