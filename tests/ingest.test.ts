import assert from 'node:assert/strict';
import childProcess, { type SpawnOptions } from 'node:child_process';
import { EventEmitter, once } from 'node:events';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { PassThrough } from 'node:stream';
import { test, type TestContext } from 'node:test';
import { HttpError } from '../src/server/http.ts';
import { ingestAvailable, runIngest } from '../src/server/ingest.ts';

const secret = 'private-test-api-key';
const check = { action: 'check', apiKey: secret, model: 'test', baseUrl: 'https://example.invalid' };
const extract = { ...check, action: 'extract', data: 'AAAA', extension: '.jpg', allowUpload: true };
const scan = {
  ok: true,
  pages: [{ preview: 'data:image/jpeg;base64,/9j/', transcription: 'Crème' }],
  recipe: {
    title: { value: 'Crème' },
    ingredientGroups: [{ name: null, ingredients: [{ sourceText: 'Sugar' }] }],
    instructions: [{ sourceText: 'Stir.' }], notes: [], warnings: [],
  },
};

class FakeChild extends EventEmitter {
  readonly stdin = new PassThrough();
  readonly stdout = new PassThrough();
  readonly pid = 123;
  exitCode: number | null = null;
  signalCode: string | null = null;
  kills: string[] = [];

  kill(signal: string): boolean {
    this.kills.push(signal);
    return true;
  }

  close(code: number | null): void {
    this.exitCode = code;
    this.signalCode = code === null ? 'SIGKILL' : null;
    this.emit('close', code, this.signalCode);
  }

  async finish(output: string | Buffer, code = 0): Promise<void> {
    const ended = once(this.stdout, 'end');
    this.stdout.end(output);
    await ended;
    this.close(code);
  }
}

function setEnv(t: TestContext, name: string, value: string): void {
  const original = process.env[name];
  process.env[name] = value;
  t.after(() => {
    if (original === undefined) delete process.env[name];
    else process.env[name] = original;
  });
}

function fixture(t: TestContext, throwOnSpawn = false) {
  const cwd = mkdtempSync(join(tmpdir(), 'fake checkout-'));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  const python = join(cwd, '.venv', process.platform === 'win32' ? 'Scripts/python.exe' : 'bin/python');
  mkdirSync(dirname(python), { recursive: true });
  writeFileSync(python, '', { mode: 0o700 });
  setEnv(t, 'KITCHOOK_INGEST_DIR', cwd);
  const calls: Array<{ command: string; args: string[]; options: SpawnOptions; child: FakeChild; temp: string }> = [];
  t.mock.method(childProcess, 'spawn', (command: string, args: string[], options: SpawnOptions) => {
    const child = new FakeChild();
    const temp = options.env?.TMPDIR ?? '';
    calls.push({ command, args, options, child, temp });
    if (throwOnSpawn) throw new Error(secret);
    return child;
  });
  function last() {
    const call = calls.at(-1);
    assert.ok(call);
    return call;
  }
  return { cwd, python, calls, last };
}

function failure(status: number, code: string) {
  return (error: unknown) => {
    assert.ok(error instanceof HttpError);
    assert.equal(error.status, status);
    assert.equal(error.code, code);
    assert.ok(!error.message.includes(secret));
    assert.ok(!error.message.includes('raw diagnostic'));
    if (code === 'VISION_PROBE_FAILED') assert.match(error.message, /No recipe was uploaded/);
    if (code === 'VISION_NO_RECIPE') assert.match(error.message, /excluding covers and blank pages/);
    if (code === 'VISION_MULTIPLE_RECIPES') assert.match(error.message, /different titles.*Split the PDF/i);
    if (code === 'VISION_INCOMPLETE') assert.match(error.message, /title, ingredients, and steps/);
    if (code === 'VISION_EVIDENCE') assert.match(error.message, /transcription/);
    if (code === 'VISION_TRUNCATED') assert.match(error.message, /output limit.*shorter page/i);
    if (code === 'VISION_RECIPE_INVALID') assert.match(error.message, /malformed.*JSON-capable vision model/i);
    assert.equal(error.cause, undefined);
    return true;
  };
}

