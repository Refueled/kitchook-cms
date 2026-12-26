import { useEffect, useId, useRef, useState, type FormEvent, type KeyboardEvent } from 'react';
import type { TrashEntry } from '../types.ts';
import { NoticeBanner, type Notice } from './NoticeBanner.tsx';

interface Props {
  entries: TrashEntry[];
  busy: boolean;
  notice?: Notice | undefined;
  onRestore: (name: string) => void;
  /** Optional handler to restore under a different slug; omitted when unwired. */
  onRestoreAs?: ((name: string, to: string) => void) | undefined;
  onRemove: (name: string) => void;
  onEmpty: () => void;
  onDismissNotice: () => void;
}

const SLUG_PATTERN = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

function validateRestoreSlug(raw: string, originalSlug: string): { slug: string; error: string | null } {
  const slug = raw.trim();

  if (slug === '') {
    return { slug, error: 'Enter a slug to restore to.' };
  }

  if (!SLUG_PATTERN.test(slug)) {
    return {
      slug,
      error: 'Use lowercase letters, numbers, and single dashes (for example, roasted-carrots).',
    };
  }

  if (slug === originalSlug) {
    return {
      slug,
      error: 'Choose a different slug, or use Restore to keep the original.',
    };
  }

  return { slug, error: null };
}

/** The trash stamp is an ISO timestamp with punctuation replaced for the filesystem. */
function formatDeletedAt(stamp: string | null): string {
  if (stamp === null) return '';

  const match = /^(\d{4}-\d{2}-\d{2})T(\d{2})-(\d{2})/.exec(stamp);
  return match === null ? stamp : `${match[1]} ${match[2]}:${match[3]}`;
}

/**
 * Soft-deleted recipes. This is the only place in the interface that destroys
 * content for good, so the actions are labelled as permanent rather than
 * relying on the word "delete" alone.
 */
