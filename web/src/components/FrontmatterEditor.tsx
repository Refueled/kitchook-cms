import { useEffect, useRef, useState, type ChangeEvent, type ReactNode } from 'react';
import type { RecipeDifficulty, RecipeStatus } from '../types.ts';
import type { FormError, RecipeFormState } from '../form.ts';
import { NoticeBanner, type Notice, type NoticeScope } from './NoticeBanner.tsx';
import { TokenListInput } from './TokenListInput.tsx';

interface Props {
  /** The recipe directory name, which is also its published URL. */
  slug: string;
  form: RecipeFormState;
  images: string[];
  disabled: boolean;
  /** False while there are unsaved edits, which would be lost by renaming. */
  canRename: boolean;
  errors: FormError[];
  notices: Partial<Record<NoticeScope, Notice>>;
  imageUrlFor: (name: string) => string;
  onChange: (next: RecipeFormState) => void;
  onUpload: (file: File) => void;
  onRename: (to: string) => void;
  onDeleteImage: (name: string) => void;
  onDismissNotice: (scope: NoticeScope) => void;
  /** Keep the body directly under the title, not after all the metadata. */
  children?: ReactNode;
}

const STATUSES: RecipeStatus[] = ['active', 'draft', 'archived'];
const DIFFICULTIES: RecipeDifficulty[] = ['easy', 'medium', 'hard'];
const TIMES = [
  ['prepMinutes', 'Prep minutes'],
  ['cookMinutes', 'Cook minutes'],
  ['totalMinutes', 'Total minutes'],
] as const;
const LISTS = [
  ['tags', 'Tags', 'chicken, weeknight'],
  ['categories', 'Categories', 'dinner, dessert'],
  ['cuisine', 'Cuisine', 'indian, mexican'],
  ['meal', 'Meal', 'lunch, dinner'],
  ['aliases', 'Aliases', 'Alternate names for search'],
] as const;

