#!/usr/bin/env node
import { parseArgs } from 'node:util';
import { isCmsError } from './core/errors.ts';
import { resolveContentPaths } from './core/content-dir.ts';
import { readInstanceConfig } from './core/instance-config.ts';
import { inspectRecipeTree } from './core/recipes.ts';
import { startServer } from './server/server.ts';

const USAGE = `kitchook-cms — local-first content manager for KitchooK! cookbooks

Usage:
  kitchook-cms doctor [options]
  kitchook-cms serve  [options]

Commands:
  doctor    Validate a content directory and report its recipes.
  serve     Start the local content API.

Options:
  --content-dir <path>      Content directory. Falls back to KITCHOOK_CONTENT_DIR,
                            then the working directory.
  --json                    doctor: emit the report as JSON.
  --host <name>             serve: interface to bind (default 127.0.0.1).
  --port <number>           serve: port to bind (default 5178).
  --allowed-origin <origin> serve: permit an extra origin to modify content.
                            Repeatable.
  -h, --help                Show this message.
`;

interface DoctorReport {
  contentDir: string;
  title: string;
  description: string;
  canonicalOrigin: string | null;
  recipes: Array<{ slug: string; validSlug: boolean; hasDocument: boolean; images: string[] }>;
  problems: Array<{ path: string; reason: string }>;
  ok: boolean;
}

function summarize(entry: { hasDocument: boolean; images: string[] }): string {
  const detail = [entry.hasDocument ? 'recipe.md' : 'MISSING recipe.md'];
  if (entry.images.length > 0) {
    detail.push(`${entry.images.length} image${entry.images.length === 1 ? '' : 's'}`);
  }
  return detail.join(', ');
}

async function doctor(options: { contentDir?: string; json: boolean }): Promise<number> {
  const paths = await resolveContentPaths(
    options.contentDir === undefined ? {} : { contentDir: options.contentDir },
  );
  const { config } = await readInstanceConfig(paths);
  const tree = await inspectRecipeTree(paths);

  const ok =
    tree.problems.length === 0 &&
    tree.entries.length > 0 &&
    tree.entries.every((entry) => entry.validSlug && entry.hasDocument);

  const report: DoctorReport = {
    contentDir: paths.root,
    title: config.title,
    description: config.description,
    canonicalOrigin: config.canonicalOrigin ?? null,
    recipes: tree.entries,
    problems: tree.problems,
    ok,
  };

  if (options.json) {
    process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
    return ok ? 0 : 1;
  }

  const lines: string[] = [
    `Content directory: ${report.contentDir}`,
    `Title:             ${report.title}`,
    `Description:       ${report.description}`,
  ];

  if (report.canonicalOrigin !== null) {
    lines.push(`Canonical origin:  ${report.canonicalOrigin}`);
  }

  const invalid = tree.entries.filter((entry) => !entry.validSlug).length;
  lines.push(
    '',
    `Recipes: ${tree.entries.length} (${tree.entries.length - invalid} valid slug${
      tree.entries.length - invalid === 1 ? '' : 's'
    }, ${invalid} invalid)`,
  );

  for (const entry of tree.entries) {
    const status = entry.validSlug && entry.hasDocument ? 'ok  ' : 'warn';
    lines.push(`  ${status}  ${entry.slug.padEnd(32)} ${summarize(entry)}`);
  }

  if (tree.entries.length === 0) {
    lines.push('  (none)');
  }

  if (tree.problems.length > 0) {
    lines.push('', 'Problems:');
    for (const problem of tree.problems) {
      lines.push(`  - ${problem.path}: ${problem.reason}`);
    }
  }

  process.stdout.write(`${lines.join('\n')}\n`);
  return ok ? 0 : 1;
}

const LOOPBACK = new Set(['127.0.0.1', 'localhost', '::1']);

async function serve(options: {
  contentDir?: string;
  host?: string;
  port?: number;
  allowedOrigins: string[];
}): Promise<number> {
  const running = await startServer({
    ...(options.contentDir === undefined ? {} : { contentDir: options.contentDir }),
    ...(options.host === undefined ? {} : { host: options.host }),
    ...(options.port === undefined ? {} : { port: options.port }),
    allowedOrigins: options.allowedOrigins,
  });

  process.stdout.write(
    [
      `KitchooK! CMS serving ${running.contentDir}`,
      `Listening on ${running.origin}`,
      running.interfaceBuilt
        ? 'Interface: built assets found'
        : 'Interface not built yet. Run `npm run build` in web/ and restart to serve it.',
      '',
      'Press Ctrl+C to stop.',
      '',
    ].join('\n'),
  );

  if (!LOOPBACK.has(running.host)) {
    process.stderr.write(
      `warning: bound to ${running.host}, which is not loopback. Anyone who can reach this address can modify ${running.contentDir}.\n`,
    );
  }

  await new Promise<void>((resolve) => {
    const stop = (): void => resolve();
    process.once('SIGINT', stop);
    process.once('SIGTERM', stop);
  });

  await running.close();
  process.stdout.write('Stopped.\n');
  return 0;
}

function parsePort(value: string | undefined): number | undefined {
  if (value === undefined) return undefined;
  const port = Number(value);
  if (!Number.isInteger(port) || port < 0 || port > 65535) {
    throw new Error(`--port must be an integer between 0 and 65535, received "${value}".`);
  }
  return port;
}

async function main(argv: string[]): Promise<number> {
  let parsed;
  try {
    parsed = parseArgs({
      args: argv,
      allowPositionals: true,
      options: {
        'content-dir': { type: 'string' },
        'allowed-origin': { type: 'string', multiple: true },
        host: { type: 'string' },
        port: { type: 'string' },
        json: { type: 'boolean', default: false },
        help: { type: 'boolean', short: 'h', default: false },
      },
    });
  } catch (error) {
    process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n\n${USAGE}`);
    return 2;
  }

  const command = parsed.positionals[0];
  const contentDir = parsed.values['content-dir'];

  if (parsed.values.help === true || command === undefined) {
    process.stdout.write(USAGE);
    return command === undefined && parsed.values.help !== true ? 2 : 0;
  }

  try {
    if (command === 'doctor') {
      return await doctor({
        json: parsed.values.json === true,
        ...(contentDir === undefined ? {} : { contentDir }),
      });
    }

    if (command === 'serve') {
      const port = parsePort(parsed.values.port);
      return await serve({
        allowedOrigins: parsed.values['allowed-origin'] ?? [],
        ...(contentDir === undefined ? {} : { contentDir }),
        ...(parsed.values.host === undefined ? {} : { host: parsed.values.host }),
        ...(port === undefined ? {} : { port }),
      });
    }

    process.stderr.write(`Unknown command "${command}".\n\n${USAGE}`);
    return 2;
  } catch (error) {
    if (isCmsError(error)) {
      process.stderr.write(`error [${error.code}]: ${error.message}\n`);
      return 1;
    }
    throw error;
  }
}

process.exitCode = await main(process.argv.slice(2));
