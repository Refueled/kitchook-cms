import childProcess from 'node:child_process';
import { accessSync, constants, mkdtempSync, statSync } from 'node:fs';
import { rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { isAbsolute, join, parse, resolve } from 'node:path';
import { RECIPE_DIFFICULTIES } from '@kitchook/recipe-schema';
import { z } from 'zod';
import { HttpError } from './http.ts';

const OUTPUT_LIMIT = 48 * 1024 * 1024;
const TIMEOUT_MS = 5 * 60 * 1000;
let running = false;

interface Runner {
  cwd: string;
  python: string;
}

function configuredRunner(): Runner | null {
  const cwd = process.env.KITCHOOK_INGEST_DIR;
  if (!cwd || !isAbsolute(cwd)) return null;
  // A Windows path rooted on the current drive is not fully qualified.
  if (process.platform === 'win32' && parse(cwd).root.length === 1) return null;
  const python = join(cwd, '.venv', process.platform === 'win32' ? 'Scripts/python.exe' : 'bin/python');
  try {
    if (!statSync(python).isFile()) return null;
    accessSync(python, constants.X_OK);
    return { cwd, python };
  } catch {
    return null;
  }
}

export function ingestAvailable(): boolean {
  return configuredRunner() !== null;
}

function childEnv(temp: string): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { TEMP: temp, TMP: temp, TMPDIR: temp };
  for (const name of ['SYSTEMROOT', 'SystemRoot', 'WINDIR', 'PATH', 'LANG', 'LC_ALL', 'LC_CTYPE']) {
    const value = process.env[name];
    if (value !== undefined) env[name] = value;
  }
  return env;
}

function unavailable(): HttpError {
  return new HttpError(503, 'INGEST_UNAVAILABLE',
    'Set KITCHOOK_INGEST_DIR to the absolute path of a trusted ingest checkout with its virtual environment installed.');
}

function cancelled(): HttpError {
  return new HttpError(499, 'INGEST_CANCELLED', 'Ingest was cancelled.');
}

function invalidResponse(): HttpError {
  return new HttpError(502, 'INGEST_INVALID_RESPONSE',
    'Ingest returned an incomplete or invalid response. Check the ingest installation and try again.');
}

// Neither provider diagnostics nor arbitrary error codes are safe to send to the browser.
function bridgeError(code: unknown): HttpError {
  switch (code) {
    case 'UNSAFE_INPUT':
      return new HttpError(422, code, 'Ingest rejected this file. Try a different source file.');
    case 'UNSUPPORTED_INPUT':
      return new HttpError(415, code, 'Choose a supported image or PDF file.');
    case 'MALFORMED_INPUT':
      return new HttpError(422, code, 'Ingest could not read this file. Re-export it and try again.');
    case 'LIMIT_EXCEEDED':
      return new HttpError(413, code, 'The file exceeds the ingest limits. Try fewer or smaller pages.');
    case 'PROCESSING_TIMEOUT':
      return new HttpError(504, code, 'Processing timed out. Try fewer or smaller pages.');
    case 'CONFIGURATION_ERROR':
      return new HttpError(503, code, 'Check the provider, model, API key and ingest installation.');
    case 'VISION_PROBE_FAILED':
      return new HttpError(502, code, 'The model could not read the test image. No recipe was uploaded. Choose a vision-capable model and try again.');
    case 'VISION_NO_RECIPE':
      return new HttpError(502, code, 'The model did not identify a single readable recipe on a page. Select pages for one recipe, excluding covers and blank pages, and try again.');
    case 'VISION_MULTIPLE_RECIPES':
      return new HttpError(502, code, 'The selected pages appear to contain multiple recipes with different titles. Split the PDF into separate recipes and try again.');
    case 'VISION_INCOMPLETE':
      return new HttpError(502, code, 'The model could not find a complete recipe (title, ingredients, and steps) across the selected pages. Include all pages of the recipe and try again.');
    case 'VISION_EVIDENCE':
      return new HttpError(502, code, 'The model response did not match the page transcription. Try again or choose a different vision model.');
    case 'VISION_TRUNCATED':
      return new HttpError(502, code, 'The model response was cut off by the provider output limit. Raise the output token limit or try a shorter page.');
    case 'VISION_RECIPE_INVALID':
      return new HttpError(502, code, 'The model returned malformed recipe output. Use a JSON-capable vision model or try again.');
    case 'VISION_ERROR':
      return new HttpError(502, code, 'Check the provider API key, model, quota and connection, then try again.');
    case 'ARTIFACT_CORRUPTION':
      return new HttpError(502, code, 'Ingest could not read its working files. Import the source again.');
    default:
      return new HttpError(502, 'INGEST_FAILED', 'Ingest failed. Check the ingest installation and try again.');
  }
}

