import type { IncomingMessage, ServerResponse } from 'node:http';
import { z } from 'zod';
import { assertValidRecipeDocument } from '../core/frontmatter.ts';
import { assertValidSlug } from '../core/paths.ts';
import { HttpError, readJson, sendJson } from './http.ts';
import { draftMetadata, ingestAvailable, runIngest, scanLine } from './ingest.ts';

const provider = {
  baseUrl: z.string().trim().min(1).max(2048),
  model: z.string().trim().min(1).max(256),
  apiKey: z.string().min(1).max(8192),
};
const maxEncoded = 4 * Math.ceil((16 * 1024 * 1024) / 3);
const request = z.discriminatedUnion('action', [
  z.strictObject({ action: z.literal('check'), ...provider }),
  z.strictObject({
    action: z.literal('extract'), ...provider,
    allowUpload: z.literal(true),
    extension: z.enum(['.jpg', '.jpeg', '.png', '.tif', '.tiff', '.pdf']),
    data: z.string().min(4).max(maxEncoded),
  }),
]);

/** Never forward a server credential to a browser-selected endpoint. */
export async function handleScan(req: IncomingMessage, res: ServerResponse): Promise<void> {
  const local = req.socket.localAddress === '127.0.0.1' || req.socket.localAddress === '::1';
  const available = local && ingestAvailable();
  if (req.method === 'GET') {
    sendJson(res, 200, { available });
    return;
  }
  if (!available) {
    throw new HttpError(503, 'INGEST_UNAVAILABLE', 'Configure KitchooK Ingest and use the CMS on loopback.');
  }
  const parsed = request.safeParse(await readJson(req, maxEncoded + 16_384));
  if (!parsed.success) {
    // Zod diagnostics can include credentials, filenames and image bytes.
    throw new HttpError(400, 'INVALID_SCAN', 'Check the provider, file and upload permission.');
  }
  const controller = new AbortController();
  const cancel = () => controller.abort();
  res.once('close', cancel);
  try {
    if (res.destroyed) return;
    const result = await runIngest(parsed.data, controller.signal);
    if (!res.destroyed) sendJson(res, 200, result);
  } finally {
    res.off('close', cancel);
  }
}

// Keep the original trim-first validation for existing draft lines.
const line = z.string().trim().pipe(scanLine.min(1));
const draft = z.strictObject({
  reviewed: z.literal(true),
  slug: z.string().min(1).max(160),
  title: line,
  metadata: draftMetadata.optional(),
  ingredientGroups: z.array(z.strictObject({
    name: line.nullable(),
    ingredients: z.array(line).min(1),
  })).min(1),
  instructions: z.array(line).min(1),
  notes: z.array(line),
});

function literal(value: string): string {
  return value.replace(/[\\`*_{}[\]<>~|&#!]/g, '\\$&');
}

export function reviewedDocument(input: unknown): { slug: string; text: string } {
  const result = draft.safeParse(input);
  if (!result.success) {
    throw new HttpError(422, 'INVALID_DRAFT', 'Review the title, slug, metadata, ingredients and steps. Use one line per item.');
  }
  const { title, slug, ingredientGroups, instructions, notes, metadata = {} } = result.data;
  assertValidSlug(slug);

  // Only fixed keys enter the YAML. JSON flow values quote even strings that
  // look like YAML directives, links, dates or numbers (including servings).
  const fields = {
    title,
    description: metadata.description,
    tags: metadata.tags,
    categories: metadata.categories,
    cuisine: metadata.cuisine,
    meal: metadata.meal,
    prep_minutes: metadata.prepMinutes,
    cook_minutes: metadata.cookMinutes,
    total_minutes: metadata.totalMinutes,
    servings: metadata.servings,
    difficulty: metadata.difficulty,
    source: metadata.sourceName || metadata.sourceUrl
      ? { name: metadata.sourceName, url: metadata.sourceUrl } : undefined,
  };
  const output = ['---'];
  for (const [key, value] of Object.entries(fields)) {
    if (value !== undefined) output.push(`${key}: ${JSON.stringify(value)}`);
  }
  output.push('status: draft', '---');

  function list(heading: string, items?: string[]): void {
    if (!items?.length) return;
    output.push('', `## ${heading}`, '');
    for (const item of items) output.push(`- ${literal(item)}`);
  }

  list('Equipment', metadata.equipment);
  output.push('', '## Ingredients', '');
  for (const group of ingredientGroups) {
    if (group.name) output.push(`### ${literal(group.name)}`, '');
    for (const item of group.ingredients) output.push(`- ${literal(item)}`);
    output.push('');
  }
  output.push('## Instructions', '');
  instructions.forEach((step, i) => output.push(`${i + 1}. ${literal(step)}`));
  if (metadata.coolingTime) notes.push(`Cooling time: ${metadata.coolingTime}`);
  list('Notes', notes);
  list('Nutrition', metadata.nutrition);
  const text = `${output.join('\n')}\n`;
  assertValidRecipeDocument(text);
  return { slug, text };
}
