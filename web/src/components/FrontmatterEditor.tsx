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
  onDeleteImage: (name: string) => void;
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
  onDeleteImage,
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
        <h2 className="section__title">Images</h2>
        <p className="section__note">
          Files stored beside <span className="mono">recipe.md</span>. The recipe image is used on
          cards and in search, and a missing file fails the build, so it cannot be deleted until the
          field is cleared.
        </p>

        {imageMissing && (
          <p className="section__note">
            <strong>{form.image}</strong> is referenced but not present in this directory. Upload it
            or clear the recipe image before building.
          </p>
        )}

        <ul className="image-list">
          {form.image !== '' && imageMissing && (
            <li className="image-row">
              <span className="image-thumb image-thumb--missing" aria-hidden="true">
                ?
              </span>
              <span className="image-row__name mono">{form.image}</span>
              <span className="badge badge--problem">Referenced, missing</span>
            </li>
          )}

          {images.map((name) => {
            const isRecipeImage = form.image === name;

            return (
              <li className="image-row" key={name}>
                <img className="image-thumb" src={imageUrlFor(name)} alt="" />
                <span className="image-row__name mono">{name}</span>

                {isRecipeImage ? (
                  <span className="badge badge--active">Recipe image</span>
                ) : (
                  <button
                    type="button"
                    className="button button--quiet"
                    disabled={disabled}
                    onClick={() => set('image', name)}
                  >
                    Use
                  </button>
                )}

                <button
                  type="button"
                  className="icon-button"
                  disabled={disabled || isRecipeImage}
                  aria-label={`Delete ${name}`}
                  title={
                    isRecipeImage
                      ? 'Clear the recipe image before deleting this file'
                      : `Delete ${name} permanently`
                  }
                  onClick={() => onDeleteImage(name)}
                >
                  ×
                </button>
              </li>
            );
          })}
        </ul>

        {images.length === 0 && !imageMissing && (
          <p className="empty">No images in this recipe directory yet.</p>
        )}

        <div className="inline-row">
          <input
            ref={fileInput}
            type="file"
            accept="image/png,image/jpeg,image/webp,image/avif,image/gif"
            aria-label="Upload image file"
            onChange={handleFile}
            style={{ display: 'none' }}
          />
          <button
            type="button"
            className="button"
            disabled={disabled}
            onClick={() => fileInput.current?.click()}
          >
            Upload image
          </button>
          <button
            type="button"
            className="button button--quiet"
            disabled={disabled || form.image === ''}
            onClick={() => set('image', '')}
          >
            Clear recipe image
          </button>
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