test('only an explicit absolute checkout with an executable enables ingest', async (t) => {
  const { cwd, python, calls } = fixture(t);
  assert.equal(ingestAvailable(), true);
  setEnv(t, 'KITCHOOK_INGEST_ROOT', cwd);
  delete process.env.KITCHOOK_INGEST_DIR;
  assert.equal(ingestAvailable(), false);
  await assert.rejects(runIngest(check, new AbortController().signal), failure(503, 'INGEST_UNAVAILABLE'));
  process.env.KITCHOOK_INGEST_DIR = '.';
  assert.equal(ingestAvailable(), false);
  process.env.KITCHOOK_INGEST_DIR = cwd;
  if (process.platform !== 'win32') {
    chmodSync(python, 0o600);
    assert.equal(ingestAvailable(), false);
  }
  rmSync(python);
  assert.equal(ingestAvailable(), false);
  mkdirSync(python);
  assert.equal(ingestAvailable(), false);
  assert.equal(calls.length, 0);
});

test('isolated venv; credentials go only to stdin; temp is private and removed after close', async (t) => {
  const { cwd, python, last } = fixture(t);
  for (const key of ['KITCHOOK_INGEST_ROOT', 'OPENAI_API_KEY', 'PYTHONPATH', 'OTHER_SECRET']) {
    setEnv(t, key, secret);
  }
  const controller = new AbortController();
  const result = runIngest(check, controller.signal);
  const { child, command, args, options, temp } = last();
  assert.equal(command, python);
  assert.deepEqual(args, ['-I', '-m', 'kitchook_ingest.cms']);
  assert.equal(options.cwd, cwd);
  assert.deepEqual(options.stdio, ['pipe', 'pipe', 'ignore']);
  assert.ok(!options.shell);
  assert.ok(!JSON.stringify(options).includes(secret));
  assert.equal(options.env?.PATH, process.env.PATH);
  assert.equal(options.env?.SystemRoot, process.env.SystemRoot);
  assert.ok(existsSync(temp));
  assert.notEqual(temp, tmpdir());
  assert.equal(options.env?.TMP, temp);
  assert.equal(options.env?.TEMP, temp);
  assert.deepEqual(JSON.parse(child.stdin.read().toString()), check);
  child.emit('exit', 0, null);
  child.stdout.write('{"ok":');
  await child.finish('true}\n');
  assert.deepEqual(await result, { ok: true });
  assert.equal(existsSync(temp), false);
  controller.abort();
  assert.deepEqual(child.kills, []);
});

test('extract validates and projects the review fields across split UTF-8 chunks', async (t) => {
  const { last } = fixture(t);
  const result = runIngest(extract, new AbortController().signal);
  const bytes = Buffer.from(JSON.stringify({ ...scan, recipe: { ...scan.recipe, debug: 'raw diagnostic' } }));
  const split = bytes.indexOf('è') + 1;
  last().child.stdout.write(bytes.subarray(0, split));
  await last().child.finish(bytes.subarray(split));
  assert.deepEqual(await result, scan);
});

test('extract projects flattened metadata and keeps suggestions separate and review-only', async (t) => {
  const { last } = fixture(t);
  const metadata = {
    description: 'Custard', tags: ['sweet'], categories: ['Desserts'], cuisine: ['French'], meal: ['Dinner'],
    prepMinutes: 0, cookMinutes: 20, totalMinutes: 50, servings: 'Makes 4', difficulty: 'medium',
    sourceName: 'Book', sourceUrl: 'https://example.org/crème', equipment: ['Ramekins'],
    nutrition: ['Protein: 5 g'], coolingTime: '30 minutes',
  };
  const suggestions = { tags: ['baked'], categories: ['Puddings'], difficulty: 'hard' };
  const result = runIngest(extract, new AbortController().signal);
  await last().child.finish(JSON.stringify({ ...scan, recipe: {
    ...scan.recipe,
    metadata: { ...metadata, tags: [' sweet ', ''], status: 'active', evidence: { raw: 'diagnostic' } },
    suggestions: { ...suggestions, equipment: ['Oven'], description: 'Not an allowed suggestion' },
  } }));
  assert.deepEqual(await result, { ...scan, recipe: { ...scan.recipe, metadata, suggestions } });
});

