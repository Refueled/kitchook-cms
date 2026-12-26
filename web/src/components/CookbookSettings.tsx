import { useEffect, useId, useRef, useState, type ChangeEvent, type FormEvent } from 'react';
import { createPortal } from 'react-dom';
import { ApiError, fetchConfig, saveConfig, type CookbookConfig } from '../api.ts';
import { NoticeBanner, type Notice } from './NoticeBanner.tsx';
import './CookbookSettings.css';

interface Props {
  disabled?: boolean;
  onSaved?: (config: CookbookConfig) => void;
}

interface Editor {
  initial: CookbookConfig;
  draft: CookbookConfig;
  etag: string | null;
  stale?: boolean;
}

interface FieldError {
  field: keyof CookbookConfig;
  message: string;
}

function prepareConfig(draft: CookbookConfig): CookbookConfig | FieldError {
  const title = draft.title.trim();
  const description = draft.description.trim();
  const canonicalOrigin = draft.canonicalOrigin?.trim();
  if (!title) return { field: 'title', message: 'Enter a title.' };
  if (!description) return { field: 'description', message: 'Enter a description.' };
  if (!canonicalOrigin) return { title, description };

  try {
    const url = new URL(canonicalOrigin);
    if (
      (url.protocol === 'https:' || url.protocol === 'http:') &&
      !url.username && !url.password && url.pathname === '/' && !url.search && !url.hash
    ) {
      return { title, description, canonicalOrigin };
    }
  } catch {
    // Give malformed addresses the same guidance as URLs that are not origins.
  }
  return {
    field: 'canonicalOrigin',
    message: 'Use an HTTP or HTTPS address without credentials, a path, a query or a fragment.',
  };
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export function CookbookSettings({ disabled, onSaved }: Props) {
  const id = useId();
  const trigger = useRef<HTMLButtonElement>(null);
  const dialog = useRef<HTMLDialogElement>(null);
  const body = useRef<HTMLDivElement>(null);
  const load = useRef<AbortController | null>(null);
  const [editor, setEditor] = useState<Editor | null>(null);
  const [pending, setPending] = useState<'load' | 'save' | null>(null);
  const [problem, setProblem] = useState<FieldError | null>(null);
  const [notice, setNotice] = useState<Notice | null>(null);

  const busy = pending !== null;
  const dirty = editor !== null && (
    editor.draft.title !== editor.initial.title ||
    editor.draft.description !== editor.initial.description ||
    (editor.draft.canonicalOrigin ?? '') !== (editor.initial.canonicalOrigin ?? '')
  );
  const locked = editor !== null && (editor.stale || !editor.etag);

  useEffect(() => {
    if ((notice || locked) && body.current) body.current.scrollTop = 0;
  }, [notice, locked]);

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
    return !dirty || window.confirm('Discard unsaved changes to your cookbook settings?');
  }

  function close(): void {
    if (pending === 'save' || !canDiscard()) return;
    load.current?.abort();
    dialog.current?.close();
    setPending(null);
    setEditor(null);
    setProblem(null);
    setNotice(null);
    trigger.current?.focus();
  }

  async function reload(): Promise<void> {
    if (busy || !canDiscard()) return;
    const controller = new AbortController();
    load.current = controller;
    setPending('load');
    setNotice(null);
    try {
      const { data, etag } = await fetchConfig(controller.signal);
      // A late read must not replace edits made after closing and reopening.
      if (controller.signal.aborted) return;
      setEditor({ initial: data.config, draft: data.config, etag });
      setProblem(null);
    } catch (error) {
      if (!controller.signal.aborted) {
        setNotice({ kind: 'error', title: 'Could not load settings', detail: messageOf(error) });
      }
    } finally {
      if (!controller.signal.aborted) setPending(null);
    }
  }

  async function save(event: FormEvent<HTMLFormElement>): Promise<void> {
    event.preventDefault();
    if (busy || !dirty || locked || !editor?.etag) return;
    const config = prepareConfig(editor.draft);
    if ('field' in config) {
      setProblem(config);
      document.getElementById(`${id}-${config.field}`)?.focus();
      return;
    }

    setPending('save');
    setNotice(null);
    let saved: CookbookConfig;
    try {
      const { data, etag } = await saveConfig(config, editor.etag);
      saved = data.config;
      setEditor({ initial: saved, draft: saved, etag });
      setNotice({ kind: 'ok', title: 'Cookbook settings saved', detail: null });
    } catch (error) {
      if (error instanceof ApiError && error.isStale) {
        // A retry with a newer tag would replace other people's changes too.
        setEditor({ ...editor, stale: true });
      } else {
        setNotice({ kind: 'error', title: 'Settings not saved', detail: messageOf(error) });
      }
      return;
    } finally {
      setPending(null);
    }
    onSaved?.(saved);
  }

  function field(name: keyof CookbookConfig, label: string, hint?: string) {
    if (editor === null) return null;
    const fieldId = `${id}-${name}`;
    const invalid = problem?.field === name;
    const props = {
      id: fieldId,
      value: editor.draft[name] ?? '',
      disabled: busy,
      readOnly: locked,
      required: name !== 'canonicalOrigin',
      'aria-invalid': invalid,
      'aria-describedby': invalid ? `${fieldId}-error` : hint ? `${fieldId}-hint` : undefined,
      onChange(event: ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) {
        setEditor({ ...editor, draft: { ...editor.draft, [name]: event.target.value } });
        if (invalid) setProblem(null);
        setNotice(null);
      },
    };
    return (
      <div className={invalid ? 'field field--invalid' : 'field'}>
        <div className="cookbook-settings__label">
          <label className="field__label" htmlFor={fieldId}>{label}</label>
          {!props.required && <span className="field__hint">Optional</span>}
        </div>
        {name === 'description' ? (
          <textarea {...props} rows={3} />
        ) : name === 'canonicalOrigin' ? (
          <input {...props} type="url" spellCheck={false} placeholder="https://recipes.example.com" />
        ) : (
          <input {...props} type="text" autoFocus />
        )}
        {invalid && (
          <span className="field__error" id={`${fieldId}-error`} role="alert">
            {problem.message}
          </span>
        )}
        {hint && (
          <span className="field__hint" id={`${fieldId}-hint`}>
            {hint}
          </span>
        )}
      </div>
    );
  }

  return (
    <>
      <button
        ref={trigger}
        type="button"
        className="button button--compact cookbook-settings__trigger"
        disabled={disabled}
        aria-haspopup="dialog"
        aria-controls={id}
        onClick={() => {
          dialog.current?.showModal();
          void reload();
        }}
      >
        <svg aria-hidden="true" className="icon" viewBox="0 0 24 24">
          <path d="M3 7h3m5 0h10M3 17h10m5 0h3" />
          <circle cx="8.5" cy="7" r="2.5" />
          <circle cx="15.5" cy="17" r="2.5" />
        </svg>
        Settings
      </button>
      {createPortal(
        <dialog
          ref={dialog}
          id={id}
          className="cookbook-settings panel"
          aria-labelledby={`${id}-heading`}
          aria-modal="true"
          onCancel={(event) => {
            event.preventDefault();
            close();
          }}
        >
          <div className="cookbook-settings__heading">
            <h2 className="section__title" id={`${id}-heading`}>Cookbook settings</h2>
            <button type="button" className="button button--compact" disabled={pending === 'save'} onClick={close}>
              Close
            </button>
          </div>
          <form noValidate onSubmit={save}>
            <div className="cookbook-settings__body" ref={body}>
              {pending === 'load' && <span role="status">Loading settings…</span>}
              {notice && <NoticeBanner notice={notice} onDismiss={() => setNotice(null)} />}
              {locked && (
                <div className="notice notice--warning" role="alert">
                  {editor.stale
                    ? 'These settings changed somewhere else. Nothing was overwritten. Copy your edits, then reload the latest settings.'
                    : 'The server did not return a version (ETag). Reload the settings before editing.'}
                </div>
              )}
              {field('title', 'Title')}
              {field('description', 'Description')}
              {field(
                'canonicalOrigin',
                'Canonical origin',
                'Enter the public address of your cookbook without a path.',
              )}
            </div>
            <div className="cookbook-settings__actions">
              <button type="button" className="button" disabled={busy} onClick={() => void reload()}>
                <svg aria-hidden="true" className="icon" viewBox="0 0 24 24">
                  <path d="M4 4v6h6M4 10a8 8 0 1 1 1.7 7" />
                </svg>
                Reload
              </button>
              {dirty && !busy && <span className="unsaved">Unsaved</span>}
              <button type="submit" className="button button--primary save-button" disabled={busy || locked || !dirty}>
                {pending === 'save' ? 'Saving…' : 'Save'}
              </button>
            </div>
          </form>
        </dialog>,
        document.body,
      )}
    </>
  );
}