export function TrashPanel({
  entries,
  busy,
  notice,
  onRestore,
  onRestoreAs,
  onRemove,
  onEmpty,
  onDismissNotice,
}: Props) {
  const idPrefix = useId();
  const inputRef = useRef<HTMLInputElement | null>(null);
  const triggerRefs = useRef<Map<string, HTMLButtonElement | null>>(new Map());
  const focusTriggerFor = useRef<string | null>(null);

  const [activeName, setActiveName] = useState<string | null>(null);
  const [slugDraft, setSlugDraft] = useState('');
  const [localError, setLocalError] = useState<string | null>(null);

  // Close the inline form if its entry disappears (for example, after a
  // successful restore or permanent deletion).
  useEffect(() => {
    if (activeName !== null && !entries.some((entry) => entry.name === activeName)) {
      setActiveName(null);
      setSlugDraft('');
      setLocalError(null);
    }
  }, [entries, activeName]);

  // Move focus into the inline input when opening, and return it to the
  // trigger button when cancelling.
  useEffect(() => {
    if (activeName !== null) {
      inputRef.current?.focus();
      inputRef.current?.select();
      return;
    }

    const restoreFocusTo = focusTriggerFor.current;
    if (restoreFocusTo !== null) {
      focusTriggerFor.current = null;
      triggerRefs.current.get(restoreFocusTo)?.focus();
    }
  }, [activeName]);

  function openRestoreAs(entry: TrashEntry): void {
    setActiveName(entry.name);
    setSlugDraft(entry.slug);
    setLocalError(null);
  }

  function closeRestoreAs(name: string): void {
    focusTriggerFor.current = name;
    setActiveName(null);
    setSlugDraft('');
    setLocalError(null);
  }

  function handleSubmit(event: FormEvent<HTMLFormElement>, entry: TrashEntry): void {
    event.preventDefault();
    if (busy || onRestoreAs === undefined) return;

    const { slug, error } = validateRestoreSlug(slugDraft, entry.slug);
    if (error !== null) {
      setLocalError(error);
      inputRef.current?.focus();
      return;
    }

    setLocalError(null);
    // Keep the form open until the entry leaves the list so a server error
    // preserves what the user typed for quick correction.
    onRestoreAs(entry.name, slug);
  }

  function handleFormKeyDown(event: KeyboardEvent<HTMLFormElement>, name: string): void {
    if (event.key !== 'Escape') return;
    event.preventDefault();
    event.stopPropagation();
    closeRestoreAs(name);
  }

  const formId = `${idPrefix}-restore-form`;
  const inputId = `${idPrefix}-restore-slug`;
  const hintId = `${idPrefix}-restore-hint`;
  const errorId = `${idPrefix}-restore-error`;

  return (
    <details className="trash">
      <summary>
        <svg className="icon" viewBox="0 0 24 24" aria-hidden="true">
          <path d="M3 6h18M9 6V3h6v3M6 6l1 15h10l1-15M10 10v7m4-7v7" />
        </svg>
        Trash ({entries.length})
        <svg className="icon trash__chevron" viewBox="0 0 24 24" aria-hidden="true">
          <path d="m6 15 6-6 6 6" />
        </svg>
      </summary>

      {notice !== undefined && <NoticeBanner notice={notice} onDismiss={onDismissNotice} />}

      {entries.length === 0 ? (
        <p className="empty">Nothing deleted.</p>
      ) : (
        <>
          <ul className="trash__list">
            {entries.map((entry) => {
              const isEditing = onRestoreAs !== undefined && activeName === entry.name;
              const previewSlug = slugDraft.trim() === '' ? '…' : slugDraft.trim();

              return (
                <li className="trash__item" key={entry.name}>
                  <div className="trash__row">
                    <span className="trash__slug mono" title={entry.slug}>{entry.slug}</span>
                    <span className="trash__time">{formatDeletedAt(entry.deletedAt)}</span>
                  </div>

                  <div className="trash__actions">
                    <button
                      type="button"
                      className="button button--compact"
                      disabled={busy}
                      aria-label={`Restore ${entry.slug}`}
                      title={`Restore ${entry.slug}`}
                      onClick={() => onRestore(entry.name)}
                    >
                      Restore
                    </button>
                    {onRestoreAs !== undefined && (
                      <button
                        ref={(element) => {
                          if (element === null) triggerRefs.current.delete(entry.name);
                          else triggerRefs.current.set(entry.name, element);
                        }}
                        type="button"
                        className="button button--compact"
                        disabled={busy}
                        aria-expanded={isEditing}
                        aria-controls={isEditing ? formId : undefined}
                        aria-label={`Use a new slug to restore ${entry.slug}`}
                        title={`Use a new slug to restore ${entry.slug}`}
                        onClick={() =>
                          isEditing ? closeRestoreAs(entry.name) : openRestoreAs(entry)
                        }
                      >
                        New slug
                      </button>
                    )}
                    <button
                      type="button"
                      className="icon-button icon-button--danger"
                      disabled={busy}
                      aria-label={`Permanently delete ${entry.slug}`}
                      title={`Permanently delete ${entry.slug}`}
                      onClick={() => onRemove(entry.name)}
                    >
                      ×
                    </button>
                  </div>

                  {isEditing && (
                    <form
                      id={formId}
                      className="trash__restore-form"
                      noValidate
                      aria-label={`Restore ${entry.slug} under a new slug`}
                      onSubmit={(event) => handleSubmit(event, entry)}
                      onKeyDown={(event) => handleFormKeyDown(event, entry.name)}
                    >
                      <div className={localError === null ? 'field' : 'field field--invalid'}>
                        <label htmlFor={inputId}>New slug for {entry.slug}</label>
                        <input
                          ref={inputRef}
                          id={inputId}
                          type="text"
                          value={slugDraft}
                          placeholder="new-recipe-slug"
                          disabled={busy}
                          spellCheck={false}
                          autoComplete="off"
                          aria-invalid={localError !== null}
                          aria-describedby={localError === null ? hintId : `${hintId} ${errorId}`}
                          onChange={(event) => {
                            setSlugDraft(event.target.value);
                            if (localError !== null) setLocalError(null);
                          }}
                        />
                        {localError !== null && (
                          <span id={errorId} className="field__error" role="alert">
                            {localError}
                          </span>
                        )}
                        <span id={hintId} className="field__hint">
                          Lowercase letters, numbers, and dashes. Publishes at{' '}
                          <span className="mono">/recipes/{previewSlug}/</span>.
                        </span>
                      </div>

                      <div className="trash__restore-actions">
                        <button
                          type="submit"
                          className="button button--compact button--primary"
                          disabled={busy}
                        >
                          Confirm restore
                        </button>
                        <button
                          type="button"
                          className="button button--compact"
                          disabled={busy}
                          onClick={() => closeRestoreAs(entry.name)}
                        >
                          Cancel
                        </button>
                      </div>
                    </form>
                  )}
                </li>
              );
            })}
          </ul>

          <button
            type="button"
            className="button button--danger button--compact"
            disabled={busy}
            onClick={onEmpty}
          >
            Empty trash
          </button>

          <p className="field__hint">
            This permanently deletes every recipe in Trash.
          </p>
        </>
      )}
    </details>
  );
}