const checkResult = z.strictObject({ ok: z.literal(true) });
const errorResult = z.object({
  ok: z.literal(false),
  error: z.object({ code: z.string(), message: z.string() }),
});
const sourceLine = z.object({ sourceText: z.string() });

// Review fields occupy one line, including the ones destined for Markdown.
export const scanLine = z.string().max(4096).refine(value => !/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u.test(value));
const scanText = scanLine.trim();
const items = z.array(scanText).transform(values => values.filter(Boolean));
const minutes = z.int().nonnegative();
const sourceUrl = scanText.refine(value => {
  if (!value) return true;
  // Require an explicit authority with no userinfo, even an empty `@`.
  // URL alone would accept and repair e.g. https:host or backslashes.
  const authority = /^https?:\/\/([^/?#]+)/i.exec(value)?.[1];
  return !!authority && !authority.includes('@') && !/[\s\\]/.test(value) && URL.canParse(value);
});
const metadata = z.object({
  description: scanText,
  tags: items,
  categories: items,
  cuisine: items,
  meal: items,
  prepMinutes: minutes,
  cookMinutes: minutes,
  totalMinutes: minutes,
  servings: scanText,
  difficulty: scanText.pipe(z.enum(['', ...RECIPE_DIFFICULTIES])),
  sourceName: scanText,
  sourceUrl,
  equipment: items,
  nutrition: items,
  coolingTime: scanText,
}).partial();
const suggestions = metadata.pick({ tags: true, categories: true, difficulty: true });

function omitEmpty<T extends Record<string, unknown>>(fields: T): T | undefined {
  for (const [key, value] of Object.entries(fields)) {
    if (value === '' || (Array.isArray(value) && !value.length)) delete fields[key];
  }
  return Object.keys(fields).length ? fields : undefined;
}

// Older bridges emitted nulls for missing fields. Normalize those only at
// this boundary, not inside lists or in a reviewed draft.
const bridgeMetadata = z.preprocess(value => {
  if (value === null) return {};
  if (typeof value !== 'object' || Array.isArray(value)) return value;
  return Object.fromEntries(Object.entries(value).filter(([, field]) => field !== null));
}, metadata).transform(omitEmpty);
export const draftMetadata = metadata.strict().transform(omitEmpty);

// Project only the fields used by ScanResult, not arbitrary provider metadata.
const extractResult = z.strictObject({
  ok: z.literal(true),
  pages: z.array(z.object({
    preview: z.string().regex(/^data:image\/jpeg;base64,[A-Za-z0-9+/]+={0,2}$/),
    transcription: z.string(),
  })).min(1),
  recipe: z.object({
    title: z.object({ value: z.string() }),
    ingredientGroups: z.array(z.object({
      name: z.string().nullable(),
      ingredients: z.array(sourceLine),
    })),
    instructions: z.array(sourceLine),
    notes: z.array(z.string()),
    warnings: z.array(z.string()),
    metadata: bridgeMetadata.optional(),
    suggestions: suggestions.transform(omitEmpty).optional(),
  }).transform(recipe => {
    if (!recipe.metadata) delete recipe.metadata;
    if (!recipe.suggestions) delete recipe.suggestions;
    return recipe;
  }),
});

function readResult(bytes: Buffer, status: number, payload: Record<string, unknown>): Record<string, unknown> {
  const secret = typeof payload.apiKey === 'string' ? payload.apiKey.trim() : '';
  let value: unknown;
  try {
    const text = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
    // Inspect decoded strings, including nested recipe fields and JSON escapes.
    value = JSON.parse(text, status === 0 && secret ? (_name: string, item: unknown) => {
      if (typeof item === 'string' && item.includes(secret)) throw invalidResponse();
      return item;
    } : undefined);
  } catch {
    throw invalidResponse();
  }
  if (status !== 0) {
    const result = errorResult.safeParse(value);
    if (!result.success) throw invalidResponse();
    throw bridgeError(result.data.error.code);
  }
  const schema = payload.action === 'extract' ? extractResult : checkResult;
  const result = schema.safeParse(value);
  if (!result.success) throw invalidResponse();
  return result.data;
}

async function invoke(
  runner: Runner,
  temp: string,
  payload: Record<string, unknown>,
  signal: AbortSignal,
): Promise<Record<string, unknown>> {
  const input = JSON.stringify(payload);
  const child = childProcess.spawn(runner.python, ['-I', '-m', 'kitchook_ingest.cms'], {
    cwd: runner.cwd,
    env: childEnv(temp),
    stdio: ['pipe', 'pipe', 'ignore'],
    windowsHide: true,
  });
  // 'exit' can precede the last stdout bytes. Even after a kill or spawn error,
  // wait for 'close' before releasing the slot or removing the child's files.
  const closed = new Promise<number | null>((resolve) => child.once('close', resolve));
  const chunks: Buffer[] = [];
  let size = 0;
  let failure: HttpError | undefined;
  function stop(error: HttpError): void {
    if (failure) return;
    failure = error;
    chunks.length = 0;
    if (child.pid !== undefined && child.exitCode === null && child.signalCode === null) {
      child.kill('SIGKILL');
    }
    child.stdin?.destroy();
    child.stdout?.destroy();
  }

  child.on('error', () => stop(unavailable()));
  child.stdin?.on('error', () => stop(invalidResponse()));
  child.stdout?.on('error', () => stop(invalidResponse()));
  child.stdout?.on('data', (chunk: Buffer) => {
    if (failure) return;
    size += chunk.byteLength;
    if (size > OUTPUT_LIMIT) {
      stop(new HttpError(502, 'INGEST_OUTPUT_TOO_LARGE', 'Ingest returned too much data. Try fewer or smaller pages.'));
    } else {
      chunks.push(chunk);
    }
  });

  const cancel = () => stop(cancelled());
  const timer = setTimeout(() => stop(new HttpError(504, 'INGEST_TIMEOUT',
    'Ingest exceeded five minutes. Try fewer or smaller pages.')), TIMEOUT_MS);
  signal.addEventListener('abort', cancel, { once: true });
  try {
    if (signal.aborted) cancel();
    else {
      try {
        child.stdin?.end(input);
      } catch {
        stop(invalidResponse());
      }
    }
    const status = await closed;
    if (failure) throw failure;
    if (status === null || !child.stdout.readableEnded || !child.stdin.writableFinished) {
      throw invalidResponse();
    }
    return readResult(Buffer.concat(chunks, size), status, payload);
  } finally {
    clearTimeout(timer);
    signal.removeEventListener('abort', cancel);
  }
}

export async function runIngest(
  payload: Record<string, unknown>,
  signal: AbortSignal,
): Promise<Record<string, unknown>> {
  if (signal.aborted) throw cancelled();
  if (running) throw new HttpError(409, 'INGEST_BUSY', 'Another ingest request is running. Wait for it to finish.');
  const runner = configuredRunner();
  if (!runner) throw unavailable();

  running = true;
  try {
    // Python's tempfile cleanup cannot run on a forced exit. Own the outer
    // directory here and never use a request or bridge path for deletion.
    const temp = mkdtempSync(resolve(tmpdir(), 'kitchook-ingest-'));
    try {
      return await invoke(runner, temp, payload, signal);
    } finally {
      await rm(temp, { recursive: true, force: true, maxRetries: 3 });
    }
  } catch (error) {
    if (error instanceof HttpError) throw error;
    throw unavailable();
  } finally {
    running = false;
  }
}
