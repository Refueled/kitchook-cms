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
      <button className="button button--compact" type="button" aria-haspopup="dialog"
        disabled={disabled} onClick={() => setOpen(true)}>Import scan</button>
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

// Unmounting the dialog drops its key, source bytes and generated review.
function ImportSession({ endpoint, onClose, canCreate, onCreated }: SessionProps) {
  const id = useId();
  const dialog = useRef<HTMLDialogElement>(null);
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
    if (error || result) dialog.current?.scrollTo?.(0, 0);
  }, [error, result]);

  function close() {
    if (pending === 'create') return;
    if (pending === 'extract' && !window.confirm('Stop importing? Pages already sent may still be billed.')) return;
    if (result && !window.confirm('Discard this review and all your edits? No draft has been saved.')) return;
    request.current?.abort();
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
    <dialog ref={dialog} aria-labelledby={id} className={`scan-import${result ? ' scan-import--review' : ''}`}
      onCancel={(event) => { event.preventDefault(); close(); }}>
      <div className="scan-import__header">
        <h2 className="section__title" id={id}>{result ? 'Review scan' : 'Import scan'}</h2>
        <button type="button" className="button button--compact" disabled={pending === 'create'} onClick={close}>
          {pending === 'check' || pending === 'extract' ? 'Cancel' : 'Close'}
        </button>
      </div>
      {error && <p role="alert" className="notice notice--error">{error}</p>}
      {!error && available === null && <p role="status">Checking the local importer…</p>}
      {available === false && (
        <div className="scan-import__setup">
          <h3>Connect KitchooK Ingest</h3>
          <p>In the ingest checkout, run <code>uv sync --locked</code>. Set <code>KITCHOOK_INGEST_DIR</code> to its absolute folder path and restart the CMS on <code>127.0.0.1</code>.</p>
          <p>The importer is optional. You can still create and edit recipes without it.</p>
        </div>
      )}
      {available && !result && <>
        <p>Choose one recipe. You’ll compare the extracted text with the original pages before saving a draft.</p>
        <label className={`scan-import__drop${dragging ? ' is-dragging' : ''}`}
          onDragOver={event => { event.preventDefault(); if (!busy) setDragging(true); }}
          onDragLeave={() => setDragging(false)}
          onDrop={event => { event.preventDefault(); setDragging(false); select(event.dataTransfer.files); }}>
          <strong>{file ? file.name : 'Drop a scan here or choose a file'}</strong>
          <span>JPEG, PNG, TIFF or PDF · up to 16 MiB</span>
          <input type="file" disabled={busy} aria-label="Recipe scan" accept={scanExtensions.join(',')}
            onChange={event => {
              if (event.currentTarget.files) select(event.currentTarget.files);
              event.currentTarget.value = '';
            }} />
        </label>
        <fieldset className="scan-import__provider" disabled={busy}>
          <legend>OpenAI-compatible vision provider</legend>
          <label className="field">API base URL
            <input type="url" autoComplete="off" spellCheck={false} placeholder="https://api.openai.com/v1"
              value={provider.baseUrl} onChange={e => update({ baseUrl: e.target.value })} />
          </label>
          <label className="field">Vision model
            <input type="text" autoComplete="off" spellCheck={false} placeholder="Model ID"
              value={provider.model} onChange={e => update({ model: e.target.value })} />
          </label>
          <label className="field">API key
            <input type="password" autoComplete="off" spellCheck={false} value={provider.apiKey}
              onChange={e => update({ apiKey: e.target.value })} />
          </label>
          <span className="field__hint">Use a trusted endpoint. The key goes to that provider through your local CMS and is not saved.</span>
          <div className="scan-import__test">
            <button className="button" type="button" disabled={!configured || busy} onClick={() => void run('check')}>Test vision</button>
            <span role="status">{checked ? 'Vision check passed.' : pending === 'check' ? 'Testing vision…' : 'Tests with a generated image only.'}</span>
          </div>
        </fieldset>
        <label className="scan-import__consent">
          <input type="checkbox" checked={consent} disabled={busy || !configured || !file} onChange={e => setConsent(e.target.checked)} />
          <span>Send all pages of this scan to the selected provider. Each import runs a vision check first. The provider may retain images and charge per request.</span>
        </label>
        <div className="scan-import__actions">
          <span role="status">{pending === 'extract' && 'Checking vision and reading pages…'}</span>
          <button type="button" className="button button--primary" disabled={!file || busy || !consent || !configured}
            onClick={() => void run('extract')}>Extract recipe</button>
        </div>
      </>}
      {result && <ScanReview result={result} busy={busy} onCreate={draft => void create(draft)} />}
    </dialog>
  );
}
