import type { FrontmatterView, RecipeDifficulty, RecipeStatus } from './types.ts';

/** Editable copy of the frontmatter. Numeric fields are strings for inputs. */
export interface RecipeFormState {
  title: string;
  description: string;
  status: RecipeStatus;
  difficulty: '' | RecipeDifficulty;
  favorite: boolean;
  servings: string;
  prepMinutes: string;
  cookMinutes: string;
  totalMinutes: string;
  image: string;
  sourceName: string;
  sourceUrl: string;
  created: string;
  updated: string;
  aliases: string[];
  tags: string[];
  categories: string[];
  cuisine: string[];
  meal: string[];
}

export function toFormState(view: FrontmatterView): RecipeFormState {
  return {
    title: view.title,
    description: view.description ?? '',
    status: view.status,
    difficulty: view.difficulty ?? '',
    favorite: view.favorite,
    servings: view.servings === null ? '' : String(view.servings),
    prepMinutes: view.prep_minutes === null ? '' : String(view.prep_minutes),
    cookMinutes: view.cook_minutes === null ? '' : String(view.cook_minutes),
    totalMinutes: view.total_minutes === null ? '' : String(view.total_minutes),
    image: view.image ?? '',
    sourceName: view.source?.name ?? '',
    sourceUrl: view.source?.url ?? '',
    created: view.created ?? '',
    updated: view.updated ?? '',
    aliases: [...view.aliases],
    tags: [...view.tags],
    categories: [...view.categories],
    cuisine: [...view.cuisine],
    meal: [...view.meal],
  };
}

/** A validation message, tied to the field it is about so the control can be marked. */
export interface FormError {
  field: keyof RecipeFormState;
  message: string;
}

export interface PatchResult {
  /** Only the fields the user actually changed. */
  patch: Record<string, unknown>;
  errors: FormError[];
}

function sameList(left: string[], right: string[]): boolean {
  return left.length === right.length && left.every((value, index) => value === right[index]);
}

const INTEGER = /^\d+$/;
const MINUTE_FIELDS = [
  ['prepMinutes', 'prep_minutes', 'Prep minutes'],
  ['cookMinutes', 'cook_minutes', 'Cook minutes'],
  ['totalMinutes', 'total_minutes', 'Total minutes'],
] as const;

const LIST_FIELDS = [
  ['aliases', 'aliases'],
  ['tags', 'tags'],
  ['categories', 'categories'],
  ['cuisine', 'cuisine'],
  ['meal', 'meal'],
] as const;

/**
 * Build a minimal patch by comparing the form against what was loaded.
 *
 * Only changed keys are included, and a cleared value becomes an explicit
 * removal, so saving an untouched form produces an empty patch and the server
 * never rewrites the file. Fields that fail validation are reported rather than
 * silently omitted, and nothing is written while any error is present.
 */
export function buildPatch(initial: RecipeFormState, current: RecipeFormState): PatchResult {
  const patch: Record<string, unknown> = {};
  const errors: FormError[] = [];

  const title = current.title.trim();
  if (title === '') errors.push({ field: 'title', message: 'A title is required.' });
  else if (title !== initial.title.trim()) patch.title = title;

  const description = current.description.trim();
  if (description !== initial.description.trim()) {
    patch.description = description === '' ? null : description;
  }

  if (current.status !== initial.status) patch.status = current.status;
  if (current.difficulty !== initial.difficulty) {
    patch.difficulty = current.difficulty === '' ? null : current.difficulty;
  }
  if (current.favorite !== initial.favorite) patch.favorite = current.favorite;

  const servings = current.servings.trim();
  if (servings !== initial.servings.trim()) {
    if (servings === '') patch.servings = null;
    else patch.servings = INTEGER.test(servings) ? Number(servings) : servings;
  }

  for (const [formKey, field, label] of MINUTE_FIELDS) {
    const value = current[formKey].trim();
    if (value === initial[formKey].trim()) continue;

    if (value === '') patch[field] = null;
    else if (!INTEGER.test(value)) errors.push({ field: formKey, message: `${label} must be a whole number.` });
    else patch[field] = Number(value);
  }

  const image = current.image.trim();
  if (image !== initial.image.trim()) patch.image = image === '' ? null : image;

  const sourceName = current.sourceName.trim();
  const sourceUrl = current.sourceUrl.trim();
  if (sourceName !== initial.sourceName.trim() || sourceUrl !== initial.sourceUrl.trim()) {
    if (sourceName === '' && sourceUrl === '') {
      patch.source = null;
    } else {
      patch.source = {
        ...(sourceName === '' ? {} : { name: sourceName }),
        ...(sourceUrl === '' ? {} : { url: sourceUrl }),
      };
    }
  }

  for (const field of ['created', 'updated'] as const) {
    const value = current[field].trim();
    if (value === initial[field].trim()) continue;
    patch[field] = value === '' ? null : value;
  }

  for (const [formKey, field] of LIST_FIELDS) {
    const next = current[formKey].map((value) => value.trim()).filter((value) => value !== '');
    if (sameList(next, initial[formKey])) continue;
    patch[field] = next.length === 0 ? null : next;
  }

  return { patch, errors };
}

export function isDirty(result: PatchResult): boolean {
  return result.errors.length === 0 && Object.keys(result.patch).length > 0;
}
