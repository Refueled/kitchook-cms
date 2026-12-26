# KitchooK! CMS

A local-first content manager for [KitchooK!](https://kitchook.com) cookbooks.

Point it at a content directory you already have on disk — the same directory a KitchooK! build reads — and edit recipes there. There is no server to deploy, no database, and no account. The Markdown files stay canonical; the manager is a tool over them, not a replacement for them.

## Status

Early, but usable. The repository contains the **write-safety layer**, a `doctor` command, the **local HTTP API**, and an editing interface with a recipe list, a structured **frontmatter editor**, and a structured **body editor** for ingredients and instructions.

## The safety model

A recipe collection is the source of truth, and a bug in a content manager can destroy work. The core is built so the dangerous operations are the ones hardest to get wrong.

- **Restricted write surface.** The manager refuses to write anywhere except `recipes/**`, `instance.config.json`, and its own `.kitchook-cms/` state directory. An allowlist, enforced before any filesystem call.
- **Two containment checks.** A lexical check rejects traversal in a slug or file name. A physical check resolves the closest existing ancestor and confirms it is really inside the content directory, so a symbolic link inside `recipes/` cannot be used to escape. The manager also refuses to write through a symbolic link at the target.
- **Atomic writes.** Content is written to a sibling temporary file, flushed, and renamed over the target. A reader sees the old contents or the complete new contents, never a half-written `recipe.md`.
- **Optimistic concurrency.** Every read returns a content-hash entity tag. A write must present the tag it loaded; if the file changed — including being edited in another editor — the save is rejected rather than silently clobbering. Passing `null` asserts "this must not exist yet", which is how a create is expressed.
- **Soft delete.** Deleting a recipe moves its whole directory to `.kitchook-cms/trash/<slug>-<timestamp>` instead of removing it. Git remains the real safety net; this covers work that was never committed.
- **Validated configuration.** `instance.config.json` is re-validated against the published contract before every write, so the manager cannot commit a configuration a build would reject.

Ordinary editing and `doctor` stay local. The optional [scan importer](#import-a-scan) contacts a vision provider only when explicitly requested.

## What this is, and what it is not

A separate, optional add-on for a KitchooK! cookbook. It reads, writes, and deletes
recipes in a content directory you already have. It is not part of the generator
and the generator does not know it exists.

That independence is structural, not a convention:

- The generator's dependencies do not mention this project. Its source contains no
  reference to it beyond a comment describing the shared contract.
- The dependency only points one way. This project depends on the published
  [`@kitchook/recipe-schema`](https://www.npmjs.com/package/@kitchook/recipe-schema)
  package, the same contract the generator enforces, and never on generator code.
  That is why it can produce valid recipes without sharing a line of
  implementation: it validates against the same published schema the build uses.
- A cookbook that has never seen this tool builds normally, and one that has
  leftover manager state builds identically because the generator ignores it.

So: install either one alone, in any order. Delete this project and your cookbook
is untouched. Nothing here is required to build or serve a cookbook.

The only thing this tool leaves inside a cookbook is `.kitchook-cms/`, and only
when a recipe is deleted, because that is where the trash lives. Removing that
directory by hand costs nothing but the ability to undo a deletion.

## Installing

There is no npm package. Clone it, like the generator:

```sh
git clone https://github.com/Refueled/kitchook-cms.git
cd kitchook-cms
npm run setup
```

`setup` installs the server and interface dependencies with lifecycle scripts
disabled, then builds the interface, so the server has something to serve.

Then point it at a cookbook:

```sh
npm run cms -- serve --content-dir ../my-cookbook
```

Open the address it prints. It also works without arguments if you run it from
inside the cookbook, or with `KITCHOOK_CONTENT_DIR` set.

To check a cookbook without starting anything:

```sh
npm run cms -- doctor --content-dir ../my-cookbook
```

## Import a scan

Optional: install the companion `kitchook-ingest` checkout with the CMS bridge, Python 3.12 and `uv`. The CMS does not download Python or discover code inside a cookbook. Use a trusted checkout: its Python interpreter executes with your permissions.

From `kitchook-cms` with the projects side by side:

```sh
(cd ../kitchook-ingest && uv sync --locked)
export KITCHOOK_INGEST_DIR="$(cd ../kitchook-ingest && pwd)"
npm run ui:build
npm run cms -- serve --content-dir ../my-cookbook
```

PowerShell:

```powershell
uv sync --locked --project ../kitchook-ingest
$env:KITCHOOK_INGEST_DIR = (Resolve-Path ../kitchook-ingest).Path
npm run ui:build
npm run cms -- serve --content-dir ../my-cookbook
```

1. Open the local CMS on `127.0.0.1`, choose **Import scan**, and drop a JPEG, PNG, TIFF or PDF (one complete recipe, up to 16 MiB). Multiple pages in a single file are supported.
2. Enter a trusted API base including its version prefix (for example `https://api.openai.com/v1`), a vision model ID and a bearer key. The endpoint must accept OpenAI-compatible `/chat/completions` requests with PNG data URLs. HTTPS is required except on numeric loopback addresses. **Test vision** uses a generated image only.
3. Confirm upload and choose **Extract recipe**. A fresh image-reading challenge must pass before any page is sent. Budget for one check plus one request per page. The provider can see all visible content and may retain it. Cancellation cannot recall sent pages or reverse charges.
4. Compare the draft with each original page, not just the model's transcription. Check fractions, duplicated ingredients, temperatures, servings and times. Review the description, attribution and HTTP(S) source URL. Printed values are editable; suggested tags, categories and difficulty are **not** added unless you accept them. Missing information can be filled in manually.
5. Verify the result and choose **Create draft**. Existing slugs cannot be overwritten. The normal editor opens the new recipe; publishing is a separate decision. Equipment and nutrition become Markdown sections, and cooling time goes in Notes. The original scan is not used as a cover image.

For PDFs with selectable text, the companion can compare a limited set of quantities and metadata locally and flag discrepancies. It does not send embedded text to the provider or use it to overwrite the draft. Scanned PDFs may have no usable text layer. Always check the rendered pages, even when there are no warnings.

The key is entered per dialog, not persisted in CMS settings or passed on a command line. Only the base and model are remembered in the current tab's memory. The local bridge uses a temporary workspace, not your cookbook. No scan, key, transcript or provider response is attached to the saved Markdown. Keep your own originals; use the ingest CLI instead if you need persistent provenance records. The importer runs one job at a time with a five-minute timeout and does not block ordinary saves.

## Requirements

Use Node.js 26 LTS (the version selected by `.nvmrc`) and npm 9.6.5 or newer. Node.js 22.12 or newer is supported.

For development:

```sh
npm ci --ignore-scripts
npm --prefix web ci --ignore-scripts
npm test
npm run check
npm run ui:check
```

### How the tests are split

Three suites, because they need different machinery:

| Suite | Runner | Why |
| --- | --- | --- |
| `src/` and `tests/` | `node:test` | No transform needed; the sources run directly under Node's type stripping. |
| `web/tests/` | `node:test` | Pure interface logic in `.ts`, so it needs no DOM. |
| `web/tests/components/` | Vitest + jsdom | JSX is not type syntax, so component tests need a real transform. |

The split exists to keep the transform out of everything that does not need it. Only component tests pay for it, and they live in their own directory so neither runner picks up the other's files.

Where a decision can be expressed as a pure function, it is, and it is tested with `node:test`: the save plan, the editing-mode switch, and the minimal form patch all work that way. Rendering and event wiring are covered by the component suite.

## Selecting a content directory

Resolution matches the generator exactly, so one variable points both tools at the same collection:

1. `--content-dir <path>`
2. `KITCHOOK_CONTENT_DIR`
3. the working directory

The path is resolved to its real location, so every containment check compares against a root with no symbolic links in it.

## Using it

Inspect a collection:

```sh
npm run cms -- doctor --content-dir ../my-cookbook
```

```
Content directory: /Users/you/cookbook
Title:             KitchooK!
Description:       A fast, static cookbook of practical recipes kept in Markdown.

Recipes: 5 (5 valid slugs, 0 invalid)
  ok    chicken-tikka-masala             recipe.md, 1 image
  ok    chocolate-chip-cookies           recipe.md
```

`doctor` reports the instance configuration, every recipe directory, and anything the manager refuses to interpret — a stray file directly in `recipes/`, a symbolic link, a directory whose name is not a valid slug, or a missing `recipe.md`. It also validates frontmatter (including HTTP/HTTPS source links) and checks that referenced images are regular, unlinked files with matching names and casing. JSON recipe entries include `frontmatterError` and `imageError`. It exits non-zero when the collection has problems, so it can gate automation. Add `--json` for machine-readable output.

## HTTP API

`serve` exposes the same core over a local HTTP API:

```sh
npm run cms -- serve --content-dir ../my-cookbook
# KitchooK! CMS serving /Users/you/cookbook
# Listening on http://127.0.0.1:5178
```

| Method | Path | Purpose |
| --- | --- | --- |
| `GET` | `/api/health` | Content directory and cookbook title. |
| `GET` | `/api/config` | Instance configuration. |
| `GET` | `/api/ingest` | Check local importer availability, without contacting a provider. |
| `POST` | `/api/ingest` | Test vision or extract pages with explicit upload permission; never writes a recipe. |
| `POST` | `/api/ingest/draft` | Create a new, reviewed draft from literal recipe fields. |
| `PUT` | `/api/config` | Replace the instance configuration. |
| `GET` | `/api/recipes` | Recipe tree plus anything the manager refuses to interpret. |
| `POST` | `/api/recipes` | Create a recipe from a slug, with an optional `text` and `status`. |
| `GET` | `/api/recipes/:slug` | Recipe Markdown, parsed frontmatter, body sections, and image names. |
| `PUT` | `/api/recipes/:slug` | Replace a recipe's Markdown wholesale; validated before writing. |
| `PATCH` | `/api/recipes/:slug` | Apply `{ "fields": {...}, "sections": {...} }` in one write. Both maps are required; either can be empty. |
| `PUT` | `/api/recipes/:slug/frontmatter` | Patch named frontmatter fields. |
| `PUT` | `/api/recipes/:slug/body` | Patch body sections, keyed by section index. |
| `POST` | `/api/recipes/:slug/rename` | Rename the recipe slug, which changes its published URL. |
| `DELETE` | `/api/recipes/:slug` | Move a recipe to the manager trash. |
| `POST` | `/api/recipes/:slug/images?name=<file>` | Upload an image; the raw bytes are the body. |
| `GET` | `/api/recipes/:slug/images/:name` | Serve an image. |
| `DELETE` | `/api/recipes/:slug/images/:name` | Permanently delete an unreferenced image. |
| `GET` | `/api/trash` | List soft-deleted recipes. |
| `DELETE` | `/api/trash` | Permanently delete everything in the trash. |
| `DELETE` | `/api/trash/:name` | Permanently delete one trashed recipe. |
| `POST` | `/api/trash/:name/restore` | Move a trashed recipe back, optionally under a different slug. |

### Concurrency

Recipe and configuration reads return an `ETag`. Send a precondition when editing:

- `If-Match: <etag>` updates only if the file still matches what was read.
- `If-None-Match: *` creates only if the target does not exist.

Recipe and configuration updates without a precondition return `428 Precondition Required`. A stale `If-Match` returns `412 Precondition Failed` and leaves the file untouched. The editor also sends `If-Match` when moving a recipe to trash; this header remains optional for older delete clients.

One running CMS server serializes writes, so two tabs submitting changes against the same version cannot both replace it. This is not a filesystem lock across independent servers or external tools. Run one server per cookbook.

Every write is validated before it reaches disk. A frontmatter patch is checked
against the contract after the patch is applied, a body patch is checked for the
section's shape, and a whole-document write must parse and satisfy the contract.
The form submits both maps together: if a section is invalid, no frontmatter changes are written either. Use `doctor` and a cookbook build to check references and assets.

### Request security

The server can rewrite recipe files, so it does not rely on being "localhost only":

- It binds to `127.0.0.1` by default. Binding anywhere else prints a warning.
- The `Host` header must be a known local name, which blocks DNS rebinding — otherwise a hostile domain resolving to `127.0.0.1` would be treated as same-origin and could read the whole collection.
- Mutating requests must send `X-Kitchook-CMS: 1`. A cross-site form cannot set custom headers, so this alone blocks form-based writes.
- An `Origin`, when present, must be explicitly allowed. Pass `--allowed-origin http://localhost:5173` to admit a separate development frontend.

New recipes are created as `status: draft` so a half-written recipe never reaches a
build. Pass an explicit `status` to override that.

## The interface

`web/` is an independent React and Vite package that talks to the local API. It uses the published [`@kitchook/brand`](https://www.npmjs.com/package/@kitchook/brand) package for self-hosted fonts and focus behaviour. The recipe studio preview layers its own colors, typography and control sizing over the package defaults.

### Developing

Run the API and the interface as two processes:

```sh
# terminal 1 — the API
npm run cms -- serve --content-dir ../my-cookbook

# terminal 2 — the interface with hot reload
npm --prefix web ci --ignore-scripts
npm run ui:dev
```

Open the address Vite prints. Vite proxies `/api` to the API server and rewrites the `Host` header, so no CORS configuration is needed and `--allowed-origin` stays an escape hatch rather than a requirement.

### Running the built interface

```sh
npm run ui:build
npm run cms -- serve --content-dir ../my-cookbook
```

The server serves the built assets at the same origin as the API and falls back to the shell so a reload on any route works. Fingerprinted assets under `/assets/` are cached forever; the shell is not.

### What it does

- Edits the cookbook title, description and optional canonical origin from **Settings** without leaving the current recipe.
- Lists recipes with search and a status filter, surfacing anything the manager will not interpret (a stray file in `recipes/`, a symbolic link, an invalid slug, a missing or invalid `recipe.md`).
- Edits every frontmatter field through structured controls: title, description, status, difficulty, favourite, servings, the three minute fields, tags, categories, cuisine, meal, aliases, image, source, and the two dates.
- Edits the recipe body as structure rather than prose: ingredient groups and items, instruction groups and steps, and notes or variations as lists. Items can be added, removed, and reordered.
- Creates recipes from a slug, scaffolded with the conventional sections and left as a draft.
- Uploads and selects images, and warns when the referenced image does not exist.
- Deletes an unreferenced image, refusing when the recipe's `image` field names it because a missing referenced file fails the build.
- Renames a recipe's slug, behind a confirmation that names the URL change. The destination must be free, so a rename never overwrites another recipe.
- Repairs a recipe whose frontmatter does not parse: the block and the error are shown, and the document is editable in place. The whole file is shown so a missing or malformed delimiter can be fixed too.
- Edits any recipe as raw Markdown, not only a broken one. Switching modes is deliberate: unsaved changes in the other mode are discarded after a confirmation, because neither editor can represent the other's work-in-progress. Raw mode exists for what structure cannot express, such as a comment in the frontmatter block.
- Soft-deletes recipes to a trash, which can be inspected, restored, emptied entry by entry, or emptied entirely. A restore returns the recipe to its recorded slug, or to a different one when the original has since been taken.

### How the body is understood

The generator treats Markdown as canonical and reads only ingredients from it, so everything else in the body is prose the author owns. The editor therefore recognises section shapes and refuses to guess at anything else:

| Section | Treated as |
| --- | --- |
| A level-two heading ending in `Ingredients` | Bullet groups, with optional `###` group headings |
| `Instructions`, `Directions`, `Method`, `Steps` | Numbered groups, with optional `###` group headings and numbering restarting per group |
| `Notes`, `Variations` | A bullet list |
| Anything else | Raw Markdown, edited verbatim |

A section is only offered as structure when every line matches that shape. A heading that looks like ingredients but holds prose, or a list with indented nesting, falls back to raw Markdown and is labelled as such in the interface. This is why `Optional Ingredients` in a real cookbook — which the generator does read for search — is never silently turned into a bullet list.

### Edit history and limitations

- Renaming has no companion for existing links. Recipe aliases feed search only, so nothing in the content preserves a link to a previous URL.
- **Undo** and **Redo** cover the last 50 unsaved form edits, including item removal and reordering. Loading, reverting, switching modes or saving starts a new history. Plain text uses the browser's undo controls. Disk operations such as image deletion and previous saves are not in this history; use trash for deleted recipes and Git for saved versions.

### Why the diffs stay small

Frontmatter saves send a **patch of only the fields that changed**, and the server applies it through the YAML document API rather than re-serializing a plain object. Untouched keys keep their original quoting, indentation, order, and comments; new keys are appended.

Body saves work the same way at section granularity: only sections whose content changed are re-rendered, and every other section is written from its original text. A cross-reference of the body is never reformatted as a side effect of editing one list.

Two YAML defaults would otherwise churn every file: folding long values at 80 columns, and appending a trailing newline. Both are disabled, which makes re-rendering unmodified source byte-identical. A save that changes one field changes exactly one line, and a save that changes nothing does not rewrite the file at all.

If another editor saved first, the form retries once only when the fields you edited are unchanged and, for section edits, the body is unchanged. A changed body can move section indexes. For overlapping edits or a stale plain-text save, copy your edits, **Revert** to load the latest file, then merge them manually.

### Editing modes

A recipe opens in the structured editor. The **Raw** toggle switches to the whole
document as Markdown, which is also what a recipe with unparseable frontmatter
falls back to automatically. Raw mode is for what structure cannot express: a
comment inside the frontmatter block, deliberate key ordering, or prose in a
section the parser exposed as raw Markdown.

Only one mode is active at a time, and neither can represent the other's
work-in-progress, so switching discards pending edits after a confirmation and
reloads from the server. Both modes write through the same validated endpoint, so
a raw edit can never commit a document the generator would reject.

## Troubleshooting

### `Could not find requested image` after building a different content directory

The generator caches processed images under `node_modules/.astro` in the generator
checkout. Building two different content directories in the same checkout leaves
stale absolute paths in that cache, so the next build reports a missing image
that does exist on disk. Clear the caches and rebuild:

```sh
rm -rf node_modules/.astro .astro
```

This is a generator cache behaviour, not something the manager causes: deleting an
image through the manager and rebuilding is fine, including with a warm cache.

## Layout

```text
src/core/
  errors.ts           Stable error codes and HTTP-equivalent statuses.
  paths.ts            Slug and file-name rules, containment, write allowlist.
  content-dir.ts      Content-directory resolution and structural validation.
  atomic-write.ts     Temporary-file-and-rename replacement.
  doctor.ts           Read-only frontmatter and image reference checks.
  file-store.ts       Entity tags, conflict detection, text and binary writes.
  instance-config.ts  Strict instance-configuration validation and serialization.
  frontmatter.ts      Frontmatter split, validation, patching, and the form view.
  recipe-body.ts      Body section parsing, rendering, and patch validation.
  recipes.ts          Recipe tree inspection, document and image writes, soft delete.
src/server/
  security.ts         Host, origin, and request-header policy.
  http.ts             Body limits, entity tags, precondition parsing, responses.
  static.ts           Built-interface serving with containment and SPA fallback.
  routes.ts           Route table and error-to-status mapping.
  server.ts           Listener construction and lifecycle.
src/cli.ts            Command-line entry point.
web/src/
  api.ts              Typed client for the local API.
  form.ts             Form state and minimal-patch computation.
  App.tsx             Editor shell.
  components/         Recipe list, frontmatter editor, body editor, token list input.
  styles.css          Dashboard layout over the shared identity tokens.
```

`src/core/` holds no HTTP or interface concerns, so both layers sit on top of it without reworking it.

## Dependencies

One runtime dependency, [`@kitchook/recipe-schema`](https://www.npmjs.com/package/@kitchook/recipe-schema), which owns the recipe contract the generator also enforces. Everything else is Node's standard library.

The interface adds React at runtime. Component testing adds Vitest and jsdom as development dependencies only, so they are absent from anything published. Every dependency is pinned exactly and installed with `--ignore-scripts`.

## License

MIT
