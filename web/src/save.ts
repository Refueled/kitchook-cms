import { buildPatch, type FormError, type RecipeFormState } from './form.ts';
import type { BodySection, BodySectionContent, RecipeDetail } from './types.ts';

/**
 * The decision of what a save would do, separated from the request that carries
 * it out.
 *
 * This logic used to live inside the component, where it was reachable only by
 * clicking. Extracting it makes the branching testable, which matters because a
 * mistake here either loses an edit or writes something the user did not ask
 * for.
 */

export interface SaveState {
  /** Whether a recipe is open at all. */
  selected: boolean;
  /**
   * The whole document is being edited as text, either because the user chose
   * that or because the frontmatter cannot be parsed and structure is
   * unavailable. Either way the unit of change is the document, not fields.
   */
  rawMode: boolean;
  /** Working copy of the whole document, used while editing as text. */
  rawText: string | null;
  /** The document as last read from the server. */
  loadedText: string | null;
  form: RecipeFormState | null;
  initialForm: RecipeFormState | null;
  sections: BodySection[] | null;
  initialSections: BodySection[] | null;
}

export type SavePlan =
  /** Nothing selected, or nothing loaded to act on. */
  | { kind: 'idle' }
  /** The recipe is open but nothing would be written. */
  | { kind: 'unchanged' }
  /** There are changes, but they cannot be saved as they stand. */
  | { kind: 'blocked'; errors: FormError[] }
  /** Replace the whole document, from the raw editor. */
  | { kind: 'document'; text: string }
  /** Patch the named frontmatter fields and the listed body sections. */
  | {
      kind: 'patch';
      fields: Record<string, unknown>;
      sections: Record<string, BodySectionContent>;
    };

/** A stale patch can be retried only while all of its targets still match.
 * Section keys are positions, so any body change can invalidate them. */
export function canRebasePatch(
  plan: Extract<SavePlan, { kind: 'patch' }>,
  original: Pick<RecipeDetail, 'frontmatter' | 'body'>,
  latest: Pick<RecipeDetail, 'frontmatter' | 'body'>,
): boolean {
  const before = original.frontmatter;
  const after = latest.frontmatter;
  if (!before || !after) return false;
  if (Object.keys(plan.sections).length && original.body !== latest.body) return false;
  return Object.keys(plan.fields).every((key) => {
    const field = key as keyof typeof before;
    return Object.hasOwn(before, field) && JSON.stringify(before[field]) === JSON.stringify(after[field]);
  });
}

/** Only sections whose content differs are returned, keyed by section index. */
export function computeBodyPatch(
  sections: BodySection[] | null,
  initialSections: BodySection[] | null,
): Record<string, BodySectionContent> {
  if (sections === null || initialSections === null) return {};

  const patch: Record<string, BodySectionContent> = {};

  for (const section of sections) {
    const before = initialSections.find((candidate) => candidate.index === section.index);
    if (before === undefined) continue;

    if (JSON.stringify(before.content) !== JSON.stringify(section.content)) {
      patch[String(section.index)] = section.content;
    }
  }

  return patch;
}

/**
 * Work out what a save should do.
 *
 * Two details are easy to get wrong and are covered by tests:
 *
 * - A recipe with broken frontmatter has no form state at all, because the form
 *   is built from parsed frontmatter. The raw branch must therefore be evaluated
 *   before anything depends on `form` being present, otherwise editing such a
 *   recipe is silently unreachable.
 * - A change that would be rejected still counts as a change. The interface must
 *   keep the save action available so the reason can be shown, rather than
 *   disabling it and leaving the user with no explanation.
 */
export function planSave(state: SaveState): SavePlan {
  if (!state.selected) return { kind: 'idle' };

  if (state.rawMode) {
    if (state.rawText === null || state.loadedText === null) return { kind: 'idle' };
    if (state.rawText === state.loadedText) return { kind: 'unchanged' };
    return { kind: 'document', text: state.rawText };
  }

  if (state.form === null || state.initialForm === null) return { kind: 'idle' };

  const { patch, errors } = buildPatch(state.initialForm, state.form);
  const sections = computeBodyPatch(state.sections, state.initialSections);
  const hasFields = Object.keys(patch).length > 0;
  const hasSections = Object.keys(sections).length > 0;

  if (!hasFields && !hasSections) {
    // Nothing would be written. A validation error is still worth reporting,
    // because it explains why the form cannot be saved as it stands. A change
    // that produces no patch, such as adding trailing whitespace, is not a
    // change worth offering to save.
    return errors.length > 0 ? { kind: 'blocked', errors } : { kind: 'unchanged' };
  }

  if (errors.length > 0) return { kind: 'blocked', errors };

  return { kind: 'patch', fields: patch, sections };
}

/** Whether the save action should be available, including when it would be refused. */
export function hasPendingChanges(plan: SavePlan): boolean {
  return plan.kind === 'document' || plan.kind === 'patch' || plan.kind === 'blocked';
}

/** A short description of what a save would write, for the confirmation notice. */
export function describePlan(plan: SavePlan): string {
  if (plan.kind === 'document') return 'the document';

  if (plan.kind !== 'patch') return 'nothing';

  const fields = Object.keys(plan.fields).length;
  const sections = Object.keys(plan.sections).length;
  const parts: string[] = [];

  if (fields > 0) parts.push(`${fields} field${fields === 1 ? '' : 's'}`);
  if (sections > 0) parts.push(`${sections} section${sections === 1 ? '' : 's'}`);

  return parts.length === 0 ? 'nothing' : parts.join(' and ');
}
