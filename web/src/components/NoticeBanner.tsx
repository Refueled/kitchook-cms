/**
 * Messages are placed where the thing they are about lives, rather than all of
 * them at the top of a long scrolling editor. A failed image upload belongs to
 * the images section; a save result belongs to the page.
 */
export type NoticeScope = 'page' | 'identity' | 'images' | 'trash' | 'recipes';

export interface Notice {
  kind: 'ok' | 'error' | 'warning';
  title: string;
  detail: string | null;
}

export interface NoticeProps {
  notice: Notice;
  onDismiss: () => void;
  /** `page` sits under the editor header; `inline` sits inside a section. */
  placement?: 'page' | 'inline';
}

export function NoticeBanner({ notice, onDismiss, placement = 'inline' }: NoticeProps) {
  return (
    <div
      className={`notice notice--${notice.kind} notice--${placement}`}
      // An error is announced straight away; a confirmation can wait its turn.
      role={notice.kind === 'ok' ? 'status' : 'alert'}
    >
      <svg className="icon notice__icon" viewBox="0 0 24 24" aria-hidden="true">
        <circle cx="12" cy="12" r="9" />
        <path d={notice.kind === 'ok' ? 'm8 12 3 3 5-6' : 'M12 7.5V13m0 3.5v.1'} />
      </svg>
      <span className="notice__body">
        <span className="notice__title">{notice.title}</span>
        {notice.detail !== null && <span>{notice.detail}</span>}
      </span>
      <button type="button" className="icon-button notice__dismiss" aria-label="Dismiss" onClick={onDismiss}>
        ×
      </button>
    </div>
  );
}