test('extract omits empty fields and objects without removing required empty lists', async (t) => {
  const { last } = fixture(t);
  const result = runIngest(extract, new AbortController().signal);
  await last().child.finish(JSON.stringify({ ...scan, recipe: {
    ...scan.recipe,
    metadata: { description: ' ', sourceUrl: '', tags: [], nutrition: [' '], other: 'ignored' },
    suggestions: { tags: [], categories: [''], debug: 'ignored' },
  } }));
  assert.deepEqual(await result, scan);
});

test('extract treats legacy null metadata as absent while keeping populated fields and zero minutes', async (t) => {
  const { last } = fixture(t);
  const legacy = {
    aliases: [], tags: [], categories: [], cuisine: [], meal: [], prepMinutes: null,
    cookMinutes: null, totalMinutes: null, servings: null, difficulty: null,
  };
  for (const [metadata, expected] of [
    [null, scan.recipe],
    [legacy, scan.recipe],
    [{ ...legacy, prepMinutes: 0, tags: ['sweet'] }, { ...scan.recipe, metadata: { prepMinutes: 0, tags: ['sweet'] } }],
  ] as const) {
    const result = runIngest(extract, new AbortController().signal);
    await last().child.finish(JSON.stringify({ ...scan, recipe: { ...scan.recipe, metadata } }));
    assert.deepEqual(await result, { ...scan, recipe: expected });
  }
});

test('extract rejects malformed, unsafe and credential-bearing metadata or suggestions', async (t) => {
  const { last } = fixture(t);
  for (const fields of [
    { metadata: [] }, { metadata: { tags: [null] } }, { metadata: { description: { value: 'Custard' } } },
    { metadata: { prepMinutes: '5' } }, { metadata: { equipment: [42] } },
    { metadata: { sourceUrl: 'javascript:alert(1)' } }, { metadata: { sourceUrl: 'https://a:b@example.org' } },
    { metadata: { nutrition: ['Salt\n## Other'] } }, { metadata: { sourceName: secret } },
    { suggestions: [] }, { suggestions: { difficulty: 'expert' } }, { suggestions: { tags: 'baked' } },
    { suggestions: { categories: [secret] } },
  ]) {
    const result = assert.rejects(runIngest(extract, new AbortController().signal), failure(502, 'INGEST_INVALID_RESPONSE'));
    await last().child.finish(JSON.stringify({ ...scan, recipe: { ...scan.recipe, ...fields } }));
    await result;
  }
});

test('rejects partial, malformed, mismatched, and credential-bearing results', async (t) => {
  const { last } = fixture(t);
  const cases: Array<[typeof check, string | Buffer, number]> = [
    [check, '', 0], [check, '{"ok":', 0], [check, '{"ok":true}{}', 0], [check, '[]', 0],
    [check, '{"ok":true}', 1], [check, '{"ok":false,"error":{"code":"VISION_ERROR","message":""}}', 0],
    [check, JSON.stringify(scan), 0], [extract, '{"ok":true}', 0],
    [extract, JSON.stringify({ ...scan, recipe: {} }), 0],
    [extract, JSON.stringify({ ...scan, pages: [{ preview: 'https://example.invalid', transcription: '' }] }), 0],
    [extract, JSON.stringify(scan).replace('Crème', 'private-test-api-\\u006bey'), 0],
    [extract, Buffer.from(JSON.stringify(scan).replace('Crème', '\xff'), 'latin1'), 0],
  ];
  for (const [payload, data, status] of cases) {
    const result = assert.rejects(runIngest(payload, new AbortController().signal), failure(502, 'INGEST_INVALID_RESPONSE'));
    await last().child.finish(data, status);
    await result;
  }
});

