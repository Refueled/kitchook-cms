import { useCallback, useEffect, useMemo, useReducer, useRef, useState } from 'react';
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
  patchRecipe,
  removeTrashEntry,
  renameRecipe,
  replaceRecipe,
  restoreTrashEntry,
  uploadImage,
} from './api.ts';
import { toFormState, type FormError, type RecipeFormState } from './form.ts';
import { draftHistory, emptyHistory, type Draft } from './history.ts';
import { planModeSwitch } from './mode.ts';
import { canRebasePatch, describePlan, hasPendingChanges, planSave } from './save.ts';
import type { BodySection, CookbookInfo, RecipeDetail, RecipeList, TrashEntry } from './types.ts';
import { ScanImport } from './components/ScanImport.tsx';
import { CookbookSettings } from './components/CookbookSettings.tsx';
import { BodyEditor } from './components/BodyEditor.tsx';
import { FrontmatterEditor } from './components/FrontmatterEditor.tsx';
import { NoticeBanner, type Notice, type NoticeScope } from './components/NoticeBanner.tsx';
import { RecipeListPane } from './components/RecipeListPane.tsx';

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/** Honour the reduced-motion preference when bringing a message into view. */
function scrollBehaviour(): ScrollBehavior {
  if (typeof window.matchMedia !== 'function') return 'auto';
  return window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth';
}

const EMPTY_LIST: RecipeList = { recipes: [], problems: [] };

