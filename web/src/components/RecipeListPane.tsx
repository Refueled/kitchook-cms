import { useState, type FormEvent } from 'react';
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
  onCreate: (slug: string) => void;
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

export function RecipeListPane({
  recipes,
  problems,
  trash,
  selected,
  busy,
  notices,
  onSelect,
  onCreate,
  onRestoreTrashEntry,
  onRemoveTrashEntry,
  onEmptyTrash,
  onDismissNotice,
}: Props) {
  const [filter, setFilter] = useState('');
  const [statusFilter, setStatusFilter] = useState<'all' | RecipeStatus>('all');
  const [newSlug, setNewSlug] = useState('');

  const needle = filter.trim().toLowerCase();
  const visible = recipes.filter((recipe) => {
    const frontmatter = recipe.frontmatter;
    const status = frontmatter?.status ?? null;

    if (statusFilter !== 'all' && status !== statusFilter) return false;
    if (needle === '') return true;

    const haystack = [
      recipe.slug,
      frontmatter?.title ?? '',
      ...(frontmatter?.tags ?? []),
      ...(frontmatter?.categories ?? []),
    ]
      .join(' ')
      .toLowerCase();

    return haystack.includes(needle);
  });

  function handleCreate(event: FormEvent<HTMLFormElement>): void {
    event.preventDefault();
    const slug = newSlug.trim();
    if (slug === '') return;
    onCreate(slug);
    setNewSlug('');
  }

  return (
    <div className="list-pane">
      <div className="list-controls">
        <div className="field">
          <label htmlFor="recipe-filter">Search</label>
          <input
            id="recipe-filter"
            type="text"
            value={filter}
            placeholder="Title, slug, or tag"
            onChange={(event) => setFilter(event.target.value)}
          />
        </div>

        <div className="field">
          <label htmlFor="recipe-status">Status</label>
          <select
            id="recipe-status"
            value={statusFilter}
            onChange={(event) => setStatusFilter(event.target.value as 'all' | RecipeStatus)}
          >
            {STATUS_FILTERS.map((option) => (
              <option key={option.value} value={option.value}>
                {option.label}
              </option>
            ))}
          </select>
        </div>

        <form className="field" onSubmit={handleCreate}>
          <label htmlFor="new-recipe-slug">New recipe address</label>
          <div className="field-group">
            <input
              id="new-recipe-slug"
              type="text"
              value={newSlug}
              placeholder="roasted-carrots"
              onChange={(event) => setNewSlug(event.target.value)}
            />
            <button
              className="field-group__action"
              type="submit"
              disabled={busy || newSlug.trim() === ''}
            >
              Add
            </button>
          </div>
          <span className="field__hint">
            Lowercase, words separated by dashes. New recipes start as drafts.
          </span>
        </form>

        {notices.recipes !== undefined && (
          <NoticeBanner
            notice={notices.recipes}
            onDismiss={() => onDismissNotice('recipes')}
          />
        )}
      </div>

      <div className="list-scroll">
        {visible.length === 0 && (
          <p className="empty">
            {recipes.length === 0 ? 'No recipes yet.' : 'No recipes match this filter.'}
          </p>
        )}

        {visible.map((recipe) => {
          const frontmatter = recipe.frontmatter;
          const broken = recipe.frontmatterError !== null || !recipe.validSlug;

          return (
            <button
              key={recipe.slug}
              type="button"
              className="recipe-item"
              aria-current={selected === recipe.slug}
              disabled={busy}
              onClick={() => onSelect(recipe.slug)}
            >
              <span className="recipe-item__top">
                <span className="recipe-item__title">
                  {frontmatter?.title ?? recipe.slug}
                </span>
                {frontmatter !== null && (
                  <span className={`badge badge--${frontmatter.status}`}>{frontmatter.status}</span>
                )}
              </span>

              <span className="recipe-item__slug">{recipe.slug}</span>

              {frontmatter !== null && frontmatter.tags.length > 0 && (
                <span className="recipe-item__tags">
                  {frontmatter.tags.slice(0, 4).map((tag) => (
                    <span className="tag" key={tag}>
                      {tag}
                    </span>
                  ))}
                </span>
              )}

              {broken && (
                <span className="recipe-item__broken">
                  {!recipe.validSlug
                    ? 'Directory name is not a valid slug'
                    : recipe.hasDocument
                      ? 'Frontmatter is invalid'
                      : 'Missing recipe.md'}
                </span>
              )}
            </button>
          );
        })}

        {problems.length > 0 && (
          <div className="field" style={{ marginTop: '0.5rem' }}>
            <label>Skipped</label>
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
    </div>
  );
}
