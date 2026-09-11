import { useEffect, useRef, useState, type ChangeEvent } from 'react';
import type { RecipeDifficulty, RecipeStatus } from '../types.ts';
import type { RecipeFormState } from '../form.ts';
import { TokenListInput } from './TokenListInput.tsx';

interface Props {
  /** The recipe directory name, which is also its published URL. */
  slug: string;
  form: RecipeFormState;
  images: string[];
  disabled: boolean;
  /** False while there are unsaved edits, which would be lost by renaming. */
  canRename: boolean;
  imageUrlFor: (name: string) => string;
  onChange: (next: RecipeFormState) => void;
  onUpload: (file: File) => void;
  onRename: (to: string) => void;
}

const STATUSES: RecipeStatus[] = ['active', 'draft', 'archived'];
const DIFFICULTIES: RecipeDifficulty[] = ['easy', 'medium', 'hard'];

export function FrontmatterEditor({
  slug,
  form,
  images,
  disabled,
  canRename,
  imageUrlFor,
  onChange,
  onUpload,
  onRename,
}: Props) {
  const fileInput = useRef<HTMLInputElement>(null);
  const [slugDraft, setSlugDraft] = useState(slug);

  // Keep the draft in step when the recipe changes, including after a rename.
  useEffect(() => setSlugDraft(slug), [slug]);

  function set<K extends keyof RecipeFormState>(key: K, value: RecipeFormState[K]): void {
    onChange({ ...form, [key]: value });
  }

  function handleFile(event: ChangeEvent<HTMLInputElement>): void {
    const file = event.target.files?.[0];
    if (file !== undefined) onUpload(file);
    event.target.value = '';
  }

  const imageMissing = form.image !== '' && !images.includes(form.image);
  const nextSlug = slugDraft.trim();

  return (
    <>
      <section className="section">
        <h2 className="section__title">Identity</h2>
        <div className="grid">
          <div className="field">
            <label htmlFor="fm-title">Title</label>
            <input
              id="fm-title"
              type="text"
              value={form.title}
              disabled={disabled}
              onChange={(event) => set('title', event.target.value)}
            />
            <span className="field__hint">Required.</span>
          </div>

          <div className="field">
            <label htmlFor="fm-description">Description</label>
            <textarea
              id="fm-description"
              rows={3}
              value={form.description}
              disabled={disabled}
              onChange={(event) => set('description', event.target.value)}
            />
            <span className="field__hint">Shown on cards and in search results.</span>
          </div>

          <div className="field">
            <label htmlFor="fm-slug">Slug</label>
            <div className="inline-row">
              <input
                id="fm-slug"
                type="text"
                value={slugDraft}
                disabled={disabled}
                spellCheck={false}
                onChange={(event) => setSlugDraft(event.target.value)}
              />
              <button
                type="button"
                className="button button--quiet"
                disabled={disabled || !canRename || nextSlug === slug || nextSlug === ''}
                onClick={() => onRename(nextSlug)}
              >
                Rename
              </button>
            </div>
            <span className="field__hint">
              The directory name is the published URL. Renaming moves{' '}
              <span className="mono">/recipes/{slug}/</span> to{' '}
              <span className="mono">/recipes/{nextSlug === '' ? '…' : nextSlug}/</span> and breaks
              existing links. {canRename ? '' : 'Save your other changes first.'}
            </span>
          </div>
        </div>
      </section>

      <section className="section">
        <h2 className="section__title">Publication</h2>
        <p className="section__note">
          Only active recipes are published. Draft and archived recipes are validated but
          never built.
        </p>
        <div className="grid grid--3">
          <div className="field">
            <label htmlFor="fm-status">Status</label>
            <select
              id="fm-status"
              value={form.status}
              disabled={disabled}
              onChange={(event) => set('status', event.target.value as RecipeStatus)}
            >
              {STATUSES.map((value) => (
                <option key={value} value={value}>
                  {value}
                </option>
              ))}
            </select>
          </div>

          <div className="field">
            <label htmlFor="fm-difficulty">Difficulty</label>
            <select
              id="fm-difficulty"
              value={form.difficulty}
              disabled={disabled}
              onChange={(event) =>
                set('difficulty', event.target.value as '' | RecipeDifficulty)
              }
            >
              <option value="">(not set)</option>
              {DIFFICULTIES.map((value) => (
                <option key={value} value={value}>
                  {value}
                </option>
              ))}
            </select>
          </div>

          <div className="field">
            <label htmlFor="fm-favorite">Favorite</label>
            <label className="checkbox" htmlFor="fm-favorite">
              <input
                id="fm-favorite"
                type="checkbox"
                checked={form.favorite}
                disabled={disabled}
                onChange={(event) => set('favorite', event.target.checked)}
              />
              Highlight this recipe
            </label>
          </div>
        </div>
      </section>

      <section className="section">
        <h2 className="section__title">Timing and yield</h2>
        <div className="grid grid--4">
          <div className="field">
            <label htmlFor="fm-servings">Servings</label>
            <input
              id="fm-servings"
              type="text"
              value={form.servings}
              placeholder="4 or Makes 2 loaves"
              disabled={disabled}
              onChange={(event) => set('servings', event.target.value)}
            />
          </div>

          {(
            [
              ['prepMinutes', 'Prep minutes'],
              ['cookMinutes', 'Cook minutes'],
              ['totalMinutes', 'Total minutes'],
            ] as const
          ).map(([key, label]) => (
            <div className="field" key={key}>
              <label htmlFor={`fm-${key}`}>{label}</label>
              <input
                id={`fm-${key}`}
                type="text"
                inputMode="numeric"
                value={form[key]}
                disabled={disabled}
                onChange={(event) => set(key, event.target.value)}
              />
            </div>
          ))}
        </div>
      </section>

      <section className="section">
        <h2 className="section__title">Classification</h2>
        <div className="grid grid--2">
          <TokenListInput
            label="Tags"
            values={form.tags}
            placeholder="chicken, weeknight"
            onChange={(values) => set('tags', values)}
          />
          <TokenListInput
            label="Categories"
            values={form.categories}
            placeholder="dinner, dessert"
            onChange={(values) => set('categories', values)}
          />
          <TokenListInput
            label="Cuisine"
            values={form.cuisine}
            placeholder="indian, mexican"
            onChange={(values) => set('cuisine', values)}
          />
          <TokenListInput
            label="Meal"
            values={form.meal}
            placeholder="lunch, dinner"
            onChange={(values) => set('meal', values)}
          />
          <TokenListInput
            label="Aliases"
            values={form.aliases}
            placeholder="Alternate names for search"
            onChange={(values) => set('aliases', values)}
          />
        </div>
      </section>

      <section className="section">
        <h2 className="section__title">Image</h2>
        <div className="image-field">
          {form.image === '' ? (
            <div className="image-preview image-preview--empty">No image</div>
          ) : (
            <img className="image-preview" src={imageUrlFor(form.image)} alt="" />
          )}

          <div className="field" style={{ flex: 1 }}>
            <label htmlFor="fm-image">Image file</label>
            <select
              id="fm-image"
              value={imageMissing ? '' : form.image}
              disabled={disabled}
              onChange={(event) => set('image', event.target.value)}
            >
              <option value="">(none)</option>
              {images.map((name) => (
                <option key={name} value={name}>
                  {name}
                </option>
              ))}
            </select>

            {imageMissing ? (
              <span className="field__hint">
                <strong>{form.image}</strong> is not present in this recipe directory. The build
                fails on a missing image, so upload it or clear the field.
              </span>
            ) : (
              <span className="field__hint">
                The file must sit beside recipe.md. Images are never deleted from here.
              </span>
            )}

            <div>
              <input
                ref={fileInput}
                type="file"
                accept="image/png,image/jpeg,image/webp,image/avif,image/gif"
                onChange={handleFile}
                style={{ display: 'none' }}
              />
              <button
                type="button"
                className="button button--quiet"
                disabled={disabled}
                onClick={() => fileInput.current?.click()}
              >
                Upload image
              </button>
            </div>
          </div>
        </div>
      </section>

      <section className="section">
        <h2 className="section__title">Source and dates</h2>
        <div className="grid grid--2">
          <div className="field">
            <label htmlFor="fm-source-name">Source name</label>
            <input
              id="fm-source-name"
              type="text"
              value={form.sourceName}
              disabled={disabled}
              onChange={(event) => set('sourceName', event.target.value)}
            />
          </div>
          <div className="field">
            <label htmlFor="fm-source-url">Source URL</label>
            <input
              id="fm-source-url"
              type="url"
              value={form.sourceUrl}
              placeholder="https://example.com/recipe"
              disabled={disabled}
              onChange={(event) => set('sourceUrl', event.target.value)}
            />
          </div>
          <div className="field">
            <label htmlFor="fm-created">Created</label>
            <input
              id="fm-created"
              type="date"
              value={form.created}
              disabled={disabled}
              onChange={(event) => set('created', event.target.value)}
            />
          </div>
          <div className="field">
            <label htmlFor="fm-updated">Updated</label>
            <input
              id="fm-updated"
              type="date"
              value={form.updated}
              disabled={disabled}
              onChange={(event) => set('updated', event.target.value)}
            />
            <span className="field__hint">Not set automatically; saving never rewrites it.</span>
          </div>
        </div>
      </section>
    </>
  );
}
