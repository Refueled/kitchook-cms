import type { IncomingMessage, ServerResponse } from 'node:http';
import { z } from 'zod';
import { assertValidRecipeDocument } from '../core/frontmatter.ts';
import { assertValidSlug } from '../core/paths.ts';
import { HttpError, readJson, sendJson } from './http.ts';
import { ingestAvailable, runIngest } from './ingest.ts';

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

// Each value occupies one line. Provider text is never treated as frontmatter,
// raw HTML, links or formatting directives in the generated Markdown.
const line = z.string().trim().min(1).max(4096).refine(value => !/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u.test(value));
const draft = z.strictObject({
  reviewed: z.literal(true),
  slug: z.string().min(1).max(160),
  title: line,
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
    throw new HttpError(422, 'INVALID_DRAFT', 'Review the title, slug, ingredients and steps. Use one line per item.');
  }
  const { title, slug, ingredientGroups, instructions, notes } = result.data;
  assertValidSlug(slug);
  const output = ['---', `title: ${JSON.stringify(title)}`, 'status: draft', '---', '', '## Ingredients', ''];
  for (const group of ingredientGroups) {
    if (group.name) output.push(`### ${literal(group.name)}`, '');
    for (const item of group.ingredients) output.push(`- ${literal(item)}`);
    output.push('');
  }
  output.push('## Instructions', '');
  instructions.forEach((step, i) => output.push(`${i + 1}. ${literal(step)}`));
  if (notes.length) {
    output.push('', '## Notes', '');
    for (const note of notes) output.push(`- ${literal(note)}`);
  }
  const text = `${output.join('\n')}\n`;
  assertValidRecipeDocument(text);
  return { slug, text };
}
