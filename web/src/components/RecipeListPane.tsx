import { useEffect, useRef, useState, type FormEvent } from 'react';
import { imageUrl } from '../api.ts';
import type { RecipeProblem, RecipeStatus, RecipeSummary, TrashEntry } from '../types.ts';
import { NoticeBanner, type Notice, type NoticeScope } from './NoticeBanner.tsx';
import { TrashPanel } from './TrashPanel.tsx';

interface Props {
  recipes: RecipeSummary[];
  problems: RecipeProblem[];
  trash: TrashEntry[];
  selected: string | null;
  busy: boolean;
  notices: Partial<Record<NoticeScope, Notice>>;
  onSelect: (slug: string) => void;
  onCreate: (slug: string) => Promise<boolean>;
  onRestoreTrashEntry: (name: string, to?: string) => void;
  onRemoveTrashEntry: (name: string) => void;
  onEmptyTrash: () => void;
  onDismissNotice: (scope: NoticeScope) => void;
}

const STATUS_FILTERS: Array<{ value: 'all' | RecipeStatus; label: string }> = [
  { value: 'all', label: 'All' },
  { value: 'active', label: 'Active' },
  { value: 'draft', label: 'Drafts' },
  { value: 'archived', label: 'Archived' },
];

/** The first recipe gets the same creation flow, right on the empty page. */
export function NewRecipeForm({ busy, onCreate, onCancel }: Pick<Props, 'busy' | 'onCreate'> & {
  onCancel?: () => void;
}) {
  const [newSlug, setNewSlug] = useState('');

  async function handleCreate(event: FormEvent<HTMLFormElement>): Promise<void> {
    event.preventDefault();
    const slug = newSlug.trim();
    if (busy || !slug) return;
    // Keep the address in place after a collision or cancelled discard.
    if (await onCreate(slug)) setNewSlug('');
  }

  return (
    <form
      className="field new-recipe"
      id="new-recipe"
      onSubmit={handleCreate}
      onKeyDown={(event) => { if (!busy && event.key === 'Escape') onCancel?.(); }}
    >
      <label htmlFor="new-recipe-slug">New recipe address</label>
      <div className="field-group">
        <input
          id="new-recipe-slug"
          type="text"
          value={newSlug}
          placeholder="roasted-carrots"
          autoFocus={onCancel !== undefined}
          autoComplete="off"
          autoCapitalize="none"
          spellCheck={false}
          disabled={busy}
          aria-describedby="new-recipe-help"
          required
          pattern="[a-z0-9]+(-[a-z0-9]+)*"
          title="Use lowercase letters, numbers and single dashes."
          onChange={(event) => setNewSlug(event.target.value)}
        />
        <button className="button button--primary" type="submit" disabled={busy || !newSlug.trim()}>
          {onCancel ? 'Add' : 'Create draft'}
        </button>
      </div>
      <span className="field__hint" id="new-recipe-help">
        Use lowercase letters, numbers and dashes.{onCancel && ' New recipes start as drafts.'}
      </span>
    </form>
  );
}

