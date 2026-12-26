import { lstat } from 'node:fs/promises';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { extname } from 'node:path';
import { CmsError } from '../core/errors.ts';
import { assertImageFileName, assertRealPathWithin, assertValidSlug } from '../core/paths.ts';
import { readBinaryFileSnapshot } from '../core/file-store.ts';
import type { ContentPaths } from '../core/content-dir.ts';
import {
  readInstanceConfig,
  parseInstanceConfig,
  writeInstanceConfig,
} from '../core/instance-config.ts';
import { assertValidRecipeDocument, readFrontmatter } from '../core/frontmatter.ts';
import { parseBody } from '../core/recipe-body.ts';
import {
  deleteRecipe,
  deleteRecipeImage,
  inspectRecipeTree,
  listRecipeImages,
  patchRecipe,
  patchRecipeBody,
  patchRecipeFrontmatter,
  readRecipeDocument,
  recipeDirectory,
  recipeImagePath,
  renameRecipe,
  writeRecipeDocument,
  writeRecipeImage,
} from '../core/recipes.ts';
import { emptyTrash, listTrash, removeTrashEntry, restoreTrashEntry } from '../core/trash.ts';
import { serveStatic, type StaticAssets } from './static.ts';
import { reviewedDocument } from './scan.ts';
import {
  BINARY_BODY_LIMIT,
  HttpError,
  etagMatches,
  readBody,
  readJson,
  readPrecondition,
  sendBytes,
  sendJson,
  sendNotModified,
} from './http.ts';

/**
 * New recipes start as drafts so a half-written recipe never reaches a build.
 * The generator publishes only `active` recipes, so flipping this default is a
 * product decision rather than a technical one.
 */
export const DEFAULT_NEW_RECIPE_STATUS = 'draft';

const IMAGE_CONTENT_TYPES: Record<string, string> = {
  '.avif': 'image/avif',
  '.gif': 'image/gif',
  '.jpeg': 'image/jpeg',
  '.jpg': 'image/jpeg',
  '.png': 'image/png',
  '.webp': 'image/webp',
};

function contentTypeFor(fileName: string): string {
  return IMAGE_CONTENT_TYPES[extname(fileName).toLowerCase()] ?? 'application/octet-stream';
}

export function titleFromSlug(slug: string): string {
  return slug
    .split('-')
    .filter((part) => part.length > 0)
    .map((part) => `${part[0]?.toUpperCase() ?? ''}${part.slice(1)}`)
    .join(' ');
}

