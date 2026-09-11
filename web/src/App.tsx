import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  ApiError,
  createRecipe,
  deleteRecipe,
  fetchInfo,
  fetchRecipe,
  fetchRecipes,
  imageUrl,
  patchBody,
  patchFrontmatter,
  replaceRecipe,
  uploadImage,
} from './api.ts';
import { buildPatch, toFormState, type RecipeFormState } from './form.ts';
import type {
  BodySection,
  BodySectionContent,
  CookbookInfo,
  RecipeDetail,
  RecipeList,
} from './types.ts';
import { BodyEditor } from './components/BodyEditor.tsx';
import { FrontmatterEditor } from './components/FrontmatterEditor.tsx';
import { RecipeListPane } from './components/RecipeListPane.tsx';

interface Notice {
  kind: 'ok' | 'error' | 'warning';
  title: string;
  detail: string | null;
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

const EMPTY_LIST: RecipeList = { recipes: [], problems: [] };

export default function App() {
  const [info, setInfo] = useState<CookbookInfo | null>(null);
  const [list, setList] = useState<RecipeList>(EMPTY_LIST);
  const [fatal, setFatal] = useState<string | null>(null);
  const [selected, setSelected] = useState<string | null>(null);
  const [detail, setDetail] = useState<RecipeDetail | null>(null);
  const [etag, setEtag] = useState<string | null>(null);
  const [form, setForm] = useState<RecipeFormState | null>(null);
  const [initial, setInitial] = useState<RecipeFormState | null>(null);
  const [sections, setSections] = useState<BodySection[] | null>(null);
  const [initialSections, setInitialSections] = useState<BodySection[] | null>(null);
  const [repairText, setRepairText] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<Notice | null>(null);

  const refreshList = useCallback(async (): Promise<void> => {
    const { data } = await fetchRecipes();
    setList(data);
  }, []);

  /** Replace loaded state. Used when discarding edits, never on a conflict. */
  const applyDetail = useCallback((data: RecipeDetail, tag: string | null): void => {
    setDetail(data);
    setEtag(tag);

    const state = data.frontmatter === null ? null : toFormState(data.frontmatter);
    setForm(state);
    setInitial(state);
    setSections(data.sections);
    setInitialSections(data.sections);
    setRepairText(data.text);
  }, []);

  const openRecipe = useCallback(
    async (slug: string): Promise<void> => {
      setSelected(slug);
      setNotice(null);

      const { data, etag: tag } = await fetchRecipe(slug);
      applyDetail(data, tag);
    },
    [applyDetail],
  );

  useEffect(() => {
    let cancelled = false;

    void (async () => {
      try {
        const [health, recipes] = await Promise.all([fetchInfo(), fetchRecipes()]);
        if (cancelled) return;

        setInfo(health.data);
        setList(recipes.data);

        const first =
          recipes.data.recipes.find((recipe) => recipe.frontmatter !== null) ??
          recipes.data.recipes[0];

        if (first !== undefined) await openRecipe(first.slug);
      } catch (error) {
        if (!cancelled) setFatal(messageOf(error));
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [openRecipe]);

  const diff = useMemo(
    () => (form === null || initial === null ? null : buildPatch(initial, form)),
    [form, initial],
  );

  /**
   * Only sections whose content differs are sent, and the server rewrites only
   * those sections. Every other section keeps its original text on disk.
   */
  const bodyPatch = useMemo((): Record<string, BodySectionContent> => {
    if (sections === null || initialSections === null) return {};

    const patch: Record<string, BodySectionContent> = {};

    for (const section of sections) {
      const before = initialSections.find((candidate) => candidate.index === section.index);
      if (before === undefined) continue;

      if (JSON.stringify(before.content) !== JSON.stringify(section.content)) {
        patch[String(section.index)] = section.content;
      }
    }

    return patch;
  }, [sections, initialSections]);

  const frontmatterBroken = detail !== null && detail.frontmatterError !== null;

  const frontmatterDirty =
    diff !== null && diff.errors.length === 0 && Object.keys(diff.patch).length > 0;
  const repairDirty =
    frontmatterBroken && repairText !== null && detail !== null && repairText !== detail.text;
  const dirty =
    frontmatterDirty || Object.keys(bodyPatch).length > 0 || repairDirty;

  async function save(): Promise<void> {
    if (selected === null) return;

    // A broken frontmatter block cannot be patched field by field, so this path
    // writes the whole document after the server validates it. `form` is null
    // whenever the frontmatter is broken, so the repair branch must be evaluated
    // before the form guard below.
    if (frontmatterBroken) {
      if (!repairDirty || repairText === null) {
        setNotice({ kind: 'ok', title: 'Nothing to save', detail: null });
        return;
      }

      setBusy(true);
      try {
        await replaceRecipe(selected, repairText, etag);
        const fresh = await fetchRecipe(selected);
        applyDetail(fresh.data, fresh.etag);
        await refreshList();

        setNotice({
          kind: 'ok',
          title: `Repaired ${selected}`,
          detail: 'The frontmatter validates now, so structured editing is available.',
        });
      } catch (error) {
        if (error instanceof ApiError && error.isStale) {
          try {
            const fresh = await fetchRecipe(selected);
            setEtag(fresh.etag);
          } catch {
            // The recipe may have been deleted; the notice below still applies.
          }
          setNotice({
            kind: 'warning',
            title: 'This recipe changed on disk',
            detail: 'Your text is still here. Save again to overwrite the newer version, or revert.',
          });
        } else {
          setNotice({ kind: 'error', title: 'Still not valid', detail: messageOf(error) });
        }
      } finally {
        setBusy(false);
      }
      return;
    }

    if (form === null || initial === null) return;

    const result = buildPatch(initial, form);

    if (result.errors.length > 0) {
      setNotice({ kind: 'error', title: 'Cannot save yet', detail: result.errors.join(' ') });
      return;
    }

    const fields = Object.keys(result.patch).length;
    const changedSections = Object.keys(bodyPatch).length;

    if (fields === 0 && changedSections === 0) {
      setNotice({ kind: 'ok', title: 'Nothing to save', detail: null });
      return;
    }
    setBusy(true);
    const written: string[] = [];

    try {
      // The entity tag rotates after each write, so the second write must use
      // the tag returned by the first.
      let currentEtag = etag;

      if (fields > 0) {
        const response = await patchFrontmatter(selected, result.patch, currentEtag);
        currentEtag = response.etag;
        written.push(`${fields} field${fields === 1 ? '' : 's'}`);
      }

      if (changedSections > 0) {
        const response = await patchBody(selected, bodyPatch, currentEtag);
        currentEtag = response.etag;
        written.push(`${changedSections} section${changedSections === 1 ? '' : 's'}`);
      }

      const fresh = await fetchRecipe(selected);
      applyDetail(fresh.data, fresh.etag);
      await refreshList();

      setNotice({
        kind: 'ok',
        title: `Saved ${selected}`,
        detail: `Updated ${written.join(' and ')}. Only what changed was rewritten.`,
      });
    } catch (error) {
      if (error instanceof ApiError && error.isStale) {
        // Refresh the entity tag so a second save can proceed, but keep both the
        // form and the sections. Because every write is a patch, saving again
        // merges this user's changes on top of the other change.
        try {
          const fresh = await fetchRecipe(selected);
          setEtag(fresh.etag);
          setDetail(fresh.data);
        } catch {
          // The recipe may have been deleted; the notice below still applies.
        }

        const prefix = written.length > 0 ? `${written.join(' and ')} were saved before the conflict. ` : '';

        setNotice({
          kind: 'warning',
          title: 'This recipe changed on disk',
          detail: `${prefix}Your edits are still here. Save again to apply only what you changed on top of the newer version, or revert to discard your edits.`,
        });
      } else {
        setNotice({ kind: 'error', title: 'Save failed', detail: messageOf(error) });
      }
    } finally {
      setBusy(false);
    }
  }

  async function create(slug: string): Promise<void> {
    setBusy(true);
    try {
      await createRecipe(slug, 'draft');
      await refreshList();
      await openRecipe(slug);
      setNotice({
        kind: 'ok',
        title: `Created ${slug}`,
        detail: 'Scaffolded with the conventional sections and left as a draft.',
      });
    } catch (error) {
      setNotice({ kind: 'error', title: 'Could not create recipe', detail: messageOf(error) });
    } finally {
      setBusy(false);
    }
  }

  async function remove(): Promise<void> {
    if (selected === null) return;
    if (!window.confirm(`Move "${selected}" to the manager trash?`)) return;

    setBusy(true);
    try {
      const { data } = await deleteRecipe(selected);

      setSelected(null);
      setDetail(null);
      setForm(null);
      setInitial(null);
      setSections(null);
      setInitialSections(null);
      setEtag(null);
      await refreshList();

      setNotice({ kind: 'ok', title: `Moved ${data.slug} to trash`, detail: data.trashPath });
    } catch (error) {
      setNotice({ kind: 'error', title: 'Delete failed', detail: messageOf(error) });
    } finally {
      setBusy(false);
    }
  }

  async function upload(file: File): Promise<void> {
    if (selected === null || form === null) return;

    setBusy(true);
    try {
      const name = await uploadImage(selected, file);
      setForm({ ...form, image: name });

      // Refresh only the images list; the form and sections keep their edits.
      const fresh = await fetchRecipe(selected);
      setDetail(fresh.data);

      setNotice({
        kind: 'ok',
        title: `Uploaded ${name}`,
        detail: 'Save to reference it from the frontmatter.',
      });
    } catch (error) {
      if (error instanceof ApiError && error.code === 'ALREADY_EXISTS') {
        setForm({ ...form, image: file.name });
        setNotice({
          kind: 'warning',
          title: `${file.name} already exists`,
          detail: 'Selected the existing file instead of replacing it.',
        });
      } else {
        setNotice({ kind: 'error', title: 'Upload failed', detail: messageOf(error) });
      }
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="app">
      <header className="app-header">
        <span className="brand">
          <span className="wordmark">
            KitchooK<span className="wordmark__mark">!</span>
          </span>
          <span className="app-header__subtitle">Content Manager</span>
        </span>

        <span className="app-header__meta">
          {info !== null && (
            <>
              <span>
                {list.recipes.length} recipe{list.recipes.length === 1 ? '' : 's'}
              </span>
              <span className="path mono" title={info.contentDir}>
                {info.contentDir}
              </span>
            </>
          )}
        </span>
      </header>

      <div className="workspace">
        <RecipeListPane
          recipes={list.recipes}
          problems={list.problems}
          selected={selected}
          busy={busy}
          onSelect={(slug) => void openRecipe(slug)}
          onCreate={(slug) => void create(slug)}
        />

        <div className="editor-pane">
          {fatal !== null && (
            <div className="empty">
              <p>
                The content manager API is not reachable. Start it with
                <span className="mono"> kitchook-cms serve</span>.
              </p>
              <p className="mono">{fatal}</p>
            </div>
          )}

          {fatal === null && selected === null && (
            <div className="empty">Select a recipe to edit its details.</div>
          )}

          {selected !== null && detail !== null && (
            <>
              <div className="editor-header">
                <div>
                  <h1>{form?.title ?? detail.slug}</h1>
                  <span className="editor-header__slug">{detail.slug}</span>
                </div>

                <div className="editor-actions">
                  {dirty && <span className="badge badge--draft">Unsaved</span>}
                  <button
                    type="button"
                    className="button button--quiet"
                    disabled={busy || form === null}
                    onClick={() => void openRecipe(selected)}
                  >
                    Revert
                  </button>
                  <button
                    type="button"
                    className="button button--danger"
                    disabled={busy}
                    onClick={() => void remove()}
                  >
                    Delete
                  </button>
                  <button
                    type="button"
                    className="button button--primary"
                    disabled={busy || !dirty}
                    onClick={() => void save()}
                  >
                    {busy ? 'Saving…' : 'Save'}
                  </button>
                </div>
              </div>

              {notice !== null && (
                <div className={`notice notice--${notice.kind}`} role="status">
                  <span className="notice__body">
                    <span className="notice__title">{notice.title}</span>
                    {notice.detail !== null && <span>{notice.detail}</span>}
                  </span>
                  <button
                    type="button"
                    className="button button--quiet"
                    aria-label="Dismiss"
                    onClick={() => setNotice(null)}
                  >
                    ×
                  </button>
                </div>
              )}

              {frontmatterBroken ? (
                <section className="section">
                  <h2 className="section__title">
                    Frontmatter needs repair
                    <span className="badge badge--problem">Invalid</span>
                  </h2>
                  <p className="section__note">{detail.frontmatterError}</p>
                  <p className="section__note">
                    Fix the block and save. The whole file is shown, so a malformed or missing
                    delimiter can be repaired too. Nothing is written unless the result validates
                    against the same contract the generator enforces.
                  </p>
                  <div className="field">
                    <label htmlFor="repair-document">Recipe document</label>
                    <textarea
                      id="repair-document"
                      className="repair-editor"
                      rows={22}
                      spellCheck={false}
                      value={repairText ?? detail.text}
                      disabled={busy}
                      onChange={(event) => setRepairText(event.target.value)}
                    />
                  </div>
                </section>
              ) : (
                form !== null && (
                  <FrontmatterEditor
                    form={form}
                    images={detail.images}
                    disabled={busy}
                    imageUrlFor={(name) => imageUrl(detail.slug, name)}
                    onChange={setForm}
                    onUpload={(file) => void upload(file)}
                  />
                )
              )}

              {sections !== null && sections.length > 0 && (
                <BodyEditor
                  sections={sections}
                  disabled={busy}
                  onChange={(index, content) =>
                    setSections(
                      sections.map((section) =>
                        section.index === index ? { ...section, content } : section,
                      ),
                    )
                  }
                />
              )}
            </>
          )}
        </div>
      </div>
    </div>
  );
}
