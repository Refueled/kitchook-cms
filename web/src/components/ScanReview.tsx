import { useId, useRef, useState, type ChangeEvent, type FormEvent } from 'react';
import type { ScanDraft, ScanResult } from '../scan.ts';
import './ScanReview.css';

const SLUG_PATTERN = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

function suggestSlug(title: string): string {
  return title.normalize('NFKD').replace(/\p{M}/gu, '').toLowerCase()
    .replace(/['’]/g, '').replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
}

function singleLine(text: string): string {
  return text.replace(/[\r\n]+/g, ' ').trim();
}

// The draft renderer supplies list markers. Only peel them off the scan, never
// the user's edits. A bare number, fraction or decimal can be a quantity.
function editableLines(items: string[]): string {
  return items.map((item) => singleLine(item)
    .replace(/^(?:[•◦‣▪●]\s*|[-+*–—]\s+)/, '')
    .replace(/^(?:\d+[.)]|\(\d+\))\s+/, '')
    .replace(/^step\s+\d+\s*[:.)–—-]\s*/i, '')).join('\n');
}

function lines(text: string): string[] {
  return text.split('\n').map((line) => line.trim()).filter(Boolean);
}

function SourcePages({ pages }: Pick<ScanResult, 'pages'>) {
  const id = useId();
  const [index, setIndex] = useState(0);
  const [original, setOriginal] = useState(true);
  const [zoom, setZoom] = useState(100);
  const page = pages[index];
  if (!page) return <p className="notice notice--warning">No source pages available to verify.</p>;

  return (
    <section className="scan-review__source" aria-labelledby={`${id}-heading`}>
      <div className="scan-review__row">
        <h3 id={`${id}-heading`} className="section__title">Source</h3>
        <div className="scan-review__controls">
          {pages.length > 1 && (
            <button type="button" className="icon-button" aria-label="Previous page"
              disabled={index === 0} onClick={() => setIndex(index - 1)}>←</button>
          )}
          <span aria-live="polite" aria-atomic="true">Page {index + 1} of {pages.length}</span>
          {pages.length > 1 && (
            <button type="button" className="icon-button" aria-label="Next page"
              disabled={index === pages.length - 1} onClick={() => setIndex(index + 1)}>→</button>
          )}
        </div>
      </div>
      <div className="scan-review__row">
        <div className="mode-toggle" role="group" aria-label="Source view">
          <button type="button" className="mode-toggle__option" aria-controls={id}
            aria-pressed={original} onClick={() => setOriginal(true)}>Original</button>
          <button type="button" className="mode-toggle__option" aria-controls={id}
            aria-pressed={!original} onClick={() => setOriginal(false)}>Transcription</button>
        </div>
        {original && (
          <div className="scan-review__controls" role="group" aria-label="Image zoom">
            <button type="button" className="icon-button" aria-label="Zoom out"
              disabled={zoom <= 50} onClick={() => setZoom(zoom - 25)}>−</button>
            <button type="button" className="scan-review__zoom" title="Reset zoom to fit width"
              aria-label={`Reset zoom (currently ${zoom}%)`} aria-live="polite"
              onClick={() => setZoom(100)}>{zoom}%</button>
            <button type="button" className="icon-button" aria-label="Zoom in"
              disabled={zoom >= 300} onClick={() => setZoom(zoom + 25)}>+</button>
          </div>
        )}
      </div>
      <div className="scan-review__viewport" id={id} key={`${index}-${original}`} tabIndex={0}
        role="region" aria-label={`${original ? 'Original' : 'Transcription of'} page ${index + 1}`}>
        {original ? (
          <img src={page.preview} alt={`Original page ${index + 1}`} style={{ width: `${zoom}%` }} />
        ) : (
          <pre>{page.transcription || 'No transcription available for this page.'}</pre>
        )}
      </div>
    </section>
  );
}

interface FieldProps {
  label: string;
  value: string;
  onChange: (value: string) => void;
  disabled: boolean;
  hint?: string;
  error?: string;
  rows?: number;
  optional?: boolean;
  autoFocus?: boolean;
  autoCapitalize?: string;
  spellCheck?: boolean;
}

function Field({ label, hint, error, rows, optional, onChange, ...input }: FieldProps) {
  const id = useId();
  const control = {
    ...input,
    id,
    required: !optional,
    'aria-invalid': !!error,
    'aria-describedby': error ? `${id}-error` : hint ? `${id}-hint` : undefined,
    onChange: (event: ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) => onChange(event.target.value),
  };
  return (
    <div className={error ? 'field field--invalid' : 'field'}>
      <div className="scan-review__row">
        <label className="field__label" htmlFor={id}>{label}</label>
        {hint && <span id={`${id}-hint`} className="field__hint">{hint}</span>}
      </div>
      {rows ? <textarea {...control} rows={rows} /> : <input {...control} type="text" />}
      {error && <span id={`${id}-error`} className="field__error">{error}</span>}
    </div>
  );
}

interface Group {
  id: number;
  name: string;
  ingredients: string;
}

