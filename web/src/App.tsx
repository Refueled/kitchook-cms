import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  ApiError,
  createRecipe,
  deleteRecipe,
  fetchInfo,
  fetchRecipe,
  fetchRecipes,
  imageUrl,
  patchFrontmatter,
  uploadImage,
} from './api.ts';
import { buildPatch, toFormState, type RecipeFormState } from './form.ts';
import type { CookbookInfo, RecipeDetail, RecipeList } from './types.ts';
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
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<Notice | null>(null);

  const refreshList = useCallback(async (): Promise<void> => {
    const { data } = await fetchRecipes();
    setList(data);
  }, []);

  const openRecipe = useCallback(async (slug: string): Promise<void> => {
    setSelected(slug);
    setNotice(null);

    const { data, etag: tag } = await fetchRecipe(slug);
    setDetail(data);
    setEtag(tag);

    const state = data.frontmatter === null ? null : toFormState(data.frontmatter);
    setForm(state);
    setInitial(state);
  }, []);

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

  const dirty = diff !== null && diff.errors.length === 0 && Object.keys(diff.patch).length > 0;

  async function save(): Promise<void> {
    if (selected === null || form === null || initial === null) return;

    const result = buildPatch(initial, form);

    if (result.errors.length > 0) {
      setNotice({ kind: 'error', title: 'Cannot save yet', detail: result.errors.join(' ') });
      return;
    }

    if (Object.keys(result.patch).length === 0) {
      setNotice({ kind: 'ok', title: 'Nothing to save', detail: null });
      return;
    }

    setBusy(true);
    try {
      const { data, etag: nextEtag } = await patchFrontmatter(selected, result.patch, etag);
      const next = toFormState(data.frontmatter);

      setEtag(nextEtag);
      setForm(next);
      setInitial(next);
      await refreshList();

      setNotice({
        kind: 'ok',
        title: `Saved ${selected}`,
        detail: `Updated ${Object.keys(result.patch).length} field(s). Only those fields changed on disk.`,
      });
    } catch (error) {
      if (error instanceof ApiError && error.isStale) {
        // Refresh the entity tag so a second save can proceed, but keep both the
        // form and the original baseline. Because the write is a field patch,
        // saving again merges this user's changes on top of the other change
        // instead of discarding either side.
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
            'Your edits are still here. Save again to apply only the fields you changed on top of the newer version, or revert to discard your edits.',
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

      const fresh = await fetchRecipe(selected);
      setDetail(fresh.data);

      setNotice({
        kind: 'ok',
        title: `Uploaded ${name}`,
        detail: 'Save to reference it from the frontmatter.',
      });
    } catch (error) {
      if (error instanceof ApiError && error.code === 'ALREADY_EXISTS') {
        // Uploading a name that already exists is refused; treat it as picking
        // the existing file instead of an error.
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

  const frontmatterBroken = detail !== null && detail.frontmatterError !== null;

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
                    Structured editing is unavailable until the block parses. Current contents:
                  </p>
                  <pre className="body-preview">{detail.text}</pre>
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

              <section className="section">
                <h2 className="section__title">Body</h2>
                <p className="section__note">
                  Read-only for now. The structured body editor for ingredients and instructions
                  comes next; edits here would be overwritten.
                </p>
                <pre className="body-preview">{detail.body.trimStart() || '(empty)'}</pre>
              </section>
            </>
          )}
        </div>
      </div>
    </div>
  );
}
