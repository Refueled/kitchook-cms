import type { RecipeDifficulty } from './types.ts';

export interface Provider {
  baseUrl: string;
  model: string;
  apiKey: string;
}

export interface ScanMetadata {
  description?: string;
  tags?: string[];
  categories?: string[];
  cuisine?: string[];
  meal?: string[];
  prepMinutes?: number;
  cookMinutes?: number;
  totalMinutes?: number;
  servings?: string;
  difficulty?: RecipeDifficulty;
  sourceName?: string;
  sourceUrl?: string;
  equipment?: string[];
  nutrition?: string[];
  coolingTime?: string;
}

export type ScanSuggestions = Pick<ScanMetadata, 'tags' | 'categories' | 'difficulty'>;

export interface ScanResult {
  pages: Array<{ preview: string; transcription: string }>;
  recipe: {
    title: { value: string };
    ingredientGroups: Array<{ name: string | null; ingredients: Array<{ sourceText: string }> }>;
    instructions: Array<{ sourceText: string }>;
    notes: string[];
    warnings: string[];
    metadata?: ScanMetadata;
    suggestions?: ScanSuggestions;
  };
}

export interface ScanDraft {
  title: string;
  slug: string;
  ingredientGroups: Array<{ name: string | null; ingredients: string[] }>;
  instructions: string[];
  notes: string[];
  metadata?: ScanMetadata;
}

export function singleLine(text: string): string {
  return text.replace(/[\r\n\u0085\u2028\u2029]+/g, ' ').trim();
}

export function lines(text: string): string[] {
  return text.split(/[\r\n\u0085\u2028\u2029]+/).map((line) => line.trim()).filter(Boolean);
}

// Keep edits as text, including invalid minutes, until the reviewer corrects them.
export function metadataFields(metadata: ScanMetadata = {}) {
  const list = (items: string[] = []) => items.map(singleLine).filter(Boolean).join('\n');
  return {
    description: singleLine(metadata.description ?? ''),
    tags: list(metadata.tags),
    categories: list(metadata.categories),
    cuisine: list(metadata.cuisine),
    meal: list(metadata.meal),
    prepMinutes: String(metadata.prepMinutes ?? ''),
    cookMinutes: String(metadata.cookMinutes ?? ''),
    totalMinutes: String(metadata.totalMinutes ?? ''),
    servings: singleLine(metadata.servings ?? ''),
    difficulty: metadata.difficulty ?? ('' as const),
    sourceName: singleLine(metadata.sourceName ?? ''),
    sourceUrl: singleLine(metadata.sourceUrl ?? ''),
    equipment: list(metadata.equipment),
    nutrition: list(metadata.nutrition),
    coolingTime: singleLine(metadata.coolingTime ?? ''),
  };
}

export type ScanMetadataFields = ReturnType<typeof metadataFields>;

// Match the draft endpoint's limit per submitted value, not per textarea.
const METADATA_LIMIT = 4096;
const TOO_LONG = 'Use at most 4,096 characters per line.';
const INVALID_LINE = /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u;

function safeSourceUrl(value: string): boolean {
  // URL alone repairs missing slashes and strips some control characters.
  const authority = /^https?:\/\/([^/?#]+)/i.exec(value)?.[1];
  return !!authority && !authority.includes('@') && !/[\s\\]/.test(value)
    && !INVALID_LINE.test(value) && URL.canParse(value);
}

/** Project only the reviewed fields, never suggestions or other provider data. */
export function reviewMetadata(fields: ScanMetadataFields) {
  const metadata: ScanMetadata = {};
  const errors: Partial<Record<keyof ScanMetadata, string>> = {};
  for (const key of ['description', 'servings', 'sourceName', 'coolingTime'] as const) {
    const text = fields[key].trim();
    if (text.length > METADATA_LIMIT) errors[key] = TOO_LONG;
    else if (INVALID_LINE.test(text)) errors[key] = 'Use one line without tabs or other control characters.';
    else if (text) metadata[key] = text;
  }
  for (const key of ['tags', 'categories', 'cuisine', 'meal', 'equipment', 'nutrition'] as const) {
    const items = lines(fields[key]);
    if (items.some((item) => item.length > METADATA_LIMIT)) errors[key] = TOO_LONG;
    else if (items.some((item) => INVALID_LINE.test(item))) errors[key] = 'Remove tabs or other control characters.';
    else if (items.length) metadata[key] = items;
  }
  for (const key of ['prepMinutes', 'cookMinutes', 'totalMinutes'] as const) {
    const text = fields[key].trim();
    if (!text) continue;
    const minutes = Number(text);
    if (text.length > METADATA_LIMIT) errors[key] = TOO_LONG;
    else if (!/^\d+$/.test(text) || !Number.isSafeInteger(minutes)) {
      errors[key] = 'Enter a whole number of minutes (0 or more).';
    } else metadata[key] = minutes;
  }
  if (fields.difficulty) metadata.difficulty = fields.difficulty;
  const url = fields.sourceUrl.trim();
  if (url) {
    if (url.length > METADATA_LIMIT) errors.sourceUrl = TOO_LONG;
    else if (safeSourceUrl(url)) metadata.sourceUrl = url;
    else errors.sourceUrl = 'Enter an HTTP or HTTPS URL without a username or password.';
  }
  return { metadata: Object.keys(metadata).length ? metadata : undefined, errors };
}

export const maxScanBytes = 16 * 1024 * 1024;
export const scanExtensions = ['.jpg', '.jpeg', '.png', '.tif', '.tiff', '.pdf'];

export function scanExtension(file: File): string {
  const extension = file.name.slice(file.name.lastIndexOf('.')).toLowerCase();
  if (!scanExtensions.includes(extension)) throw new Error('Choose a JPEG, PNG, TIFF or PDF.');
  if (!file.size || file.size > maxScanBytes) throw new Error('Choose a non-empty file up to 16 MiB.');
  return extension;
}

/** Keep the original file name out of the request. The pipeline checks the file signature. */
export function encodeScan(file: File, signal: AbortSignal): Promise<string> {
  return new Promise((resolve, reject) => {
    signal.throwIfAborted();
    const reader = new FileReader();
    const cancel = () => reader.abort();
    signal.addEventListener('abort', cancel, { once: true });
    reader.onloadend = () => {
      signal.removeEventListener('abort', cancel);
      if (signal.aborted) reject(signal.reason);
      else if (typeof reader.result !== 'string') reject(new Error('Could not read this file.'));
      else resolve(reader.result.slice(reader.result.indexOf(',') + 1));
    };
    reader.readAsDataURL(file);
  });
}