function initialFields(recipe: ScanResult['recipe']) {
  const groups = recipe.ingredientGroups.map(({ name, ingredients }, id) => ({
    id,
    name: singleLine(name ?? ''),
    ingredients: editableLines(ingredients.map((item) => item.sourceText)),
  }));
  if (!groups.length) groups.push({ id: 0, name: '', ingredients: '' });
  return {
    title: singleLine(recipe.title.value),
    customSlug: null as string | null,
    groups,
    instructions: editableLines(recipe.instructions.map((step) => step.sourceText)),
    notes: editableLines(recipe.notes),
  };
}

export function ScanReview({ result, busy, onCreate }: {
  result: ScanResult;
  busy: boolean;
  onCreate: (draft: ScanDraft) => void;
}) {
  const id = useId();
  const [fields, setFields] = useState(() => initialFields(result.recipe));
  const [verified, setVerified] = useState(false);
  const nextGroupId = useRef(fields.groups.length);
  const addGroup = useRef<HTMLButtonElement>(null);
  const { title, customSlug, groups, instructions, notes } = fields;
  const slug = customSlug ?? suggestSlug(title);
  const validSlug = SLUG_PATTERN.test(slug.trim());
  const complete = !!(title.trim() && validSlug && instructions.trim() && groups.every((g) => g.ingredients.trim()));
  const canCreate = !busy && verified && complete && result.pages.length > 0;

  function edit(changes: Partial<typeof fields>) {
    setFields({ ...fields, ...changes });
    setVerified(false);
  }

  function editGroup(group: Group) {
    edit({ groups: groups.map((current) => current.id === group.id ? group : current) });
  }

  function create(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!canCreate) return;
    onCreate({
      title: title.trim(),
      slug: slug.trim(),
      ingredientGroups: groups.map(({ name, ingredients }) => ({
        name: name.trim() || null,
        ingredients: lines(ingredients),
      })),
      instructions: lines(instructions),
      notes: lines(notes),
    });
  }

  return (
    <div className="scan-review">
      <SourcePages pages={result.pages} />
      <form className="scan-review__draft grid" aria-labelledby={id} aria-busy={busy} noValidate onSubmit={create}>
        <div>
          <h3 className="section__title" id={id}>Recipe draft</h3>
          <p className="section__note">Check quantities, times and temperatures against each original page.</p>
        </div>
        {result.recipe.warnings.length > 0 && (
          <div className="notice notice--warning" role="note" aria-label="Scan warnings">
            <div className="notice__body">
              <strong>Scan warnings</strong>
              <ul>
                {result.recipe.warnings.map((warning, index) => <li key={index}>{warning}</li>)}
              </ul>
            </div>
          </div>
        )}
        <div className="grid grid--2">
          <Field label="Title" value={title} disabled={busy} onChange={(title) => edit({ title })}
            error={title.trim() ? '' : 'Enter a title.'} />
          <Field label="Slug" value={slug} disabled={busy} spellCheck={false} autoCapitalize="none"
            onChange={(customSlug) => edit({ customSlug })}
            error={validSlug ? '' : 'Use lowercase letters, numbers and single dashes.'} />
        </div>
        {groups.map((group, index) => (
          <fieldset className="group scan-review__group" key={group.id}>
            <legend className="field__label">Ingredient group {index + 1}</legend>
            <div className="scan-review__heading">
              <Field label="Group heading" hint="Optional" optional value={group.name} disabled={busy}
                autoFocus={group.id >= Math.max(1, result.recipe.ingredientGroups.length)}
                onChange={(name) => editGroup({ ...group, name })} />
              {groups.length > 1 && (
                <button type="button" className="button button--compact" disabled={busy}
                  aria-label={`Remove group ${index + 1}`} onClick={() => {
                    edit({ groups: groups.filter((current) => current.id !== group.id) });
                    addGroup.current?.focus();
                  }}>Remove group</button>
              )}
            </div>
            <Field label="Ingredients" hint="One ingredient per line" value={group.ingredients} disabled={busy}
              rows={Math.min(10, Math.max(3, group.ingredients.split('\n').length))}
              error={group.ingredients.trim() ? '' : 'Enter at least one ingredient.'}
              onChange={(ingredients) => editGroup({ ...group, ingredients })} />
          </fieldset>
        ))}
        <button ref={addGroup} type="button" className="button button--compact scan-review__add"
          disabled={busy} onClick={() => edit({ groups: [...groups, {
            id: nextGroupId.current++, name: '', ingredients: '',
          }] })}>Add group</button>
        <Field label="Instructions" hint="One step per line" value={instructions} disabled={busy}
          rows={Math.min(12, Math.max(5, instructions.split('\n').length))}
          error={instructions.trim() ? '' : 'Enter at least one step.'}
          onChange={(instructions) => edit({ instructions })} />
        <Field label="Notes" hint="Optional · One note per line" optional value={notes} disabled={busy}
          rows={3} onChange={(notes) => edit({ notes })} />
        <div className="scan-review__actions">
          {!complete && <span className="field__hint" role="status">Complete the highlighted fields before creating a draft.</span>}
          <label className={`toggle-option${verified ? ' toggle-option--on' : ''}`}>
            <input type="checkbox" checked={verified} required disabled={busy || !result.pages.length}
              onChange={(event) => setVerified(event.target.checked)} />
            I verified this draft against the source pages.
          </label>
          <button type="submit" className="button button--primary" disabled={!canCreate}>
            {busy ? 'Creating…' : 'Create draft'}
          </button>
        </div>
      </form>
    </div>
  );
}