test('only known bridge errors have specific messages; diagnostics never pass through', async (t) => {
  const { last } = fixture(t);
  const codes: Array<[string, number, number]> = [
    ['UNSAFE_INPUT', 10, 422], ['UNSUPPORTED_INPUT', 11, 415], ['MALFORMED_INPUT', 12, 422],
    ['LIMIT_EXCEEDED', 13, 413], ['PROCESSING_TIMEOUT', 14, 504], ['CONFIGURATION_ERROR', 20, 503],
    ['ARTIFACT_CORRUPTION', 21, 502], ['VISION_ERROR', 22, 502], ['VISION_PROBE_FAILED', 22, 502],
    ['VISION_NO_RECIPE', 22, 502], ['VISION_MULTIPLE_RECIPES', 22, 502], ['VISION_INCOMPLETE', 22, 502],
    ['VISION_EVIDENCE', 22, 502], ['VISION_TRUNCATED', 22, 502], ['VISION_RECIPE_INVALID', 22, 502],
    [secret, 70, 502],
  ];
  for (const [code, exit, status] of codes) {
    const expected = failure(status, code === secret ? 'INGEST_FAILED' : code);
    const result = assert.rejects(runIngest(check, new AbortController().signal), expected);
    await last().child.finish(JSON.stringify({ ok: false, error: { code, message: `raw diagnostic ${secret}` } }), exit);
    await result;
  }
});

test('abort kills once, retains the slot through close, and cleans nested files', async (t) => {
  const { calls, last } = fixture(t);
  const cancel = failure(499, 'INGEST_CANCELLED');
  await assert.rejects(runIngest(check, AbortSignal.abort(secret)), cancel);
  assert.equal(calls.length, 0);
  const controller = new AbortController();
  const result = assert.rejects(runIngest(check, controller.signal), cancel);
  const { child, temp } = last();
  mkdirSync(join(temp, 'nested'));
  writeFileSync(join(temp, 'nested', 'scratch'), 'page');
  controller.abort(new Error(secret));
  child.stdin.emit('error', new Error(secret));
  assert.deepEqual(child.kills, ['SIGKILL']);
  await assert.rejects(runIngest(check, new AbortController().signal), failure(409, 'INGEST_BUSY'));
  assert.equal(calls.length, 1);
  assert.ok(existsSync(temp));
  child.close(null);
  await result;
  assert.equal(existsSync(temp), false);
  const next = runIngest(check, new AbortController().signal);
  assert.notEqual(last().temp, temp);
  await last().child.finish('{"ok":true}');
  await next;
});

test('times out at five minutes and cleans up after termination', async (t) => {
  const { last } = fixture(t);
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const result = assert.rejects(runIngest(check, new AbortController().signal), failure(504, 'INGEST_TIMEOUT'));
  const { child, temp } = last();
  t.mock.timers.tick(299_999);
  assert.deepEqual(child.kills, []);
  t.mock.timers.tick(1);
  assert.deepEqual(child.kills, ['SIGKILL']);
  child.close(null);
  await result;
  assert.equal(existsSync(temp), false);
});

test('the first byte beyond 48 MiB terminates the child', async (t) => {
  const { last } = fixture(t);
  const result = assert.rejects(runIngest(check, new AbortController().signal), failure(502, 'INGEST_OUTPUT_TOO_LARGE'));
  const { child } = last();
  const chunk = Buffer.alloc(1024 * 1024);
  for (let i = 0; i < 48; i++) child.stdout.write(chunk);
  assert.deepEqual(child.kills, []);
  child.stdout.write('x');
  assert.deepEqual(child.kills, ['SIGKILL']);
  child.close(null);
  await result;
});

test('synchronous spawn errors are sanitized and leave no scratch directory', async (t) => {
  const { last } = fixture(t, true);
  await assert.rejects(runIngest(check, new AbortController().signal), failure(503, 'INGEST_UNAVAILABLE'));
  assert.equal(existsSync(last().temp), false);
});

test('spawn, pipe, and abnormal close errors are sanitized', async (t) => {
  const { last } = fixture(t);
  for (const problem of ['spawn', 'stdin', 'stdout', 'signal', 'truncated'] as const) {
    const expected = problem === 'spawn' ? failure(503, 'INGEST_UNAVAILABLE') : failure(502, 'INGEST_INVALID_RESPONSE');
    const result = assert.rejects(runIngest(check, new AbortController().signal), expected);
    const { child, temp } = last();
    if (problem === 'spawn') child.emit('error', new Error(secret));
    if (problem === 'stdout' || problem === 'stdin') child[problem].emit('error', new Error(secret));
    if (problem === 'truncated') child.stdout.write('{"ok":true}');
    child.close(problem === 'truncated' ? 0 : null);
    await result;
    assert.equal(existsSync(temp), false);
  }
});
