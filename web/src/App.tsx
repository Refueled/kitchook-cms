import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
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
import { toFormState, type FormError, type RecipeFormState } from './form.ts';
import { planModeSwitch } from './mode.ts';
import { describePlan, hasPendingChanges, planSave } from './save.ts';
import type { BodySection, CookbookInfo, RecipeDetail, RecipeList, TrashEntry } from './types.ts';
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
  const [form, setForm] = useState<RecipeFormState | null>(null);
  const [initial, setInitial] = useState<RecipeFormState | null>(null);
  const [sections, setSections] = useState<BodySection[] | null>(null);
  const [initialSections, setInitialSections] = useState<BodySection[] | null>(null);
  const [repairText, setRepairText] = useState<string | null>(null);
  const [rawMode, setRawMode] = useState(false);
  const [trash, setTrash] = useState<TrashEntry[]>([]);
  const [busy, setBusy] = useState(false);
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
    setForm(state);
    setInitial(state);
    setSections(data.sections);
    setInitialSections(data.sections);
    setRepairText(data.text);
  }, []);

  const openRecipe = useCallback(
    async (slug: string): Promise<void> => {
      setSelected(slug);
      clearRecipeNotices();

      const { data, etag: tag } = await fetchRecipe(slug);
      applyDetail(data, tag);
    },
    [applyDetail, clearRecipeNotices],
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

        showNotice('page', {
          kind: 'warning',
          title: 'This recipe was changed somewhere else',
          detail:
            'Your edits are still here. Save again to keep both sets of changes, or revert to discard yours.',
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

  async function create(slug: string): Promise<void> {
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
    if (!confirmed) return;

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
      setForm({ ...form, image: name });

      // Refresh only the images list; the form and sections keep their edits.
      const fresh = await fetchRecipe(selected);
      setDetail(fresh.data);

      showNotice('images', {
        kind: 'ok',
        title: `Uploaded ${name}`,
        detail: 'Save the recipe to use it.',
      });
    } catch (error) {
      if (error instanceof ApiError && error.code === 'ALREADY_EXISTS') {
        setForm({ ...form, image: file.name });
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
      setDetail(fresh.data);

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

  async function restoreTrashed(name: string): Promise<void> {
    setBusy(true);
    try {
      const { data } = await restoreTrashEntry(name);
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
          notices={notices}
          onSelect={(slug) => void openRecipe(slug)}
          onCreate={(slug) => void create(slug)}
          onRestoreTrashEntry={(name) => void restoreTrashed(name)}
          onRemoveTrashEntry={(name) => void removeTrashed(name)}
          onEmptyTrash={() => void emptyAllTrash()}
          onDismissNotice={dismissNotice}
        />

        <div className="editor-pane" ref={editorPane}>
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
                    onClick={() => void openRecipe(selected)}
                  >
                    Revert
                  </button>
                  <button
                    type="button"
                    className="button"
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