export function RecipeListPane({
  recipes, problems, trash, selected, busy, notices, onSelect, onCreate,
  onRestoreTrashEntry, onRemoveTrashEntry, onEmptyTrash, onDismissNotice,
}: Props) {
  const [filter, setFilter] = useState('');
  const [statusFilter, setStatusFilter] = useState<'all' | RecipeStatus>('all');
  const [creating, setCreating] = useState(false);
  const createButton = useRef<HTMLButtonElement>(null);
  const search = useRef<HTMLInputElement>(null);
  const current = useRef<HTMLButtonElement>(null);

  const needle = filter.trim().toLowerCase();
  const visible = recipes.filter((recipe) => {
    const frontmatter = recipe.frontmatter;
    if (statusFilter !== 'all' && frontmatter?.status !== statusFilter) return false;
    if (!needle) return true;
    return [recipe.slug, frontmatter?.title, ...(frontmatter?.tags ?? []), ...(frontmatter?.categories ?? [])]
      .join(' ').toLowerCase().includes(needle);
  });

  function resetFilters() {
    setFilter('');
    setStatusFilter('all');
  }

  useEffect(() => {
    setCreating(false);
    current.current?.scrollIntoView?.({ block: 'nearest' });
  }, [selected]);

  return (
    <aside className="list-pane" aria-label="Recipe library" id="library" tabIndex={-1}>
      <div className="list-controls">
        <div className="library-heading">
          <h2>Recipes <span className="recipe-count">{recipes.length}</span></h2>
          {recipes.length > 0 && (
            <button
              ref={createButton}
              className={`button button--compact${creating ? '' : ' button--primary'}`}
              type="button"
              disabled={busy}
              aria-expanded={creating}
              aria-controls={creating ? 'new-recipe' : undefined}
              onClick={() => setCreating(!creating)}
            >
              {!creating && <span className="plus" aria-hidden="true">+</span>}
              {creating ? 'Cancel' : 'New recipe'}
            </button>
          )}
        </div>
        {creating && recipes.length > 0 && (
          <NewRecipeForm
            busy={busy}
            onCreate={async slug => {
              const created = await onCreate(slug);
              if (created) resetFilters();
              return created;
            }}
            onCancel={() => { setCreating(false); createButton.current?.focus(); }}
          />
        )}
        {notices.recipes && recipes.length > 0 && (
          <NoticeBanner notice={notices.recipes} onDismiss={() => onDismissNotice('recipes')} />
        )}
        {recipes.length > 0 && (
          <>
            <div className="library-search">
              <label htmlFor="recipe-filter" className="sr-only">Search</label>
              <svg className="icon" viewBox="0 0 24 24" aria-hidden="true">
                <circle cx="10.5" cy="10.5" r="6.75" /><path d="m16 16 5 5" />
              </svg>
              <input
                ref={search}
                id="recipe-filter"
                type="text"
                autoComplete="off"
                value={filter}
                placeholder="Search title, address or tag"
                onChange={(event) => setFilter(event.target.value)}
                onKeyDown={(event) => { if (event.key === 'Escape') setFilter(''); }}
              />
              {filter && (
                <button type="button" className="icon-button" aria-label="Clear search"
                  onClick={() => { setFilter(''); search.current?.focus(); }}>×</button>
              )}
            </div>
            <div className="status-filters" role="group" aria-label="Status">
              {STATUS_FILTERS.map(({ value, label }) => (
                <button key={value} type="button" aria-pressed={statusFilter === value}
                  onClick={() => setStatusFilter(value)}>{label}</button>
              ))}
            </div>
            <span className="sr-only" aria-live="polite">{visible.length} recipes shown</span>
          </>
        )}
      </div>
      <div className="list-scroll">
        {visible.length === 0 && (
          <div className="empty">
            <p>{recipes.length === 0 ? 'No recipes yet.' : 'No recipes match this filter.'}</p>
            {recipes.length > 0 && (
              <button className="button button--compact" type="button" onClick={resetFilters}>Clear filters</button>
            )}
          </div>
        )}
        {visible.map((recipe) => {
          const { slug, frontmatter, images } = recipe;
          const title = frontmatter?.title || slug;
          const image = frontmatter?.image;
          const broken = recipe.frontmatterError !== null || !recipe.validSlug || !recipe.hasDocument;
          return (
            <button
              key={slug}
              ref={selected === slug ? current : null}
              type="button"
              className="recipe-item"
              title={`${title} · ${slug}`}
              aria-current={selected === slug}
              disabled={busy}
              onClick={() => onSelect(slug)}
            >
              {image && images.includes(image) ? (
                <img loading="lazy" className="recipe-item__thumb" src={imageUrl(slug, image)} alt="" />
              ) : (
                <span className="recipe-item__thumb" aria-hidden="true">{title.charAt(0)}</span>
              )}
              <span className="recipe-item__copy">
                <span className="recipe-item__title">{title}</span>
                <span className="recipe-item__meta">
                  {frontmatter && !broken && (
                    <span className={`recipe-status recipe-status--${frontmatter.status}`}>{frontmatter.status}</span>
                  )}
                  {broken ? (
                    <span className="recipe-item__broken">
                      {!recipe.validSlug ? 'Invalid address' : recipe.hasDocument ? 'Frontmatter is invalid' : 'Missing recipe.md'}
                    </span>
                  ) : (
                    <span className="recipe-item__slug">{slug}</span>
                  )}
                </span>
              </span>
              {frontmatter?.favorite && <span className="recipe-item__star" aria-label="Favorite">★</span>}
            </button>
          );
        })}
        {problems.length > 0 && (
          <div className="library-problems">
            <strong>Skipped</strong>
            <ul className="problems">
              {problems.map((problem) => (
                <li key={problem.path}>
                  <span className="mono">{problem.path.split('/').pop()}</span> — {problem.reason}
                </li>
              ))}
            </ul>
          </div>
        )}
      </div>
      <TrashPanel
        entries={trash}
        busy={busy}
        notice={notices.trash}
        onDismissNotice={() => onDismissNotice('trash')}
        onRestore={onRestoreTrashEntry}
        onRestoreAs={onRestoreTrashEntry}
        onRemove={onRemoveTrashEntry}
        onEmpty={onEmptyTrash}
      />
    </aside>
  );
}
