import { useEffect, useId, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { ApiError, checkProvider, createScanDraft, extractScan, scanAvailability } from '../api.ts';
import { scanExtension, scanExtensions, type Provider, type ScanDraft, type ScanResult } from '../scan.ts';
import { ScanReview } from './ScanReview.tsx';
import './ScanImport.css';

interface Props {
  disabled: boolean;
  canCreate: () => boolean;
  onCreated: (slug: string) => void;
}

export function ScanImport({ disabled, canCreate, onCreated }: Props) {
  const [open, setOpen] = useState(false);
  const [endpoint, setEndpoint] = useState({ baseUrl: '', model: '' });
  return (
    <>
      <button className="button button--compact scan-import__trigger" type="button" aria-haspopup="dialog"
        disabled={disabled} onClick={() => setOpen(true)}>
        <svg aria-hidden="true" className="icon" viewBox="0 0 24 24">
          <path d="M3 8V4a1 1 0 0 1 1-1h4m8 0h4a1 1 0 0 1 1 1v4M3 16v4a1 1 0 0 0 1 1h4m8 0h4a1 1 0 0 0 1-1v-4M8 9h8m-8 3h8m-8 3h5" />
        </svg>
        Import scan
      </button>
      {open && createPortal(
        <ImportSession endpoint={endpoint} canCreate={canCreate} onCreated={onCreated}
          onClose={({ baseUrl, model }) => {
            setEndpoint({ baseUrl, model });
            setOpen(false);
          }} />,
        document.body,
      )}
    </>
  );
}

type Endpoint = Omit<Provider, 'apiKey'>;
type SessionProps = Pick<Props, 'canCreate' | 'onCreated'> & {
  endpoint: Endpoint;
  onClose: (endpoint: Endpoint) => void;
};

// The importer returns one result, not a stream of page updates. Keep the
// elapsed clock separate from the live status so it isn't read out every second.
function ElapsedTime() {
  const [seconds, setSeconds] = useState(0);
  useEffect(() => {
    const start = Date.now();
    const timer = window.setInterval(() => setSeconds(Math.floor((Date.now() - start) / 1000)), 1000);
    return () => window.clearInterval(timer);
  }, []);

  return (
    <span className="scan-import__elapsed" role="timer" aria-label="Elapsed time">
      {Math.floor(seconds / 60)}:{String(seconds % 60).padStart(2, '0')}
    </span>
  );
}

// Unmounting the dialog drops its key, source bytes and generated review.
function ImportSession({ endpoint, onClose, canCreate, onCreated }: SessionProps) {
  const id = useId();
  const dialog = useRef<HTMLDialogElement>(null);
  const body = useRef<HTMLDivElement>(null);
  const heading = useRef<HTMLHeadingElement>(null);
  const request = useRef<AbortController | null>(null);
  const [available, setAvailable] = useState<boolean | null>(null);
  const [provider, setProvider] = useState<Provider>({ ...endpoint, apiKey: '' });
  const [file, setFile] = useState<File | null>(null);
  const [consent, setConsent] = useState(false);
  const [checked, setChecked] = useState(false);
  const [dragging, setDragging] = useState(false);
  const [result, setResult] = useState<ScanResult | null>(null);
  const [pending, setPending] = useState<'check' | 'extract' | 'create' | null>(null);
  const [error, setError] = useState('');
  const busy = pending !== null;
  const configured = !!(provider.baseUrl.trim() && provider.model.trim() && provider.apiKey.trim());
  const importing = pending === 'check' || pending === 'extract';
  const host = URL.canParse(provider.baseUrl) ? new URL(provider.baseUrl).host : '';
  const nextStep = !file ? 'Choose one recipe to review before saving a draft.'
    : !configured ? 'Enter the provider details to continue.'
    : !consent ? 'Confirm permission to send the pages.'
    : 'You’ll review the recipe before saving a draft.';

  useEffect(() => {
    const node = dialog.current!;
    node.showModal();
    const controller = new AbortController();
    void scanAvailability(controller.signal).then(({ data }) => {
      if (!controller.signal.aborted) setAvailable(data.available);
    }).catch(() => {
      if (!controller.signal.aborted) setError('Could not check the local importer. Close and try again.');
    });
    return () => {
      controller.abort();
      request.current?.abort();
      node.close();
    };
  }, []);

  useEffect(() => {
    if (!result && !busy) return;
    function warn(event: BeforeUnloadEvent) {
      event.preventDefault();
      event.returnValue = true;
    }
    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  }, [result, busy]);

  useEffect(() => {
    if (result) {
      if (body.current) body.current.scrollTop = 0;
      heading.current?.focus();
    }
  }, [result]);

  useEffect(() => {
    if (error && body.current) body.current.scrollTop = 0;
  }, [error]);

  function close() {
    if (pending === 'create') return;
    if (pending === 'extract' && !window.confirm('Stop importing? Pages already sent may still be billed.')) return;
    if (result && !window.confirm('Discard this review and all your edits? No draft has been saved.')) return;
    request.current?.abort();
    dialog.current?.close();
    onClose(provider);
  }

  function select(files: FileList) {
    if (busy || !files.length) return;
    setConsent(false);
    setFile(null);
    setError('');
    try {
      if (files.length !== 1) throw new Error('Choose a single file containing one recipe.');
      const next = files[0]!;
      scanExtension(next);
      setFile(next);
    } catch (problem) {
      setError((problem as Error).message);
    }
  }

  function update(changes: Partial<Provider>) {
    setProvider({ ...provider, ...changes });
    setChecked(false);
    setConsent(false);
    setError('');
  }

  async function run(action: 'check' | 'extract') {
    if (busy || !configured || (action === 'extract' && (!consent || !file))) return;
    const controller = new AbortController();
    request.current = controller;
    setPending(action);
    setError('');
    setChecked(false);
    try {
      if (action === 'check') {
        await checkProvider(provider, controller.signal);
        setChecked(true);
      } else if (file) {
        const response = await extractScan(provider, file, controller.signal);
        setResult(response.data);
        setProvider({ ...provider, apiKey: '' });
        setFile(null);
      }
    } catch (problem) {
      if (!controller.signal.aborted) setError((problem as Error).message);
    } finally {
      request.current = null;
      setPending(null);
      if (action === 'extract') setConsent(false);
    }
  }

  async function create(draft: ScanDraft) {
    if (busy || !canCreate()) return;
    setPending('create');
    setError('');
    try {
      const { data } = await createScanDraft(draft);
      dialog.current?.close();
      onClose(provider);
      onCreated(data.slug);
    } catch (problem) {
      setError(problem instanceof ApiError && problem.status === 409
        ? 'That slug is already in use. Choose a different slug, verify the draft and try again.'
        : (problem as Error).message);
      setPending(null);
    }
  }

  return (
    <dialog ref={dialog} aria-labelledby={id} aria-describedby={available ? `${id}-step` : undefined}
      className={`scan-import panel${result ? ' scan-import--review' : ''}`}
      onCancel={(event) => { event.preventDefault(); close(); }}>
      <div className="scan-import__header">
        <h2 className="section__title" ref={heading} tabIndex={-1} id={id}>
          {result ? 'Review scan' : 'Import scan'}
        </h2>
        {available && <span id={`${id}-step`} className="scan-import__step">Step {result ? '2' : '1'} of 2</span>}
        <button type="button" className="button button--compact" disabled={pending === 'create'} onClick={close}>
          {importing ? 'Cancel' : 'Close'}
        </button>
      </div>
      <div className="scan-import__body" ref={body}>
        {error && <p role="alert" className="notice notice--error">{error}</p>}
        {!error && available === null && <p role="status">Checking the local importer…</p>}
        {available === false && (
          <div className="scan-import__setup">
            <h3>Connect KitchooK Ingest</h3>
            <p>Scanning needs the optional local importer. You can still write and edit recipes without it.</p>
            <ol>
              <li>Run <code>uv sync --locked</code> in a trusted copy of the ingest project.</li>
              <li>Set <code>KITCHOOK_INGEST_DIR</code> to the project’s absolute folder path.</li>
              <li>Restart the CMS on <code>127.0.0.1</code> and open Import scan again.</li>
            </ol>
          </div>
        )}
        {available && !result && (
          <div className="scan-import__options">
            <label className={`scan-import__drop${dragging ? ' is-dragging' : ''}${file ? ' has-file' : ''}`}
              onDragOver={event => { event.preventDefault(); if (!busy) setDragging(true); }}
              onDragLeave={() => setDragging(false)}
              onDrop={event => { event.preventDefault(); setDragging(false); select(event.dataTransfer.files); }}>
              <svg aria-hidden="true" width="40" height="44" viewBox="0 0 40 44" fill="none"
                stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round">
                <path d="M8 3h16l10 10v26a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2Z" />
                <path d="M24 3v10h10Z" fill="var(--apricot)" />
                <path d="M13 19h14m-14 5h14m-14 5h7" />
                {file && <path d="m22 33 3 3 5-6" strokeWidth="2" />}
              </svg>
              <span id={`${id}-file`} aria-live="polite">
                <strong>{file ? <bdi>{file.name}</bdi> : 'Drop a scan here'}</strong>
                {file ? `${Math.ceil(file.size / 1024).toLocaleString()} KiB` : 'JPEG, PNG, TIFF or PDF · Up to 16 MiB'}
              </span>
              <span className="scan-import__pick">{file ? 'Choose another file' : 'Choose a file'}</span>
              <input type="file" disabled={busy} aria-label="Recipe scan" aria-describedby={`${id}-file`}
                accept={scanExtensions.join(',')} onChange={event => {
                  if (event.currentTarget.files) select(event.currentTarget.files);
                  event.currentTarget.value = '';
                }} />
            </label>
            <fieldset className="scan-import__provider" disabled={busy}>
              <legend>Vision provider <span>OpenAI-compatible</span></legend>
              <label className="field">
                <span className="field__label">API base URL</span>
                <input type="url" required autoComplete="off" spellCheck={false} placeholder="https://api.openai.com/v1"
                  value={provider.baseUrl} onChange={e => update({ baseUrl: e.target.value })} />
              </label>
              <label className="field">
                <span className="field__label">Vision model</span>
                <input type="text" required autoComplete="off" autoCapitalize="none" spellCheck={false} placeholder="Model ID"
                  value={provider.model} onChange={e => update({ model: e.target.value })} />
              </label>
              <label className="field">
                <span className="field__label">API key</span>
                <input type="password" required autoComplete="off" spellCheck={false} value={provider.apiKey}
                  aria-describedby={`${id}-privacy`} onChange={e => update({ apiKey: e.target.value })} />
              </label>
              <span className="field__hint" id={`${id}-privacy`}>
                Use a provider you trust. Your local CMS sends the key to that provider without saving it.
              </span>
              <div className="scan-import__test">
                <button className="button button--compact" type="button" disabled={!configured || busy}
                  aria-describedby={`${id}-test`} onClick={() => void run('check')}>Test vision</button>
                <span id={`${id}-test`} role="status" className={checked ? 'is-checked' : undefined}>
                  {checked ? 'Vision check passed.' : 'Optional. Sends a generated image, never your scan.'}
                </span>
              </div>
            </fieldset>
            <label className="scan-import__consent">
              <input type="checkbox" checked={consent} disabled={busy || !configured || !file}
                onChange={e => setConsent(e.target.checked)} />
              <span>
                <strong>Send all pages of this scan to {host ? <bdi>{host}</bdi> : 'the selected provider'}.</strong>
                Each import runs a new vision check first. The provider may retain images and charge for the check and each page.
              </span>
            </label>
          </div>
        )}
        {result && <ScanReview result={result} busy={busy} onCreate={draft => void create(draft)} />}
      </div>
      {available && !result && (
        <div className="scan-import__actions">
          <div className="scan-import__status" role="status">
            {importing ? (
              <>
                <strong>{pending === 'check' ? 'Testing vision…' : 'Checking vision and reading pages…'}</strong>
                Keep this window open. This can take up to five minutes.
              </>
            ) : nextStep}
          </div>
          {importing ? <ElapsedTime /> : (
            <button type="button" className="button button--primary" disabled={!file || !consent || !configured}
              onClick={() => void run('extract')}>
              Extract recipe
              <svg aria-hidden="true" className="icon" viewBox="0 0 24 24">
                <path d="M4 12h16m-6-6 6 6-6 6" />
              </svg>
            </button>
          )}
        </div>
      )}
    </dialog>
  );
}
