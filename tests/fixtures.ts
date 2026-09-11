import { mkdir, mkdtemp, realpath, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

export interface ContentFixture {
  root: string;
  recipesDir: string;
  configFile: string;
  writeRecipe(slug: string, text: string, fileName?: string): Promise<string>;
  writeConfig(contents: unknown): Promise<void>;
  symlinkRecipesTo(target: string): Promise<void>;
  cleanup(): Promise<void>;
}

export interface FixtureOptions {
  /** Raw value for `instance.config.json`. Pass a string to write it verbatim. */
  config?: unknown;
  /** Seed recipe directories by slug. */
  recipes?: Record<string, string>;
  /** Set false to omit `recipes/`, to exercise structural validation. */
  withRecipesDir?: boolean;
  /** Set true to omit `instance.config.json`. */
  omitConfig?: boolean;
}

/**
 * Every test runs against a throwaway directory under the OS temp dir, so no
 * test can touch a real cookbook.
 */
export async function createContentDirectory(options: FixtureOptions = {}): Promise<ContentFixture> {
  // The temp directory is realpath-ed immediately: on macOS `/var` is a symlink
  // to `/private/var`, and production always compares against a resolved root.
  const root = await realpath(await mkdtemp(join(tmpdir(), 'kitchook-cms-test-')));
  const recipesDir = join(root, 'recipes');
  const configFile = join(root, 'instance.config.json');

  if (options.withRecipesDir !== false) {
    await mkdir(recipesDir, { recursive: true });
  }

  if (options.omitConfig !== true) {
    const config = options.config ?? {
      title: 'Test Cookbook',
      description: 'A fixture cookbook.',
    };
    await writeFile(
      configFile,
      typeof config === 'string' ? config : `${JSON.stringify(config, null, 2)}\n`,
    );
  }

  for (const [slug, text] of Object.entries(options.recipes ?? {})) {
    const directory = join(recipesDir, slug);
    await mkdir(directory, { recursive: true });
    await writeFile(join(directory, 'recipe.md'), text);
  }

  return {
    root,
    recipesDir,
    configFile,

    async writeRecipe(slug, text, fileName = 'recipe.md') {
      const directory = join(recipesDir, slug);
      await mkdir(directory, { recursive: true });
      const path = join(directory, fileName);
      await writeFile(path, text);
      return path;
    },

    async writeConfig(contents) {
      await writeFile(
        configFile,
        typeof contents === 'string' ? contents : `${JSON.stringify(contents, null, 2)}\n`,
      );
    },

    async symlinkRecipesTo(target) {
      await rm(recipesDir, { recursive: true, force: true });
      await symlink(target, recipesDir, 'dir');
    },

    async cleanup() {
      await rm(root, { recursive: true, force: true });
    },
  };
}
