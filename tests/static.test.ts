import assert from 'node:assert/strict';
import test, { type TestContext } from 'node:test';
import { mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { resolveStaticAssets, serveStatic, type StaticAssets } from '../src/server/static.ts';

interface Recorded {
  status: number;
  headers: Record<string, string | number>;
  body: Uint8Array | null;
  ended: boolean;
}

/** Minimal ServerResponse stand-in that records what the handler wrote. */
function mockResponse(): { res: ServerResponse; recorded: Recorded } {
  const recorded: Recorded = { status: 0, headers: {}, body: null, ended: false };

  const res = {
    writeHead(status: number, headers: Record<string, string | number>) {
      recorded.status = status;
      Object.assign(recorded.headers, headers);
      return res;
    },
    end(body?: Uint8Array) {
      recorded.body = body ?? null;
      recorded.ended = true;
      return res;
    },
  };

  return { res: res as unknown as ServerResponse, recorded };
}

function mockRequest(method = 'GET'): IncomingMessage {
  return { method } as IncomingMessage;
}

async function withAssets(t: TestContext): Promise<{ assets: StaticAssets; root: string }> {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'kitchook-cms-assets-')));
  t.after(() => rm(root, { recursive: true, force: true }));

  await writeFile(join(root, 'index.html'), '<!doctype html><title>shell</title>');
  await mkdir(join(root, 'assets'), { recursive: true });
  await writeFile(join(root, 'assets', 'index-abc.js'), 'console.log(1);');
  await writeFile(join(root, 'secret.txt'), 'top secret');

  return { assets: { root, fingerprintedPrefix: 'assets/' }, root };
}

test('a built interface is discovered by its index.html', async (t) => {
  const { assets, root } = await withAssets(t);
  const found = await resolveStaticAssets([root]);

  assert.ok(found);
  assert.equal(found.root, root);

  assert.equal(await resolveStaticAssets([join(root, 'nope')]), null);
});

test('the shell, a fingerprinted asset, and a nested path are served', async (t) => {
  const { assets } = await withAssets(t);

  for (const [pathname, expected] of [
    ['/', 'text/html; charset=utf-8'],
    ['/index.html', 'text/html; charset=utf-8'],
    ['/assets/index-abc.js', 'text/javascript; charset=utf-8'],
  ] as const) {
    const { res, recorded } = mockResponse();
    assert.equal(await serveStatic(mockRequest(), res, assets, pathname), true, pathname);
    assert.equal(recorded.status, 200, pathname);
    assert.equal(recorded.headers['content-type'], expected, pathname);
  }
});

test('fingerprinted assets are cached forever and the shell is not', async (t) => {
  const { assets } = await withAssets(t);

  const asset = mockResponse();
  await serveStatic(mockRequest(), asset.res, assets, '/assets/index-abc.js');
  assert.equal(asset.recorded.headers['cache-control'], 'public, max-age=31536000, immutable');

  const shell = mockResponse();
  await serveStatic(mockRequest(), shell.res, assets, '/');
  assert.equal(shell.recorded.headers['cache-control'], 'no-cache');
});

test('unknown paths fall back to the shell so client routes survive a reload', async (t) => {
  const { assets } = await withAssets(t);

  const { res, recorded } = mockResponse();
  assert.equal(await serveStatic(mockRequest(), res, assets, '/recipes/deep/route'), true);
  assert.equal(recorded.status, 200);
  assert.equal(recorded.headers['content-type'], 'text/html; charset=utf-8');
});

test('the existing file wins over the shell fallback', async (t) => {
  const { assets } = await withAssets(t);

  const { res, recorded } = mockResponse();
  await serveStatic(mockRequest(), res, assets, '/secret.txt');

  assert.equal(recorded.headers['content-type'], 'text/plain; charset=utf-8');
  assert.equal(Buffer.from(recorded.body ?? new Uint8Array()).toString('utf8'), 'top secret');
});

test('traversal never reaches the filesystem', async (t) => {
  const { assets } = await withAssets(t);

  // Hand-built paths, so no HTTP client normalization can hide a real escape.
  const escapes = [
    '/../secret.txt',
    '/../../secret.txt',
    '/assets/../../secret.txt',
    '/assets/../../../etc/passwd',
    '/./../../etc/hosts',
    '/..%2fsecret.txt',
    '/%2e%2e/secret.txt',
    '/%2e%2e%2f%2e%2e%2fetc%2fpasswd',
  ];

  for (const pathname of escapes) {
    const { res, recorded } = mockResponse();
    const served = await serveStatic(mockRequest(), res, assets, pathname);

    if (served) {
      // Serving the shell is acceptable; serving file contents from outside is not.
      assert.equal(recorded.headers['content-type'], 'text/html; charset=utf-8', pathname);
      const body = Buffer.from(recorded.body ?? new Uint8Array()).toString('utf8');
      assert.doesNotMatch(body, /top secret|root:|localhost/, pathname);
    } else {
      assert.equal(recorded.status, 0, pathname);
    }
  }
});

test('mutating methods are not handled as static assets', async (t) => {
  const { assets } = await withAssets(t);

  for (const method of ['POST', 'PUT', 'DELETE', 'PATCH']) {
    const { res, recorded } = mockResponse();
    assert.equal(await serveStatic(mockRequest(method), res, assets, '/index.html'), false, method);
    assert.equal(recorded.ended, false, method);
  }
});

test('a head request sends headers without a body', async (t) => {
  const { assets } = await withAssets(t);

  const { res, recorded } = mockResponse();
  assert.equal(await serveStatic(mockRequest('HEAD'), res, assets, '/index.html'), true);
  assert.equal(recorded.status, 200);
  assert.equal(recorded.ended, true);
  assert.equal(recorded.body, null);
});
