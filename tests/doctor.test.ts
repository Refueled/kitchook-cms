import assert from 'node:assert/strict';
import test from 'node:test';
import { execFile } from 'node:child_process';
import { mkdir, rm, symlink, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { promisify } from 'node:util';
import { resolveContentPaths } from '../src/core/content-dir.ts';
import { runDoctor, type DoctorReport } from '../src/core/doctor.ts';
import { createContentDirectory } from './fixtures.ts';

const execFileAsync = promisify(execFile);
const CLI_PATH = resolve(import.meta.dirname, '..', 'src', 'cli.ts');

const VALID_RECIPE = '---\ntitle: Garlic Butter Pasta\n---\n\n## Ingredients\n\n- pasta\n';
const WITH_IMAGE_RECIPE = (image: string) =>
  `---\ntitle: Photo Recipe\nimage: ${JSON.stringify(image)}\n---\n\n## Ingredients\n\n- pasta\n`;

interface CliResult {
  code: number;
  stdout: string;
  stderr: string;
}

async function runCli(args: string[]): Promise<CliResult> {
  try {
    const { stdout, stderr } = await execFileAsync(process.execPath, [CLI_PATH, ...args]);
    return { code: 0, stdout, stderr };
  } catch (error) {
    const failed = error as { code?: number; stdout?: string; stderr?: string };
    if (typeof failed.code === 'number') {
      return {
        code: failed.code,
        stdout: failed.stdout ?? '',
        stderr: failed.stderr ?? '',
      };
    }
    throw error;
  }
}

test('a valid collection passes doctor in core and CLI output', async (t) => {
  const fixture = await createContentDirectory({
    recipes: {
      'garlic-butter-pasta': VALID_RECIPE,
      'photo-recipe': WITH_IMAGE_RECIPE('hero.jpg'),
    },
  });
  t.after(() => fixture.cleanup());
  await fixture.writeRecipe('photo-recipe', 'binary', 'hero.jpg');
  await writeFile(join(fixture.recipesDir, 'README.md'), '# Recipes\n');

  const paths = await resolveContentPaths({ contentDir: fixture.root });
  const report = await runDoctor(paths);

  assert.equal(report.ok, true);
  assert.deepEqual(report.problems, []);
  assert.equal(report.recipes.length, 2);
  for (const entry of report.recipes) {
    assert.equal(entry.frontmatterError, null);
    assert.equal(entry.imageError, null);
  }

  const textResult = await runCli(['doctor', '--content-dir', fixture.root]);
  assert.equal(textResult.code, 0);
  assert.equal(textResult.stderr, '');
  assert.match(textResult.stdout, /ok {4}garlic-butter-pasta +recipe\.md/);
  assert.match(textResult.stdout, /ok {4}photo-recipe +recipe\.md, 1 image/);
  assert.doesNotMatch(textResult.stdout, /Problems:/);

  const jsonResult = await runCli(['doctor', '--content-dir', fixture.root, '--json']);
  assert.equal(jsonResult.code, 0);
  const parsed = JSON.parse(jsonResult.stdout) as DoctorReport;
  assert.deepEqual(
    Object.keys(parsed).sort(),
    ['canonicalOrigin', 'contentDir', 'description', 'ok', 'problems', 'recipes', 'title'],
  );
  assert.equal(parsed.ok, true);
  assert.equal(parsed.contentDir, fixture.root);
  assert.equal(parsed.title, 'Test Cookbook');
  assert.equal(parsed.canonicalOrigin, null);
});

test('doctor reports and fails on invalid recipe frontmatter', async (t) => {
  const fixture = await createContentDirectory({
    recipes: {
      'good-recipe': VALID_RECIPE,
      'no-frontmatter': '## Ingredients\n\n- flour\n',
      'unclosed-frontmatter': '---\ntitle: Unclosed\n\n## Ingredients\n',
      'bad-yaml': '---\ntitle: [unclosed\n---\n',
      'unknown-field': '---\ntitle: Extra\nsurprise: true\n---\n',
      'blank-image': '---\ntitle: Blank Image\nimage: "   "\n---\n',
    },
  });
  t.after(() => fixture.cleanup());

  const jsonResult = await runCli(['doctor', '--content-dir', fixture.root, '--json']);
  assert.equal(jsonResult.code, 1);

  const report = JSON.parse(jsonResult.stdout) as DoctorReport;
  assert.equal(report.ok, false);
  assert.equal(report.problems.length, 5);

  for (const slug of [
    'no-frontmatter',
    'unclosed-frontmatter',
    'bad-yaml',
    'unknown-field',
    'blank-image',
  ]) {
    const entry = report.recipes.find((recipe) => recipe.slug === slug);
    assert.ok(entry);
    assert.ok(entry.frontmatterError);
    assert.equal(entry.imageError, null);
    assert.ok(
      report.problems.some(
        (problem) =>
          problem.path === join(fixture.recipesDir, slug, 'recipe.md') &&
          problem.reason.startsWith('Invalid frontmatter: '),
      ),
    );
  }

  const textResult = await runCli(['doctor', '--content-dir', fixture.root]);
  assert.equal(textResult.code, 1);
  assert.match(textResult.stdout, /ok {4}good-recipe +recipe\.md/);
  assert.match(textResult.stdout, /warn {2}bad-yaml +recipe\.md, INVALID frontmatter/);
  assert.match(textResult.stdout, /Problems:/);
});

test('doctor reports and fails on missing referenced images including casing mismatches', async (t) => {
  const fixture = await createContentDirectory({
    recipes: {
      'missing-image': WITH_IMAGE_RECIPE('hero.jpg'),
      'wrong-case': WITH_IMAGE_RECIPE('HERO.JPG'),
    },
  });
  t.after(() => fixture.cleanup());
  await fixture.writeRecipe('wrong-case', 'binary', 'hero.jpg');

  const jsonResult = await runCli(['doctor', '--content-dir', fixture.root, '--json']);
  assert.equal(jsonResult.code, 1);

  const report = JSON.parse(jsonResult.stdout) as DoctorReport;
  assert.equal(report.ok, false);

  const missing = report.recipes.find((recipe) => recipe.slug === 'missing-image');
  assert.ok(missing?.imageError);
  assert.match(missing.imageError, /is missing/);

  const wrongCase = report.recipes.find((recipe) => recipe.slug === 'wrong-case');
  assert.ok(wrongCase?.imageError);
  assert.match(wrongCase.imageError, /is missing/);

  assert.equal(report.problems.length, 2);

  const textResult = await runCli(['doctor', '--content-dir', fixture.root]);
  assert.equal(textResult.code, 1);
  assert.match(textResult.stdout, /warn {2}missing-image +recipe\.md, MISSING image/);
  assert.match(textResult.stdout, /warn {2}wrong-case +recipe\.md, 1 image, MISSING image/);
});

test('doctor reports and fails on unsafe or invalid referenced image names', async (t) => {
  const cases: Record<string, string> = {
    'traversal': '../escape.jpg',
    'absolute': '/etc/passwd.jpg',
    'nested': 'images/hero.jpg',
    'dot-relative': './hero.jpg',
    'hidden': '.hidden.jpg',
    'svg': 'hero.svg',
    'spaces': 'my photo.jpg',
  };

  const recipes = Object.fromEntries(
    Object.entries(cases).map(([slug, image]) => [slug, WITH_IMAGE_RECIPE(image)]),
  );
  const fixture = await createContentDirectory({ recipes });
  t.after(() => fixture.cleanup());

  const jsonResult = await runCli(['doctor', '--content-dir', fixture.root, '--json']);
  assert.equal(jsonResult.code, 1);

  const report = JSON.parse(jsonResult.stdout) as DoctorReport;
  assert.equal(report.ok, false);
  assert.equal(report.problems.length, Object.keys(cases).length);

  for (const [slug, image] of Object.entries(cases)) {
    const entry = report.recipes.find((recipe) => recipe.slug === slug);
    assert.ok(entry?.imageError);
    assert.ok(
      report.problems.some(
        (problem) =>
          problem.path === join(fixture.recipesDir, slug, 'recipe.md') &&
          problem.reason.includes(`Unsafe image reference "${image}"`),
      ),
    );
  }

  const textResult = await runCli(['doctor', '--content-dir', fixture.root]);
  assert.equal(textResult.code, 1);
  assert.match(textResult.stdout, /warn {2}traversal +recipe\.md, UNSAFE image/);
});

test('doctor reports and fails on symlinked and non-file referenced images', async (t) => {
  const fixture = await createContentDirectory({
    recipes: {
      'source-recipe': VALID_RECIPE,
      'outside-link': WITH_IMAGE_RECIPE('hero.jpg'),
      'inside-link': WITH_IMAGE_RECIPE('hero.jpg'),
      'dir-as-image': WITH_IMAGE_RECIPE('hero.jpg'),
    },
  });
  t.after(() => fixture.cleanup());

  const outside = await createContentDirectory();
  t.after(() => outside.cleanup());

  const outsideImage = join(outside.root, 'outside.jpg');
  await writeFile(outsideImage, 'binary');
  const insideImage = await fixture.writeRecipe('source-recipe', 'binary', 'shared.jpg');

  await symlink(outsideImage, join(fixture.recipesDir, 'outside-link', 'hero.jpg'));
  await symlink(insideImage, join(fixture.recipesDir, 'inside-link', 'hero.jpg'));
  await mkdir(join(fixture.recipesDir, 'dir-as-image', 'hero.jpg'));

  const paths = await resolveContentPaths({ contentDir: fixture.root });
  const report = await runDoctor(paths);

  assert.equal(report.ok, false);
  assert.equal(report.problems.length, 3);

  const outsideEntry = report.recipes.find((recipe) => recipe.slug === 'outside-link');
  assert.match(outsideEntry?.imageError ?? '', /outside the content directory/);

  const insideEntry = report.recipes.find((recipe) => recipe.slug === 'inside-link');
  assert.match(insideEntry?.imageError ?? '', /symbolic link/);

  const dirEntry = report.recipes.find((recipe) => recipe.slug === 'dir-as-image');
  assert.match(dirEntry?.imageError ?? '', /not a regular file/);

  const textResult = await runCli(['doctor', '--content-dir', fixture.root]);
  assert.equal(textResult.code, 1);
  assert.match(textResult.stdout, /warn {2}outside-link +recipe\.md, UNSAFE image/);
  assert.match(textResult.stdout, /warn {2}inside-link +recipe\.md, UNSAFE image/);
  assert.match(textResult.stdout, /warn {2}dir-as-image +recipe\.md, INVALID image/);
});

test('doctor inspects invalid slug directories without throwing', async (t) => {
  const fixture = await createContentDirectory({
    recipes: {
      'Bad-Slug': WITH_IMAGE_RECIPE('missing.jpg'),
      'Another-Bad': '---\ntitle: Broken\nnope: true\n---\n',
    },
  });
  t.after(() => fixture.cleanup());

  const paths = await resolveContentPaths({ contentDir: fixture.root });
  const report = await runDoctor(paths);

  assert.equal(report.ok, false);
  assert.equal(report.recipes.length, 2);
  assert.equal(report.problems.length, 2);
  assert.ok(report.recipes.every((entry) => entry.validSlug === false));
});

test('doctor preserves existing failure conditions for empty, stray, and incomplete collections', async (t) => {
  const empty = await createContentDirectory();
  t.after(() => empty.cleanup());
  const emptyResult = await runCli(['doctor', '--content-dir', empty.root, '--json']);
  assert.equal(emptyResult.code, 1);
  assert.equal((JSON.parse(emptyResult.stdout) as DoctorReport).ok, false);

  const messy = await createContentDirectory({
    recipes: {
      'valid-recipe': VALID_RECIPE,
      'missing-doc': '',
    },
  });
  t.after(() => messy.cleanup());
  await rm(join(messy.recipesDir, 'missing-doc', 'recipe.md'));
  await writeFile(join(messy.recipesDir, 'stray.txt'), 'stray\n');
  await symlink(join(messy.recipesDir, 'valid-recipe'), join(messy.recipesDir, 'linked'), 'dir');

  const messyResult = await runCli(['doctor', '--content-dir', messy.root, '--json']);
  assert.equal(messyResult.code, 1);
  const messyReport = JSON.parse(messyResult.stdout) as DoctorReport;
  assert.equal(messyReport.ok, false);
  assert.equal(messyReport.problems.length, 2);
  assert.equal(messyReport.recipes.find((entry) => entry.slug === 'missing-doc')?.hasDocument, false);
});
