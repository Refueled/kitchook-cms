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
import { NewRecipeForm, RecipeListPane } from './components/RecipeListPane.tsx';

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
  const [libraryOpen, setLibraryOpen] = useState(false);
  const libraryWasOpen = useRef(false);
  const [saving, setSaving] = useState(false);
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
      delete next.recipes;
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
    async (slug: string, preserveScroll = false): Promise<void> => {
      // Switch identity and document together, never on a failed read.
      const { data, etag: tag } = await fetchRecipe(slug);
      setSelected(slug);
      setLibraryOpen(false);
      if (!preserveScroll && editorPane.current) editorPane.current.scrollTop = 0;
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
  const hasLibrary = list.recipes.length + list.problems.length + trash.length > 0;

  // The library and editor share one viewport on small screens. Keep both
  // mounted so filtering or browsing never resets a draft or its scroll position.
  function browseRecipes(): void {
    const search = document.querySelector<HTMLInputElement>('#recipe-filter');
    if (search?.getClientRects().length) {
      search.focus();
      search.select();
    } else {
      setLibraryOpen(true);
    }
  }

  useEffect(() => {
    if (!hasLibrary) setLibraryOpen(false);
    if (libraryOpen) document.getElementById('library')?.focus({ preventScroll: true });
    else if (libraryWasOpen.current) document.getElementById('editor')?.focus({ preventScroll: true });
    libraryWasOpen.current = libraryOpen;
  }, [libraryOpen, hasLibrary]);

  useEffect(() => {
    if (dirty && notices.page?.kind === 'ok') dismissNotice('page');
  }, [dirty, notices.page, dismissNotice]);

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
      showNotice(slug === selected && !libraryOpen ? 'page' : 'recipes', {
        kind: 'error', title: `Could not open ${slug}`, detail: messageOf(error),
      });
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
    setSaving(true);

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
      setSaving(false);
      setBusy(false);
    }
  }

  async function openImportedDraft(slug: string): Promise<void> {
    setBusy(true);
    try {
      await refreshList();
      await openRecipe(slug);
      setRawMode(false);
      showNotice('page', { kind: 'ok', title: `Imported ${slug}`, detail: 'Saved as a draft. Check the recipe before publishing.' });
    } catch (error) {
      // The create already succeeded. Never invite a second submission.
      showNotice('page', { kind: 'warning', title: `Draft ${slug} was saved`, detail: `Reload to see it. ${messageOf(error)}` });
    } finally {
      setBusy(false);
    }
  }

  async function create(slug: string): Promise<boolean> {
    if (busy || !canDiscard()) return false;
    setBusy(true);
    try {
      await createRecipe(slug, 'draft');
      await refreshList();
      await openRecipe(slug);
      setRawMode(false);
      showNotice('page', { kind: 'ok', title: `Created ${slug}`, detail: 'This draft is visible only here.' });
      return true;
    } catch (error) {
      showNotice('recipes', { kind: 'error', title: 'Could not create recipe', detail: messageOf(error) });
      return false;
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
      await openRecipe(data.to, true);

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
        detail: 'You can restore it from Trash in the library.',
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
      <a className="skip-link" href="#editor" onClick={() => setLibraryOpen(false)}>Skip to editor</a>
      <header className="app-header">
        <div className="brand">
          <span className="wordmark">KitchooK<span className="wordmark__mark">!</span></span>
          <span className="app-header__subtitle">
            {info?.title && info.title !== 'KitchooK!' ? info.title : 'Cookbook studio'}
          </span>
        </div>
        {info && (
          <div className="app-header__tools">
            <span className="path" title={info.contentDir}>
              <svg className="icon" viewBox="0 0 24 24" aria-hidden="true">
                <path d="M3 6a2 2 0 0 1 2-2h5l2 3h7a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z" />
              </svg>
              <bdi>{info.contentDir}</bdi>
            </span>
            {hasLibrary && (
              <button type="button" className="button button--compact library-toggle"
                aria-expanded={libraryOpen} aria-controls="library"
                onClick={() => libraryOpen ? setLibraryOpen(false) : browseRecipes()}>
                <svg className="icon" viewBox="0 0 24 24" aria-hidden="true">
                  {libraryOpen ? <path d="m10 5-7 7 7 7M3 12h18" /> : <path d="M4 4v16M9 4v16M14 5l5 15" />}
                </svg>
                {libraryOpen ? 'Editor' : 'Library'}
              </button>
            )}
            <ScanImport disabled={busy} canCreate={canDiscard} onCreated={slug => void openImportedDraft(slug)} />
            <CookbookSettings disabled={busy} onSaved={({ title }) => setInfo({ ...info, title })} />
          </div>
        )}
      </header>

      <div className="workspace" data-library-open={libraryOpen && hasLibrary}>
        {hasLibrary && (
          <RecipeListPane
            recipes={list.recipes}
            problems={list.problems}
            trash={trash}
            selected={selected}
            busy={busy}
            notices={notices}
            onSelect={slug => {
              if (libraryOpen && slug === selected) setLibraryOpen(false);
              else void loadEditor(slug);
            }}
            onCreate={create}
            onRestoreTrashEntry={(name, to) => void restoreTrashed(name, to)}
            onRemoveTrashEntry={(name) => void removeTrashed(name)}
            onEmptyTrash={() => void emptyAllTrash()}
            onDismissNotice={dismissNotice}
          />
        )}

        <main className="editing-area" id="editor" tabIndex={-1} inert={busy} aria-busy={busy}>
          {selected !== null && detail !== null && (
            <div className="editor-header">
              <div className="mode-toggle" role="group" aria-label="Editing mode">
                <button type="button" className="mode-toggle__option" aria-pressed={!effectiveRawMode}
                  disabled={busy || frontmatterBroken}
                  title={frontmatterBroken ? 'Repair this file to use the form' : 'Edit recipe details and sections'}
                  onClick={() => switchMode(false)}>Form</button>
                <button type="button" className="mode-toggle__option" aria-pressed={effectiveRawMode}
                  disabled={busy} title="Edit the whole file as plain text"
                  onClick={() => switchMode(true)}>Plain text</button>
              </div>
              {!effectiveRawMode && (
                <>
                  <div className="edit-history" role="group" aria-label="Edit history">
                    <button type="button" className="icon-button" aria-label="Undo" title="Undo"
                      disabled={busy || !history.past.length} onClick={() => dispatch({ type: 'undo' })}>
                      <svg className="icon" viewBox="0 0 24 24" aria-hidden="true">
                        <path d="M9 5 4 10l5 5M4 10h10a6 6 0 0 1 6 6v3" />
                      </svg>
                    </button>
                    <button type="button" className="icon-button" aria-label="Redo" title="Redo"
                      disabled={busy || !history.future.length} onClick={() => dispatch({ type: 'redo' })}>
                      <svg className="icon" viewBox="0 0 24 24" aria-hidden="true">
                        <path d="m15 5 5 5-5 5m5-5H10a6 6 0 0 0-6 6v3" />
                      </svg>
                    </button>
                  </div>
                  <label className="section-picker" title="Jump to section">
                    <svg className="icon" viewBox="0 0 24 24" aria-hidden="true">
                      <path d="M8 6h13M8 12h13M8 18h13M3 6h.5M3 12h.5M3 18h.5" />
                    </svg>
                    <span>Jump to</span>
                    <select aria-label="Jump to section" value="" onChange={event => {
                      const section = document.getElementById(event.target.value);
                      section?.focus({ preventScroll: true });
                      section?.scrollIntoView({ behavior: scrollBehaviour(), block: 'start' });
                    }}>
                      <option value="" disabled>Jump to section</option>
                      <option value="recipe-details">Recipe details</option>
                      {sections?.map(section => (
                        <option key={section.index} value={`section-${section.index}`}>{section.heading}</option>
                      ))}
                      <option value="publishing">Publishing</option>
                      <option value="images">Images</option>
                      <option value="tags">Tags and cuisine</option>
                      <option value="source">Source and dates</option>
                      <option value="address">Address</option>
                    </select>
                  </label>
                </>
              )}
              <div className="save-actions">
                <span className="save-state" aria-live="polite">
                  {dirty && <span className="unsaved" title="Unsaved changes"><span>Unsaved</span></span>}
                </span>
                <button type="button" className="button button--quiet revert-button" disabled={busy}
                  aria-label="Revert" title="Revert to the saved file" onClick={() => void loadEditor(selected)}>
                  <svg className="icon" viewBox="0 0 24 24" aria-hidden="true">
                    <path d="M3.5 4v6H10M4 10a8.5 8.5 0 1 1 .8 6" />
                  </svg>
                  <span>Revert</span>
                </button>
                <button type="button" className="button button--primary save-button"
                  disabled={busy || !dirty} onClick={() => void save()}>
                  {saving ? 'Saving…' : 'Save'}
                </button>
              </div>
            </div>
          )}
          {notices.page && (
            <NoticeBanner notice={notices.page} placement="page" onDismiss={() => dismissNotice('page')} />
          )}
          <div className="editor-pane" ref={editorPane}>
            {fatal !== null && (
              <div className="welcome" role="alert">
                <h1>Can’t open your cookbook</h1>
                <p>Start the local manager with <code>kitchook-cms serve</code>, then try again.</p>
                <p className="mono">{fatal}</p>
                <button type="button" className="button" onClick={() => window.location.reload()}>Try again</button>
              </div>
            )}
            {fatal === null && info === null && <p className="empty" role="status">Opening your cookbook…</p>}
            {fatal === null && info !== null && selected === null && (
              <div className="welcome">
                <CookbookIllustration />
                {list.recipes.length === 0 ? (
                  <>
                    <h1>Start your cookbook</h1>
                    <p>Choose a short address for your first recipe. It stays a draft until you make it active.</p>
                    {notices.recipes && (
                      <NoticeBanner notice={notices.recipes} onDismiss={() => dismissNotice('recipes')} />
                    )}
                    <NewRecipeForm busy={busy} onCreate={create} />
                  </>
                ) : (
                  <>
                    <h1>Choose a recipe</h1>
                    <p>Open a recipe from your library or start a new draft.</p>
                    <button type="button" className="button button--primary" onClick={browseRecipes}>Browse recipes</button>
                  </>
                )}
              </div>
            )}

            {selected !== null && detail !== null && (
              <div className="editor-document" key={selected}>
                {effectiveRawMode ? (
                  <section className="panel section raw-document">
                    <h1>{form?.title || detail.slug}</h1>
                    {frontmatterBroken ? (
                      <div className="notice notice--warning">
                        <span className="notice__body">
                          <strong>These recipe details need fixing</strong>
                          <span>{detail.frontmatterError}</span>
                          <span>Repair the file and save to use the form again.</span>
                        </span>
                      </div>
                    ) : (
                      <p className="section__note">Edit the entire Markdown file, including frontmatter. Only valid files can be saved.</p>
                    )}
                    <div className="field">
                      <label htmlFor="raw-document">Recipe file</label>
                      <textarea id="raw-document" className="repair-editor" rows={22} spellCheck={false}
                        value={repairText ?? detail.text} disabled={busy}
                        onChange={(event) => setRepairText(event.target.value)} />
                    </div>
                  </section>
                ) : form !== null && (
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
                  >
                    {sections && (
                      <BodyEditor
                        sections={sections}
                        disabled={busy}
                        onChange={(index, content) => edit({
                          sections: sections.map((section) => section.index === index ? { ...section, content } : section),
                        })}
                      />
                    )}
                  </FrontmatterEditor>
                )}
                <footer className="file-footer">
                  <span className="mono">{detail.slug}/recipe.md</span>
                  <button type="button" className="button button--quiet button--danger"
                    disabled={busy || etag === null} title="Move this recipe to Trash" onClick={() => void remove()}>
                    <svg className="icon" viewBox="0 0 24 24" aria-hidden="true">
                      <path d="M3 6h18M9 6V3h6v3M6 6l1 15h10l1-15M10 10v7m4-7v7" />
                    </svg>
                    Delete
                  </button>
                </footer>
              </div>
            )}
          </div>
        </main>
      </div>
    </div>
  );
}

function CookbookIllustration() {
  return (
    <svg className="cookbook-illustration" viewBox="0 0 160 104" aria-hidden="true" fill="none"
      stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
      <path d="M12 27q32-10 68 4 35-14 68-4v61q-32-9-68 3-36-12-68-3Z" fill="var(--sage)" />
      <path d="M18 18q35-8 62 10 26-18 62-10v62q-35-9-62 8-28-17-62-8Z" fill="var(--surface)" />
      <path d="M80 28v60M30 36q18-3 37 5M30 47q18-3 37 5M30 58q12-2 25 2" />
      <path d="M34 79V67l12 1v23l-6-5-6 3Z" fill="var(--apricot)" />
      <path d="M96 69q18-14 21-28m-12 18q-15-5-8-21 11 7 8 21Zm9-10q-5-16 10-22 5 12-10 22Zm-7 9q12-12 22-5-7 12-22 5Z" fill="var(--sage)" />
    </svg>
  );
}
