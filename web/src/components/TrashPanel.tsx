import type { TrashEntry } from '../types.ts';
import { NoticeBanner, type Notice } from './NoticeBanner.tsx';

interface Props {
  entries: TrashEntry[];
  busy: boolean;
  notice?: Notice | undefined;
  onRestore: (name: string) => void;
  onRemove: (name: string) => void;
  onEmpty: () => void;
  onDismissNotice: () => void;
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
export function TrashPanel({ entries, busy, notice, onRestore, onRemove, onEmpty, onDismissNotice }: Props) {
  return (
    <details className="trash">
      <summary>
        Trash ({entries.length})
      </summary>

      {notice !== undefined && <NoticeBanner notice={notice} onDismiss={onDismissNotice} />}

      {entries.length === 0 ? (
        <p className="empty">Nothing deleted.</p>
      ) : (
        <>
          <ul className="trash__list">
            {entries.map((entry) => (
              <li className="trash__row" key={entry.name}>
                <span className="trash__slug mono">{entry.slug}</span>
                <span className="trash__time">{formatDeletedAt(entry.deletedAt)}</span>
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
                <button
                  type="button"
                  className="icon-button"
                  disabled={busy}
                  aria-label={`Permanently delete ${entry.slug}`}
                  title={`Permanently delete ${entry.slug}`}
                  onClick={() => onRemove(entry.name)}
                >
                  ×
                </button>
              </li>
            ))}
          </ul>

          <button
            type="button"
            className="button"
            disabled={busy}
            onClick={onEmpty}
          >
            Empty trash
          </button>

          <p className="field__hint">
            Permanently deletes it. Only your Git history can bring it back.
          </p>
        </>
      )}
    </details>
  );
}
