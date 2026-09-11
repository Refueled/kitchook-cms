import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  ApiError,
  createRecipe,
  deleteImage,
  deleteRecipe,
  emptyTrash,
  fetchInfo,
  fetchRecipe,
  fetchRecipes,
  fetchTrash,
  imageUrl,
  patchBody,
  patchFrontmatter,
  removeTrashEntry,
  renameRecipe,
  replaceRecipe,
  restoreTrashEntry,
  uploadImage,
} from './api.ts';
import { toFormState, type RecipeFormState } from './form.ts';
import { planModeSwitch } from './mode.ts';
import { describePlan, hasPendingChanges, planSave } from './save.ts';
import type { BodySection, CookbookInfo, RecipeDetail, RecipeList, TrashEntry } from './types.ts';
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
  const [rawMode, setRawMode] = useState(false);
  const [trash, setTrash] = useState<TrashEntry[]>([]);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<Notice | null>(null);

  const refreshList = useCallback(async (): Promise<void> => {
    const [recipes, trashed] = await Promise.all([fetchRecipes(), fetchTrash()]);
    setList(recipes.data);
    setTrash(trashed.data.entries);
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
        const [health, recipes] = await Promise.all([fetchInfo(), fetchRecipes(), fetchTrash()]);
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

  const frontmatterBroken = detail !== null && detail.frontmatterError !== null;

  // An unparseable block leaves no structure to edit, so raw is forced; a valid
  // recipe can be edited either way.
  const effectiveRawMode = rawMode || frontmatterBroken;

  /**
   * What a save would do. The decision lives in a tested pure function; this
   * component only carries it out and reports the result.
   */
  const plan = useMemo(
    () =>
      planSave({
        selected: selected !== null,
        rawMode: effectiveRawMode,
        rawText: repairText,
        loadedText: detail?.text ?? null,
        form,
        initialForm: initial,
        sections,
        initialSections,
      }),
    [selected, effectiveRawMode, repairText, detail, form, initial, sections, initialSections],
  );

  const dirty = hasPendingChanges(plan);

  // Whichever of these belongs to the mode being left is what a switch would
  // discard. Only one can be set at a time, because only one mode is active.
  const rawDirty = plan.kind === 'document';
  const structuredDirty = plan.kind === 'patch' || plan.kind === 'blocked';

  async function save(): Promise<void> {
    if (selected === null) return;

    if (plan.kind === 'idle' || plan.kind === 'unchanged') return;

    if (plan.kind === 'blocked') {
      setNotice({ kind: 'error', title: 'Cannot save yet', detail: plan.errors.join(' ') });
      return;
    }

    setBusy(true);

    try {
      // The entity tag rotates after each write, so a second write must use the
      // tag returned by the first.
      let currentEtag = etag;

      if (plan.kind === 'document') {
        await replaceRecipe(selected, plan.text, currentEtag);
      } else {
        if (Object.keys(plan.fields).length > 0) {
          const response = await patchFrontmatter(selected, plan.fields, currentEtag);
          currentEtag = response.etag;
        }

        if (Object.keys(plan.sections).length > 0) {
          await patchBody(selected, plan.sections, currentEtag);
        }
      }

      const fresh = await fetchRecipe(selected);
      applyDetail(fresh.data, fresh.etag);
      await refreshList();

      setNotice(
        plan.kind === 'document'
          ? {
              kind: 'ok',
              title: `Saved ${selected}`,
              detail: frontmatterBroken
                ? 'The frontmatter validates now, so structured editing is available.'
                : 'The document was written as text.',
            }
          : {
              kind: 'ok',
              title: `Saved ${selected}`,
              detail: `Updated ${describePlan(plan)}. Only what changed was rewritten.`,
            },
      );
    } catch (error) {
      if (error instanceof ApiError && error.isStale) {
        // Refresh the entity tag so a second save can proceed, but keep the
        // edits. Because every write is a patch, saving again merges this user's
        // changes on top of the other change.
        try {
          const fresh = await fetchRecipe(selected);
          setEtag(fresh.etag);
          setDetail(fresh.data);
        } catch {
          // The recipe may have been deleted; the notice below still applies.
        }

        setNotice({
          kind: 'warning',
          title: 'This recipe changed on disk',
          detail:
            'Your edits are still here. Save again to apply only what you changed on top of the newer version, or revert to discard your edits.',
        });
      } else {
        setNotice({
          kind: 'error',
          title: plan.kind === 'document' ? 'Not saved' : 'Save failed',
          detail: messageOf(error),
        });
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

  async function rename(to: string): Promise<void> {
    if (selected === null) return;

    const confirmed = window.confirm(
      `Rename "${selected}" to "${to}"?\n\n` +
        `The published URL changes from /recipes/${selected}/ to /recipes/${to}/. ` +
        'Any existing link to the old URL will break.',
    );
    if (!confirmed) return;

    setBusy(true);
    try {
      const { data } = await renameRecipe(selected, to, etag);

      await refreshList();
      // Loading the new slug clears the notice, so the confirmation is set after.
      await openRecipe(data.to);

      setNotice({
        kind: 'ok',
        title: `Renamed to ${data.to}`,
        detail: `Published at ${data.url}. ${data.previousUrl} no longer exists.`,
      });
    } catch (error) {
      setNotice({ kind: 'error', title: 'Rename failed', detail: messageOf(error) });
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
      setRepairText(null);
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

  async function removeImage(name: string): Promise<void> {
    if (selected === null) return;

    const confirmed = window.confirm(
      `Permanently delete "${name}"?\n\n` +
        'The trash covers deleted recipes, not images, so this removes the file outright. ' +
        'Git history is the only way back.',
    );
    if (!confirmed) return;

    setBusy(true);
    try {
      await deleteImage(selected, name, etag);

      // Refresh the image list without replacing the form or the sections, so
      // unsaved edits survive.
      const fresh = await fetchRecipe(selected);
      setDetail(fresh.data);

      setNotice({
        kind: 'ok',
        title: `Deleted ${name}`,
        detail: 'The file is gone from the recipe directory.',
      });
    } catch (error) {
      setNotice({ kind: 'error', title: 'Could not delete image', detail: messageOf(error) });
    } finally {
      setBusy(false);
    }
  }

  async function restoreTrashed(name: string): Promise<void> {
    setBusy(true);
    try {
      const { data } = await restoreTrashEntry(name);
      await refreshList();

      setNotice({
        kind: 'ok',
        title: `Restored ${data.slug}`,
        detail: `Back in the collection at ${data.url}.`,
      });
    } catch (error) {
      setNotice({
        kind: 'error',
        title: 'Could not restore',
        detail: messageOf(error),
      });
    } finally {
      setBusy(false);
    }
  }

  async function removeTrashed(name: string): Promise<void> {
    const confirmed = window.confirm(
      `Permanently delete the trashed recipe "${name}"?\n\nThis cannot be undone.`,
    );
    if (!confirmed) return;

    setBusy(true);
    try {
      await removeTrashEntry(name);
      await refreshList();
      setNotice({ kind: 'ok', title: 'Removed from the trash', detail: name });
    } catch (error) {
      setNotice({ kind: 'error', title: 'Could not remove the entry', detail: messageOf(error) });
    } finally {
      setBusy(false);
    }
  }

  async function emptyAllTrash(): Promise<void> {
    const confirmed = window.confirm(
      'Permanently delete everything in the trash?\n\nThis cannot be undone.',
    );
    if (!confirmed) return;

    setBusy(true);
    try {
      const { data } = await emptyTrash();
      await refreshList();
      setNotice({
        kind: 'ok',
        title: 'Emptied the trash',
        detail: `${data.removed} recipe${data.removed === 1 ? '' : 's'} permanently deleted.`,
      });
    } catch (error) {
      setNotice({ kind: 'error', title: 'Could not empty the trash', detail: messageOf(error) });
    } finally {
      setBusy(false);
    }
  }

  /**
   * Switch editing modes. The decision lives in a tested pure function; this
   * only asks for confirmation and then reloads from the server, so both modes
   * show the same document rather than a stale one.
   */
  function switchMode(nextRaw: boolean): void {
    if (selected === null) return;

    const decision = planModeSwitch({
      currentRaw: effectiveRawMode,
      nextRaw,
      frontmatterBroken,
      structuredDirty,
      rawDirty,
    });

    if (decision.kind === 'ignore') return;
    if (decision.kind === 'confirm' && !window.confirm(decision.message)) return;

    setRawMode(nextRaw);
    void openRecipe(selected);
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
          trash={trash}
          selected={selected}
          busy={busy}
          onSelect={(slug) => void openRecipe(slug)}
          onCreate={(slug) => void create(slug)}
          onRestoreTrashEntry={(name) => void restoreTrashed(name)}
          onRemoveTrashEntry={(name) => void removeTrashed(name)}
          onEmptyTrash={() => void emptyAllTrash()}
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

                  <div className="mode-toggle" role="group" aria-label="Editing mode">
                    <button
                      type="button"
                      className="mode-toggle__option"
                      aria-pressed={!effectiveRawMode}
                      disabled={busy || frontmatterBroken}
                      title={
                        frontmatterBroken
                          ? 'The frontmatter does not parse, so there is nothing to structure yet'
                          : 'Edit with fields and section controls'
                      }
                      onClick={() => switchMode(false)}
                    >
                      Structured
                    </button>
                    <button
                      type="button"
                      className="mode-toggle__option"
                      aria-pressed={effectiveRawMode}
                      disabled={busy}
                      title="Edit the whole document as Markdown"
                      onClick={() => switchMode(true)}
                    >
                      Raw
                    </button>
                  </div>

                  <button
                    type="button"
                    className="button button--quiet"
                    disabled={busy}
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

              {effectiveRawMode ? (
                <section className="section">
                  <h2 className="section__title">
                    {frontmatterBroken ? 'Frontmatter needs repair' : 'Raw document'}
                    {frontmatterBroken && <span className="badge badge--problem">Invalid</span>}
                  </h2>

                  {frontmatterBroken && <p className="section__note">{detail.frontmatterError}</p>}

                  <p className="section__note">
                    {frontmatterBroken
                      ? 'Fix the block and save. The whole file is shown, so a malformed or missing delimiter can be repaired too.'
                      : 'The whole file as Markdown. Structured controls are bypassed, and the file is rewritten from what is here.'}{' '}
                    Nothing is written unless the result parses and satisfies the same contract the
                    generator enforces.
                  </p>

                  <div className="field">
                    <label htmlFor="raw-document">Recipe document</label>
                    <textarea
                      id="raw-document"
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
                <>
                  {form !== null && (
                    <FrontmatterEditor
                      slug={detail.slug}
                      form={form}
                      images={detail.images}
                      disabled={busy}
                      canRename={!dirty}
                      imageUrlFor={(name) => imageUrl(detail.slug, name)}
                      onChange={setForm}
                      onUpload={(file) => void upload(file)}
                      onRename={(to) => void rename(to)}
                      onDeleteImage={(name) => void removeImage(name)}
                    />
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
            </>
          )}
        </div>
      </div>
    </div>
  );
}