/** A minimal valid recipe: strict frontmatter plus the conventional sections. */
export function scaffoldRecipe(slug: string, status: string): string {
  return [
    '---',
    `title: ${JSON.stringify(titleFromSlug(slug))}`,
    `status: ${status}`,
    '---',
    '',
    '## Ingredients',
    '',
    '## Instructions',
    '',
    '## Notes',
    '',
  ].join('\n');
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function requireObjectBody(body: unknown): Record<string, unknown> {
  if (!isObject(body)) {
    throw new HttpError(400, 'INVALID_BODY', 'Request body must be a JSON object.');
  }
  return body;
}

function withEtag(etag: string | null): Record<string, string> {
  return etag === null ? {} : { etag };
}

export interface RequestContext {
  paths: ContentPaths;
  /** Built interface assets, or `null` when the interface has not been built. */
  assets: StaticAssets | null;
}

interface RouteContext extends RequestContext {
  req: IncomingMessage;
  res: ServerResponse;
  params: string[];
  url: URL;
}

type RouteHandler = (context: RouteContext) => Promise<void>;

interface Route {
  method: string;
  pattern: RegExp;
  handler: RouteHandler;
}

const ROUTES: Route[] = [
  {
    method: 'POST',
    pattern: /^\/api\/ingest\/draft$/,
    async handler({ req, res, paths }) {
      const { slug, text } = reviewedDocument(await readJson(req));
      // A directory without recipe.md may still contain a user's images or a
      // broken link. Never adopt it as an imported recipe.
      try {
        await lstat(recipeDirectory(paths, slug));
        throw new CmsError('ALREADY_EXISTS', 'This recipe slug is already in use.');
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
      }
      const written = await writeRecipeDocument(paths, slug, text, { expectedEtag: null });
      sendJson(res, 201, { slug }, { location: `/api/recipes/${slug}`, ...withEtag(written.etag) });
    },
  },
  {
    method: 'GET',
    pattern: /^\/api\/health$/,
    async handler({ res, paths }) {
      const { config } = await readInstanceConfig(paths);
      sendJson(res, 200, { ok: true, contentDir: paths.root, title: config.title });
    },
  },
  {
    method: 'GET',
    pattern: /^\/api\/config$/,
    async handler({ req, res, paths }) {
      const { config, snapshot } = await readInstanceConfig(paths);
      if (snapshot.etag !== null && etagMatches(req, snapshot.etag)) {
        sendNotModified(res, snapshot.etag);
        return;
      }
      sendJson(res, 200, { config }, withEtag(snapshot.etag));
    },
  },
  {
    method: 'PUT',
    pattern: /^\/api\/config$/,
    async handler({ req, res, paths }) {
      const body = requireObjectBody(await readJson(req));
      const precondition = readPrecondition(req, { require: true });
      // Validate before writing so a rejected configuration never reaches disk.
      const config = parseInstanceConfig(body.config);
      const result = await writeInstanceConfig(paths, config, {
        expectedEtag: precondition.expectedEtag,
      });
      sendJson(res, 200, { config: result.config }, withEtag(result.snapshot.etag));
    },
  },
  {
    method: 'GET',
    pattern: /^\/api\/recipes$/,
    async handler({ res, paths }) {
      const tree = await inspectRecipeTree(paths);
      sendJson(res, 200, { recipes: tree.entries, problems: tree.problems });
    },
  },
  {
    method: 'POST',
    pattern: /^\/api\/recipes$/,
    async handler({ req, res, paths }) {
      const body = requireObjectBody(await readJson(req));
      const slug = assertValidSlug(body.slug);
      const status = typeof body.status === 'string' ? body.status : DEFAULT_NEW_RECIPE_STATUS;
      const text = typeof body.text === 'string' ? body.text : scaffoldRecipe(slug, status);

      // The scaffold is generated valid, but a caller may supply its own text.
      assertValidRecipeDocument(text);

      const written = await writeRecipeDocument(paths, slug, text, { expectedEtag: null });

      sendJson(
        res,
        201,
        { slug, text: written.text, images: [] },
        { location: `/api/recipes/${slug}`, ...withEtag(written.etag) },
      );
    },
  },
  {
    method: 'GET',
    pattern: /^\/api\/recipes\/([^/]+)$/,
    async handler({ req, res, paths, params }) {
      const slug = assertValidSlug(params[0]);
      const document = await readRecipeDocument(paths, slug);
      const images = await listRecipeImages(paths, slug);
      const read = readFrontmatter(document.text ?? '');

      if (document.etag !== null && etagMatches(req, document.etag)) {
        sendNotModified(res, document.etag);
        return;
      }

      // Broken frontmatter still returns the raw text so it can be repaired.
      sendJson(
        res,
        200,
        {
          slug,
          text: document.text,
          body: read.body,
          frontmatter: read.view,
          frontmatterError: read.error,
          // Sections are only meaningful once the block parses, because the
          // body is measured from the closing delimiter.
          sections: read.error === null ? parseBody(read.body).sections : [],
          images,
        },
        withEtag(document.etag),
      );
    },
  },
  {
    method: 'PUT',
    pattern: /^\/api\/recipes\/([^/]+)$/,
    async handler({ req, res, paths, params }) {
      const slug = assertValidSlug(params[0]);
      const body = requireObjectBody(await readJson(req));
      if (typeof body.text !== 'string') {
        throw new HttpError(400, 'INVALID_BODY', 'Expected a JSON object with a "text" string.');
      }

      const precondition = readPrecondition(req, { require: true });

      // A whole-document write is the repair path for a file whose frontmatter
      // does not parse, so it must still reject anything invalid.
      assertValidRecipeDocument(body.text);

      const written = await writeRecipeDocument(paths, slug, body.text, {
        expectedEtag: precondition.expectedEtag,
      });

      sendJson(res, 200, { slug, text: written.text }, withEtag(written.etag));
    },
  },
  {
    method: 'PATCH',
    pattern: /^\/api\/recipes\/([^/]+)$/,
    async handler({ req, res, paths, params }) {
      const slug = assertValidSlug(params[0]);
      const body = requireObjectBody(await readJson(req));
      const { fields, sections } = body;
      if (Object.keys(body).length !== 2 || !isObject(fields) || !isObject(sections)) {
        throw new HttpError(400, 'INVALID_BODY', 'Expected exactly "fields" and "sections" objects.');
      }

      const { expectedEtag } = readPrecondition(req, { require: true });
      const { etag, ...result } = await patchRecipe(paths, slug, { fields, sections }, expectedEtag);
      sendJson(res, 200, result, withEtag(etag));
    },
  },
  {
    method: 'PUT',
    pattern: /^\/api\/recipes\/([^/]+)\/frontmatter$/,
    async handler({ req, res, paths, params }) {
      const slug = assertValidSlug(params[0]);
      const body = requireObjectBody(await readJson(req));
      const patch = body.patch;

      if (!isObject(patch)) {
        throw new HttpError(400, 'INVALID_BODY', 'Expected a JSON object with a "patch" object.');
      }

      const precondition = readPrecondition(req, { require: true });
      const result = await patchRecipeFrontmatter(paths, slug, patch, precondition.expectedEtag);

      sendJson(
        res,
        200,
        { slug, frontmatter: result.frontmatter, changed: result.changed },
        withEtag(result.etag),
      );
    },
  },
  {
    method: 'PUT',
    pattern: /^\/api\/recipes\/([^/]+)\/body$/,
    async handler({ req, res, paths, params }) {
      const slug = assertValidSlug(params[0]);
      const body = requireObjectBody(await readJson(req));
      const patch = body.patch;

      if (!isObject(patch)) {
        throw new HttpError(400, 'INVALID_BODY', 'Expected a JSON object with a "patch" object.');
      }

      const precondition = readPrecondition(req, { require: true });
      const result = await patchRecipeBody(paths, slug, patch, precondition.expectedEtag);

      sendJson(
        res,
        200,
        { slug, sections: result.sections, changed: result.changed },
        withEtag(result.etag),
      );
    },
  },
  {
    method: 'POST',
    pattern: /^\/api\/recipes\/([^/]+)\/rename$/,
    async handler({ req, res, paths, params }) {
      const slug = assertValidSlug(params[0]);
      const body = requireObjectBody(await readJson(req));
      const to = assertValidSlug(body.to);
      const precondition = readPrecondition(req, { require: true });

      const result = await renameRecipe(paths, slug, to, precondition.expectedEtag);

      sendJson(res, 200, {
        ...result,
        previousUrl: `/recipes/${result.from}/`,
        url: `/recipes/${result.to}/`,
      });
    },
  },
  {
    method: 'DELETE',
    pattern: /^\/api\/recipes\/([^/]+)$/,
    async handler({ req, res, paths, params }) {
      const slug = assertValidSlug(params[0]);
      const condition = readPrecondition(req, { require: false });
      sendJson(res, 200, await deleteRecipe(paths, slug, condition.supplied ? condition.expectedEtag : undefined));
    },
  },
  {
    method: 'POST',
    pattern: /^\/api\/recipes\/([^/]+)\/images$/,
    async handler({ req, res, paths, params, url }) {
      const slug = assertValidSlug(params[0]);
      const name = assertImageFileName(url.searchParams.get('name'));

      const bytes = await readBody(req, BINARY_BODY_LIMIT);
      if (bytes.byteLength === 0) {
        throw new HttpError(400, 'EMPTY_BODY', 'Image body is empty.');
      }

      // Without a precondition this is a create; `If-Match` replaces an
      // existing image only when its entity tag still matches.
      const precondition = readPrecondition(req, { require: false });
      const written = await writeRecipeImage(paths, slug, name, bytes, {
        expectedEtag: precondition.expectedEtag,
      });

      sendJson(res, 201, { name, size: written.size }, withEtag(written.etag));
    },
  },
  {
    method: 'GET',
    pattern: /^\/api\/recipes\/([^/]+)\/images\/([^/]+)$/,
    async handler({ req, res, paths, params }) {
      const slug = assertValidSlug(params[0]);
      const name = assertImageFileName(params[1]);
      const path = recipeImagePath(paths, slug, name);

      // Reads are contained too, so a symlinked image cannot serve a file from
      // outside the collection.
      await assertRealPathWithin(paths.root, path);

      const snapshot = await readBinaryFileSnapshot(path);
      if (!snapshot.exists || snapshot.bytes === null || snapshot.etag === null) {
        throw new CmsError('NOT_FOUND', `Image "${name}" was not found in recipe "${slug}".`);
      }

      if (etagMatches(req, snapshot.etag)) {
        sendNotModified(res, snapshot.etag);
        return;
      }

      sendBytes(res, 200, snapshot.bytes, contentTypeFor(name), {
        etag: snapshot.etag,
        'cache-control': 'private, max-age=0, must-revalidate',
      });
    },
  },
  {
    method: 'DELETE',
    pattern: /^\/api\/recipes\/([^/]+)\/images\/([^/]+)$/,
    async handler({ req, res, paths, params }) {
      const slug = assertValidSlug(params[0]);
      const name = assertImageFileName(params[1]);
      const precondition = readPrecondition(req, { require: true });

      sendJson(res, 200, await deleteRecipeImage(paths, slug, name, precondition.expectedEtag));
    },
  },
  {
    method: 'GET',
    pattern: /^\/api\/trash$/,
    async handler({ res, paths }) {
      sendJson(res, 200, { entries: await listTrash(paths) });
    },
  },
  {
    method: 'DELETE',
    pattern: /^\/api\/trash$/,
    async handler({ res, paths }) {
      sendJson(res, 200, await emptyTrash(paths));
    },
  },
  {
    method: 'POST',
    pattern: /^\/api\/trash\/([^/]+)\/restore$/,
    async handler({ req, res, paths, params }) {
      const name = params[0] ?? '';

      // The body is optional: without one the recipe returns to its recorded
      // slug. A body that is present is parsed strictly, so a malformed payload
      // cannot quietly restore under the wrong slug.
      const contentType = req.headers['content-type'] ?? '';
      const hasBody = contentType.toLowerCase().includes('application/json');
      const record = hasBody ? requireObjectBody(await readJson(req)) : {};

      if (record.to !== undefined && typeof record.to !== 'string') {
        throw new HttpError(400, 'INVALID_BODY', 'Expected "to" to be a slug string when provided.');
      }

      const result = await restoreTrashEntry(
        paths,
        name,
        record.to === undefined ? undefined : assertValidSlug(record.to),
      );

      sendJson(res, 200, { ...result, url: `/recipes/${result.slug}/` });
    },
  },
  {
    method: 'DELETE',
    pattern: /^\/api\/trash\/([^/]+)$/,
    async handler({ res, paths, params }) {
      sendJson(res, 200, await removeTrashEntry(paths, params[0] ?? ''));
    },
  },
];

export function mapError(error: unknown): { status: number; code: string; message: string } {
  if (error instanceof HttpError) {
    return { status: error.status, code: error.code, message: error.message };
  }

  if (error instanceof CmsError) {
    // A failed precondition is a 412. `ALREADY_EXISTS` stays a 409 because it
    // only arises from a create, where the caller supplied no expectation.
    const status = error.code === 'CONFLICT' ? 412 : error.status;
    return { status, code: error.code, message: error.message };
  }

  return {
    status: 500,
    code: 'INTERNAL_ERROR',
    message: 'The content manager failed unexpectedly.',
  };
}

export async function handleRequest(
  req: IncomingMessage,
  res: ServerResponse,
  context: RequestContext,
): Promise<void> {
  const url = new URL(req.url ?? '/', 'http://localhost');
  const method = req.method ?? 'GET';
  const allowed = new Set<string>();

  for (const route of ROUTES) {
    const match = route.pattern.exec(url.pathname);
    if (match === null) continue;

    if (route.method !== method) {
      allowed.add(route.method);
      continue;
    }

    const params = match.slice(1).map((value) => decodeURIComponent(value));
    await route.handler({ ...context, req, res, params, url });
    return;
  }

  if (allowed.size > 0) {
    res.setHeader('allow', [...allowed].sort().join(', '));
    throw new HttpError(405, 'METHOD_NOT_ALLOWED', `${method} is not allowed for ${url.pathname}.`);
  }

  // Anything outside /api/ may be the built interface. The fallback keeps
  // client-side routes working on a direct reload.
  if (!url.pathname.startsWith('/api/') && context.assets !== null) {
    if (await serveStatic(req, res, context.assets, url.pathname)) return;
  }

  throw new HttpError(404, 'ROUTE_NOT_FOUND', `No route matches ${method} ${url.pathname}.`);
}