export default function App() {
  const editorPane = useRef<HTMLDivElement>(null);
  const [info, setInfo] = useState<CookbookInfo | null>(null);
  const [list, setList] = useState<RecipeList>(EMPTY_LIST);
  const [fatal, setFatal] = useState<string | null>(null);
  const [selected, setSelected] = useState<string | null>(null);
  const [detail, setDetail] = useState<RecipeDetail | null>(null);
  const [etag, setEtag] = useState<string | null>(null);
  const [history, dispatch] = useReducer(draftHistory, emptyHistory);
  const { form, sections } = history.present;
  const [initial, setInitial] = useState<RecipeFormState | null>(null);
  function edit(changes: Partial<Draft>): void {
    const control = document.activeElement;
    const typing = control?.matches('textarea, input:is([type="text"], [type="number"], [type="url"], :not([type]))')
      ? { control, time: performance.now() } : null;
    dispatch({ type: 'edit', changes, typing });
  }
  const [initialSections, setInitialSections] = useState<BodySection[] | null>(null);
  const [repairText, setRepairText] = useState<string | null>(null);
  const [rawMode, setRawMode] = useState(false);
  const [trash, setTrash] = useState<TrashEntry[]>([]);
  const [busy, setBusy] = useState(true);
  /**
   * One message per place, not one for the whole app. An upload failure stays in
   * the images section instead of appearing at the top of a long editor where it
   * is out of view at the moment it happens.
   */
  const [notices, setNotices] = useState<Partial<Record<NoticeScope, Notice>>>({});

  const showNotice = useCallback((scope: NoticeScope, notice: Notice): void => {
    setNotices((current) => ({ ...current, [scope]: notice }));
  }, []);

  const dismissNotice = useCallback((scope: NoticeScope): void => {
    setNotices((current) => {
      const next = { ...current };
      delete next[scope];
      return next;
    });
  }, []);

  /** Messages about the open recipe are dropped when a different one is opened. */
  const clearRecipeNotices = useCallback((): void => {
    setNotices((current) => {
      const next = { ...current };
      delete next.page;
      delete next.identity;
      delete next.images;
      return next;
    });
  }, []);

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
    dispatch({ type: 'load', draft: { form: state, sections: data.sections } });
    setInitial(state);
    setInitialSections(data.sections);
    setRepairText(data.text);
  }, []);

  const openRecipe = useCallback(
    async (slug: string): Promise<void> => {
      // Switch identity and document together, never on a failed read.
      const { data, etag: tag } = await fetchRecipe(slug);
      setSelected(slug);
      clearRecipeNotices();
      applyDetail(data, tag);
    },
    [applyDetail, clearRecipeNotices],
  );

  useEffect(() => {
    let cancelled = false;

    void (async () => {
      try {
        const [health, recipes, trashed] = await Promise.all([fetchInfo(), fetchRecipes(), fetchTrash()]);
        if (cancelled) return;

        setInfo(health.data);
        setTrash(trashed.data.entries);
        setList(recipes.data);

        const first =
          recipes.data.recipes.find((recipe) => recipe.frontmatter !== null) ??
          recipes.data.recipes[0];

        if (first !== undefined) await openRecipe(first.slug);
      } catch (error) {
        if (!cancelled) setFatal(messageOf(error));
      } finally {
        if (!cancelled) setBusy(false);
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

  useEffect(() => {
    if (!dirty) return;
    function warn(event: BeforeUnloadEvent): void {
      event.preventDefault();
      event.returnValue = true;
    }
    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  }, [dirty]);

  function canDiscard(): boolean {
    return !dirty || window.confirm(`Discard unsaved edits to "${selected}"?`);
  }

  async function loadEditor(slug: string, nextRaw?: boolean): Promise<void> {
    if (busy || (nextRaw === undefined && !canDiscard())) return;
    setBusy(true);
    try {
      await openRecipe(slug);
      if (nextRaw !== undefined) setRawMode(nextRaw);
    } catch (error) {
      showNotice('recipes', { kind: 'error', title: `Could not open ${slug}`, detail: messageOf(error) });
    } finally {
      setBusy(false);
    }
  }

  /**
   * Field-level problems with what is currently typed, so the control can be
   * marked where it is rather than only in the summary at the top.
   */
  const fieldErrors: FormError[] = plan.kind === 'blocked' ? plan.errors : [];

  // Whichever of these belongs to the mode being left is what a switch would
  // discard. Only one can be set at a time, because only one mode is active.
  const rawDirty = plan.kind === 'document';
  const structuredDirty = plan.kind === 'patch' || plan.kind === 'blocked';

  async function save(): Promise<void> {
    if (selected === null) return;

    if (plan.kind === 'idle' || plan.kind === 'unchanged') return;

    if (plan.kind === 'blocked') {
      showNotice('page', {
        kind: 'error',
        title: 'Cannot save yet',
        detail: plan.errors.map((problem) => problem.message).join(' '),
      });
      // The message sits under the header and the fields it is about are near the
      // top of the editor, so bring them into view rather than reporting into
      // empty space below the fold.
      editorPane.current?.scrollTo({ top: 0, behavior: scrollBehaviour() });
      return;
    }

    setBusy(true);

    try {
      if (plan.kind === 'document') {
        await replaceRecipe(selected, plan.text, etag);
      } else {
        try {
          await patchRecipe(selected, plan.fields, plan.sections, etag);
        } catch (error) {
          if (!(error instanceof ApiError && error.isStale && detail)) throw error;
          const latest = await fetchRecipe(selected);
          if (!latest.etag || !canRebasePatch(plan, detail, latest.data)) throw error;
          // Retry this exact patch once. Never grant the editor a newer tag
          // for an older working copy, even if another writer wins again.
          await patchRecipe(selected, plan.fields, plan.sections, latest.etag);
        }
      }

      const fresh = await fetchRecipe(selected);
      applyDetail(fresh.data, fresh.etag);
      await refreshList();

      showNotice('page',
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
              detail: `Updated ${describePlan(plan)}.`,
            },
      );
    } catch (error) {
      if (error instanceof ApiError && error.isStale) {
        // Never silently rebase a whole-document replacement: it would erase
        // the other writer's changes, unlike a patch to unrelated fields.
        if (plan.kind === 'document') {
          showNotice('page', {
            kind: 'warning',
            title: 'This recipe was changed somewhere else',
            detail: 'Nothing was overwritten. Copy your text, then Revert to load the latest file and merge your edits.',
          });
          editorPane.current?.scrollTo({ top: 0, behavior: scrollBehaviour() });
          return;
        }
        showNotice('page', {
          kind: 'warning',
          title: 'This recipe was changed somewhere else',
          detail:
            'Nothing was overwritten. Copy your edits, then Revert to load the latest version and merge them.',
        });
        editorPane.current?.scrollTo({ top: 0, behavior: scrollBehaviour() });
      } else {
        showNotice('page', {
          kind: 'error',
          title: plan.kind === 'document' ? 'Not saved' : 'Save failed',
          detail: messageOf(error),
        });
      }
    } finally {
      setBusy(false);
    }
  }

  async function openImportedDraft(slug: string): Promise<void> {
    setBusy(true);
    try {
      await refreshList();
      await openRecipe(slug);
      setRawMode(false);
      showNotice('recipes', { kind: 'ok', title: `Imported ${slug}`, detail: 'Saved as a draft. Check the recipe before publishing.' });
    } catch (error) {
      // The create already succeeded. Never invite a second submission.
      showNotice('recipes', { kind: 'warning', title: `Draft ${slug} was saved`, detail: `Reload to see it. ${messageOf(error)}` });
    } finally {
      setBusy(false);
    }
  }

  async function create(slug: string): Promise<void> {
    if (busy || !canDiscard()) return;
    setBusy(true);
    try {
      await createRecipe(slug, 'draft');
      await refreshList();
      await openRecipe(slug);
      showNotice('recipes', {
        kind: 'ok',
        title: `Created ${slug}`,
        detail: 'It starts as a draft with the usual sections.',
      });
    } catch (error) {
      showNotice('recipes', { kind: 'error', title: 'Could not create recipe', detail: messageOf(error) });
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
    if (!confirmed || !canDiscard()) return;

    setBusy(true);
    try {
      const { data } = await renameRecipe(selected, to, etag);

      await refreshList();
      // Loading the new slug clears the notice, so the confirmation is set after.
      await openRecipe(data.to);

      showNotice('identity', {
        kind: 'ok',
        title: `Renamed to ${data.to}`,
        detail: `Your site now uses ${data.url}. Links to the old address will stop working.`,
      });
    } catch (error) {
      showNotice('identity', { kind: 'error', title: 'Rename failed', detail: messageOf(error) });
    } finally {
      setBusy(false);
    }
  }

  async function remove(): Promise<void> {
    if (selected === null || etag === null) return;
    if (!window.confirm(`Move "${selected}" to the manager trash?${dirty ? ' Unsaved edits will be lost.' : ''}`)) return;

    setBusy(true);
    try {
      const { data } = await deleteRecipe(selected, etag);

      setSelected(null);
      setDetail(null);
      dispatch({ type: 'load', draft: emptyHistory.present });
      setInitial(null);
      setInitialSections(null);
      setRepairText(null);
      setEtag(null);
      await refreshList();

      showNotice('page', {
        kind: 'ok',
        title: `Moved ${data.slug} to the trash`,
        detail: 'You can put it back from the trash below.',
      });
    } catch (error) {
      showNotice('page', { kind: 'error', title: 'Delete failed', detail: messageOf(error) });
    } finally {
      setBusy(false);
    }
  }

  async function upload(file: File): Promise<void> {
    if (selected === null || form === null) return;

    setBusy(true);
    try {
      const name = await uploadImage(selected, file);
      edit({ form: { ...form, image: name } });

      // Refresh only the images list; the form and sections keep their edits.
      const fresh = await fetchRecipe(selected);
      setDetail((current) => current && { ...current, images: fresh.data.images });

      showNotice('images', {
        kind: 'ok',
        title: `Uploaded ${name}`,
        detail: 'Save the recipe to use it.',
      });
    } catch (error) {
      if (error instanceof ApiError && error.code === 'ALREADY_EXISTS') {
        edit({ form: { ...form, image: file.name } });
        showNotice('images', {
          kind: 'warning',
          title: `${file.name} is already in this recipe`,
          detail: 'It was selected instead of uploading a second copy.',
        });
      } else {
        showNotice('images', { kind: 'error', title: 'Upload failed', detail: messageOf(error) });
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
      setDetail((current) => current && { ...current, images: fresh.data.images });

      showNotice('images', {
        kind: 'ok',
        title: `Deleted ${name}`,
        detail: 'It is no longer in the recipe folder.',
      });
    } catch (error) {
      showNotice('images', { kind: 'error', title: 'Could not delete image', detail: messageOf(error) });
    } finally {
      setBusy(false);
    }
  }

  async function restoreTrashed(name: string, to?: string): Promise<void> {
    setBusy(true);
    try {
      const { data } = await restoreTrashEntry(name, to);
      await refreshList();

      showNotice('trash', {
        kind: 'ok',
        title: `Restored ${data.slug}`,
        detail: 'It is back in your cookbook.',
      });
    } catch (error) {
      showNotice('trash', {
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
      showNotice('trash', { kind: 'ok', title: 'Removed from the trash', detail: name });
    } catch (error) {
      showNotice('trash', { kind: 'error', title: 'Could not remove the entry', detail: messageOf(error) });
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
      showNotice('trash', {
        kind: 'ok',
        title: 'Emptied the trash',
        detail: `${data.removed} recipe${data.removed === 1 ? '' : 's'} permanently deleted.`,
      });
    } catch (error) {
      showNotice('trash', { kind: 'error', title: 'Could not empty the trash', detail: messageOf(error) });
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

    void loadEditor(selected, nextRaw);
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
              <ScanImport disabled={busy} canCreate={canDiscard} onCreated={slug => void openImportedDraft(slug)} />
              <CookbookSettings disabled={busy} onSaved={({ title }) => setInfo({ ...info, title })} />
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
          notices={notices}
          onSelect={(slug) => void loadEditor(slug)}
          onCreate={(slug) => void create(slug)}
          onRestoreTrashEntry={(name, to) => void restoreTrashed(name, to)}
          onRemoveTrashEntry={(name) => void removeTrashed(name)}
          onEmptyTrash={() => void emptyAllTrash()}
          onDismissNotice={dismissNotice}
        />

        <div className="editor-pane" ref={editorPane} inert={busy} aria-busy={busy}>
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

                  {!effectiveRawMode && (
                    <div className="mode-toggle" role="group" aria-label="Edit history">
                      <button type="button" className="mode-toggle__option" disabled={busy || !history.past.length}
                        onClick={() => dispatch({ type: 'undo' })}>Undo</button>
                      <button type="button" className="mode-toggle__option" disabled={busy || !history.future.length}
                        onClick={() => dispatch({ type: 'redo' })}>Redo</button>
                    </div>
                  )}

                  <div className="mode-toggle" role="group" aria-label="Editing mode">
                    <button
                      type="button"
                      className="mode-toggle__option"
                      aria-pressed={!effectiveRawMode}
                      disabled={busy || frontmatterBroken}
                      title={
                        frontmatterBroken
                          ? 'These details cannot be read, so there is nothing to fill in yet'
                          : 'Fill in the details with the form'
                      }
                      onClick={() => switchMode(false)}
                    >
                      Form
                    </button>
                    <button
                      type="button"
                      className="mode-toggle__option"
                      aria-pressed={effectiveRawMode}
                      disabled={busy}
                      title="Edit the whole file as plain text"
                      onClick={() => switchMode(true)}
                    >
                      Plain text
                    </button>
                  </div>

                  <button
                    type="button"
                    className="button"
                    disabled={busy}
                    onClick={() => void loadEditor(selected)}
                  >
                    Revert
                  </button>
                  <button
                    type="button"
                    className="button"
                    disabled={busy || etag === null}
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
                    Save
                  </button>
                </div>
              </div>

              {notices.page !== undefined && (
                <NoticeBanner
                  notice={notices.page}
                  placement="page"
                  onDismiss={() => dismissNotice('page')}
                />
              )}

              {effectiveRawMode ? (
                <section className="section">
                  <h2 className="section__title">
                    {frontmatterBroken ? 'These recipe details need fixing' : 'Editing as text'}
                    {frontmatterBroken && <span className="badge badge--problem">Invalid</span>}
                  </h2>

                  {frontmatterBroken && <p className="section__note">{detail.frontmatterError}</p>}

                  <p className="section__note">
                    {frontmatterBroken
                      ? 'Fix it and save. The whole file is shown, so a missing or broken separator can be repaired here too.'
                      : 'The whole file as plain text. The form controls are bypassed, and the file is saved exactly as written here.'}{' '}
                    Nothing is saved unless the result is valid.
                  </p>

                  <div className="field">
                    <label htmlFor="raw-document">Recipe file</label>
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
                      errors={fieldErrors}
                      notices={notices}
                      onDismissNotice={dismissNotice}
                      imageUrlFor={(name) => imageUrl(detail.slug, name)}
                      onChange={(form) => edit({ form })}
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
                        edit({
                          sections: sections.map((section) =>
                            section.index === index ? { ...section, content } : section,
                          ),
                        })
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
