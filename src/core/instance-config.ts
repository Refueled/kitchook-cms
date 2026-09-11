import { CmsError } from './errors.ts';
import {
  readTextFileSnapshot,
  writeTextFile,
  type TextFileSnapshot,
  type WriteOptions,
} from './file-store.ts';
import type { ContentPaths } from './content-dir.ts';

/** The strict instance-configuration shape from the distribution contract. */
export interface InstanceConfig {
  title: string;
  description: string;
  canonicalOrigin?: string;
}

const ALLOWED_KEYS = new Set(['title', 'description', 'canonicalOrigin']);

function nonEmptyString(value: unknown, field: string): string {
  if (typeof value !== 'string' || value.trim() === '') {
    throw new CmsError('VALIDATION_FAILED', `${field} must be a non-blank string.`);
  }

  return value.trim();
}

/**
 * Accept only an HTTP(S) origin: no credentials, path, query, or fragment. The
 * returned value is normalized to the origin so a trailing slash never reaches
 * the repository.
 */
export function normalizeCanonicalOrigin(value: string): string {
  let url: URL;
  try {
    url = new URL(value);
  } catch (error) {
    throw new CmsError(
      'VALIDATION_FAILED',
      `canonicalOrigin must be an absolute URL, for example "https://recipes.example.com".`,
      { cause: error },
    );
  }

  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    throw new CmsError('VALIDATION_FAILED', `canonicalOrigin must use http or https.`);
  }
  if (url.username || url.password) {
    throw new CmsError('VALIDATION_FAILED', `canonicalOrigin must not include credentials.`);
  }
  if (url.pathname !== '/' || url.search || url.hash) {
    throw new CmsError(
      'VALIDATION_FAILED',
      `canonicalOrigin must be an origin only, without a path, query, or fragment.`,
    );
  }

  return url.origin;
}

/**
 * Validate an already-parsed instance configuration. Unknown fields are
 * rejected rather than ignored, matching the generator's strict schema, so a
 * typo cannot silently become permanent content.
 */
export function parseInstanceConfig(input: unknown): InstanceConfig {
  if (typeof input !== 'object' || input === null || Array.isArray(input)) {
    throw new CmsError('VALIDATION_FAILED', 'Instance configuration must be a JSON object.');
  }

  const record = input as Record<string, unknown>;
  const unknownKeys = Object.keys(record).filter((key) => !ALLOWED_KEYS.has(key));

  if (unknownKeys.length > 0) {
    throw new CmsError(
      'VALIDATION_FAILED',
      `Unknown instance configuration field(s): ${unknownKeys.join(', ')}.`,
    );
  }

  const config: InstanceConfig = {
    title: nonEmptyString(record.title, 'title'),
    description: nonEmptyString(record.description, 'description'),
  };

  const canonicalOrigin = record.canonicalOrigin;
  if (canonicalOrigin !== undefined) {
    if (typeof canonicalOrigin !== 'string') {
      throw new CmsError('VALIDATION_FAILED', 'canonicalOrigin must be a string.');
    }
    config.canonicalOrigin = normalizeCanonicalOrigin(canonicalOrigin);
  }

  return config;
}

/** Stable field order and two-space indent, matching the committed style. */
export function serializeInstanceConfig(config: InstanceConfig): string {
  const ordered: Record<string, string> = {
    title: config.title,
    description: config.description,
  };

  if (config.canonicalOrigin !== undefined) {
    ordered.canonicalOrigin = config.canonicalOrigin;
  }

  return `${JSON.stringify(ordered, null, 2)}\n`;
}

export interface LoadedInstanceConfig {
  config: InstanceConfig;
  snapshot: TextFileSnapshot;
}

export async function readInstanceConfig(paths: ContentPaths): Promise<LoadedInstanceConfig> {
  const snapshot = await readTextFileSnapshot(paths.configFile);

  if (!snapshot.exists || snapshot.text === null) {
    throw new CmsError('CONTENT_DIR_INVALID', `Instance configuration is missing: ${paths.configFile}`);
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(snapshot.text);
  } catch (error) {
    throw new CmsError(
      'VALIDATION_FAILED',
      `Instance configuration is not valid JSON: ${paths.configFile}`,
      { cause: error },
    );
  }

  return { config: parseInstanceConfig(parsed), snapshot };
}

/**
 * Re-validate before writing so the manager can never commit a configuration
 * the generator would reject at build time.
 */
export async function writeInstanceConfig(
  paths: ContentPaths,
  config: InstanceConfig,
  options: WriteOptions,
): Promise<LoadedInstanceConfig> {
  const validated = parseInstanceConfig({ ...config });
  const snapshot = await writeTextFile(
    paths.root,
    paths.configFile,
    serializeInstanceConfig(validated),
    options,
  );

  return { config: validated, snapshot };
}