export function FrontmatterEditor({
  slug, form, images, disabled, canRename, errors, notices, imageUrlFor,
  onChange, onUpload, onRename, onDeleteImage, onDismissNotice, children,
}: Props) {
  const fileInput = useRef<HTMLInputElement>(null);
  const [slugDraft, setSlugDraft] = useState(slug);
  useEffect(() => setSlugDraft(slug), [slug]);

  function set<K extends keyof RecipeFormState>(key: K, value: RecipeFormState[K]): void {
    onChange({ ...form, [key]: value });
  }

  function handleFile(event: ChangeEvent<HTMLInputElement>): void {
    const file = event.target.files?.[0];
    if (file !== undefined) onUpload(file);
    event.target.value = '';
  }

  function fieldError(key: keyof RecipeFormState) {
    const message = errors.find(problem => problem.field === key)?.message;
    const id = `fm-${key}-error`;
    return {
      className: message ? 'field field--invalid' : 'field',
      attributes: { 'aria-invalid': Boolean(message), 'aria-describedby': message ? id : undefined },
      feedback: message && <span className="field__error" id={id}>{message}</span>,
    };
  }

  const titleError = fieldError('title');
  const imageMissing = form.image !== '' && !images.includes(form.image);
  const nextSlug = slugDraft.trim();

  return (
    <div className="recipe-layout">
      <div className="recipe-writing panel">
        <section className="section recipe-intro" id="recipe-details" tabIndex={-1}>
          <h1 className="sr-only">{form.title || slug}</h1>
          <div className={titleError.className}>
            <label htmlFor="fm-title">Title</label>
            <textarea
              id="fm-title"
              rows={1}
              required
              value={form.title}
              placeholder="Recipe title"
              disabled={disabled}
              {...titleError.attributes}
              onKeyDown={event => {
                if (event.key !== 'Enter' || event.nativeEvent.isComposing) return;
                event.preventDefault();
                document.getElementById('fm-description')?.focus();
              }}
              onChange={event => set('title', event.target.value.replace(/[\r\n]+/g, ' '))}
            />
            {titleError.feedback}
          </div>
          <div className="field">
            <label htmlFor="fm-description">Description</label>
            <textarea
              id="fm-description"
              rows={2}
              value={form.description}
              placeholder="Add a short introduction for cards and search results…"
              disabled={disabled}
              onChange={event => set('description', event.target.value)}
            />
          </div>
          <div className="grid time-fields" role="group" aria-label="Time and servings">
            <div className="field">
              <label htmlFor="fm-servings">Servings</label>
              <input id="fm-servings" type="text" value={form.servings} placeholder="e.g. 4"
                disabled={disabled} onChange={event => set('servings', event.target.value)} />
            </div>
            {TIMES.map(([key, label]) => {
              const error = fieldError(key);
              return (
                <div className={error.className} key={key}>
                  <label htmlFor={`fm-${key}`}>{label}</label>
                  <input id={`fm-${key}`} type="text" inputMode="numeric"
                    value={form[key]} disabled={disabled} placeholder="—" {...error.attributes}
                    onChange={event => set(key, event.target.value)} />
                  {error.feedback}
                </div>
              );
            })}
          </div>
        </section>
        {children}
      </div>

      <aside className="recipe-meta" aria-label="Recipe settings">
        <section className="panel section" id="publishing" tabIndex={-1}>
          <div className="section-heading">
            <h2 className="section__title">Publishing</h2>
            <label className="favorite-toggle">
              <input type="checkbox" checked={form.favorite} disabled={disabled}
                onChange={event => set('favorite', event.target.checked)} />
              <svg className="icon" viewBox="0 0 24 24" aria-hidden="true">
                <path d="m12 2 3 6.5 7 1-5 5 1.2 7L12 18l-6.2 3.5L7 14.5l-5-5 7-1Z" />
              </svg>
              Favorite
            </label>
          </div>
          <div className="grid grid--2">
            <div className="field">
              <label htmlFor="fm-status">Status</label>
              <select id="fm-status" value={form.status} disabled={disabled} aria-describedby="status-hint"
                onChange={event => set('status', event.target.value as RecipeStatus)}>
                {STATUSES.map(value => <option key={value} value={value}>{value}</option>)}
              </select>
            </div>
            <div className="field">
              <label htmlFor="fm-difficulty">Difficulty</label>
              <select id="fm-difficulty" value={form.difficulty} disabled={disabled}
                onChange={event => set('difficulty', event.target.value as '' | RecipeDifficulty)}>
                <option value="">Not set</option>
                {DIFFICULTIES.map(value => <option key={value} value={value}>{value}</option>)}
              </select>
            </div>
          </div>
          <p className="field__hint" id="status-hint">Only active recipes appear on your site.</p>
        </section>

        <section className="panel section" id="images" tabIndex={-1}>
          <div className="section-heading">
            <h2 className="section__title">Images</h2>
            <input ref={fileInput} type="file" hidden disabled={disabled}
              accept="image/png,image/jpeg,image/webp,image/avif,image/gif"
              aria-label="Upload image file" onChange={handleFile} />
            <button type="button" className="button button--compact" disabled={disabled}
              onClick={() => fileInput.current?.click()}>
              <svg className="icon" viewBox="0 0 24 24" aria-hidden="true">
                <path d="m7 8 5-5 5 5m-5-5v12M4 14v6h16v-6" />
              </svg>
              Upload image
            </button>
          </div>
          {notices.images && <NoticeBanner notice={notices.images} onDismiss={() => onDismissNotice('images')} />}
          {imageMissing && (
            <p className="section__note">
              <strong>{form.image}</strong> is missing from the recipe folder. Upload it again or choose another picture.
            </p>
          )}
          <ul className="image-list">
            {imageMissing && (
              <li className="image-row">
                <span className="image-row__name mono">{form.image}</span>
                <span className="badge badge--problem">Missing</span>
              </li>
            )}
            {images.map(name => {
              const active = form.image === name;
              return (
                <li className={`image-row${active ? ' image-row--active' : ''}`} key={name}>
                  <img className="image-thumb" src={imageUrlFor(name)} alt="" />
                  <span className="image-row__name mono" title={name}>{name}</span>
                  {active ? (
                    <span className="badge badge--active">Recipe image</span>
                  ) : (
                    <button type="button" className="button button--compact" disabled={disabled}
                      onClick={() => set('image', name)}>Use</button>
                  )}
                  <button type="button" className="icon-button icon-button--danger" disabled={disabled || active}
                    aria-label={`Delete ${name}`}
                    title={active ? 'Clear and save the recipe image before deleting this file' : `Delete ${name} permanently`}
                    onClick={() => onDeleteImage(name)}>×</button>
                </li>
              );
            })}
          </ul>
          {images.length === 0 && !imageMissing && (
            <div className="image-placeholder">
              <svg className="icon" viewBox="0 0 24 24" aria-hidden="true">
                <rect x="3" y="3" width="18" height="18" rx="3" />
                <circle cx="9" cy="9" r="1.5" /><path d="m4 19 5-5 3 3 4-6 5 6" />
              </svg>
              Add a photo for cards and search results.
            </div>
          )}
          <button type="button" className="button button--quiet button--compact clear-image"
            disabled={disabled || !form.image} onClick={() => set('image', '')}>Clear recipe image</button>
        </section>

        <section className="panel section" id="tags" tabIndex={-1}>
          <h2 className="section__title">Tags and cuisine</h2>
          <p className="section__note" id="token-hint">Press Enter or comma to add a value.</p>
          <div className="grid tag-fields">
            {LISTS.map(([key, label, placeholder]) => (
              <TokenListInput key={key} label={label} values={form[key]} disabled={disabled}
                describedBy="token-hint" placeholder={placeholder} onChange={values => set(key, values)} />
            ))}
          </div>
        </section>

        <section className="panel section" id="source" tabIndex={-1}>
          <h2 className="section__title">Source and dates</h2>
          <div className="grid source-fields">
            <div className="field">
              <label htmlFor="fm-source-name">Source name</label>
              <input id="fm-source-name" type="text" value={form.sourceName} disabled={disabled}
                onChange={event => set('sourceName', event.target.value)} />
            </div>
            <div className="field">
              <label htmlFor="fm-source-url">Source link</label>
              <input id="fm-source-url" type="url" value={form.sourceUrl} placeholder="https://example.com/recipe"
                disabled={disabled} onChange={event => set('sourceUrl', event.target.value)} />
            </div>
            <div className="field">
              <label htmlFor="fm-created">Created</label>
              <input id="fm-created" type="date" value={form.created} disabled={disabled}
                onChange={event => set('created', event.target.value)} />
            </div>
            <div className="field">
              <label htmlFor="fm-updated">Updated</label>
              <input id="fm-updated" type="date" value={form.updated} disabled={disabled}
                aria-describedby="updated-hint" onChange={event => set('updated', event.target.value)} />
              <span className="field__hint" id="updated-hint">Set manually, not on save.</span>
            </div>
          </div>
        </section>

        <section className="panel section" id="address" tabIndex={-1}>
          <h2 className="section__title">Basics</h2>
          {notices.identity && <NoticeBanner notice={notices.identity} onDismiss={() => onDismissNotice('identity')} />}
          <div className="field">
            <label htmlFor="fm-slug">Address</label>
            <div className="field-group">
              <input id="fm-slug" type="text" value={slugDraft} disabled={disabled}
                spellCheck={false} autoCapitalize="none" aria-describedby="address-help"
                onChange={event => setSlugDraft(event.target.value)} />
              <button type="button" className="button button--compact"
                disabled={disabled || !canRename || nextSlug === slug || !nextSlug}
                onClick={() => onRename(nextSlug)}>Rename</button>
            </div>
            <span className="field__hint" id="address-help">
              The address of this recipe on your site:{' '}
              <span className="mono">/recipes/{nextSlug || '…'}/</span>. Changing it breaks existing links.
              {!canRename && ' Save your other changes first.'}
            </span>
          </div>
        </section>
      </aside>
    </div>
  );
}
