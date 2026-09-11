/**
 * Deciding whether an editing-mode switch may proceed.
 *
 * The two editors cannot represent each other's work in progress: a half-typed
 * field has no Markdown, and half-typed Markdown has no fields. A switch
 * therefore either happens cleanly or discards something, and which of those it
 * is depends on state that is easy to get wrong. Keeping the decision here makes
 * it testable without a DOM.
 */

export interface ModeSwitchState {
  /** The mode currently in effect. May be forced on by unparseable frontmatter. */
  currentRaw: boolean;
  /** The mode being asked for. */
  nextRaw: boolean;
  /** The frontmatter does not parse, so there is no structure to edit. */
  frontmatterBroken: boolean;
  /** The structured editor holds changes that have not been saved. */
  structuredDirty: boolean;
  /** The raw editor holds changes that have not been saved. */
  rawDirty: boolean;
}

export interface ModeSwitchMessages {
  structuredLoss: string;
  rawLoss: string;
}

export const DEFAULT_MODE_MESSAGES: ModeSwitchMessages = {
  structuredLoss:
    'Your unsaved structured changes are not part of the raw document.\n\n' +
    'Discard them and edit the Markdown directly?',
  rawLoss: 'Discard your unsaved text edits and return to the structured editor?',
};

export type ModeSwitchPlan =
  /** Nothing to do: already in that mode, or that mode is unavailable. */
  | { kind: 'ignore' }
  /** Ask the user before discarding the named work. */
  | { kind: 'confirm'; message: string }
  /** Switch, discarding nothing. */
  | { kind: 'switch'; raw: boolean };

export function planModeSwitch(
  state: ModeSwitchState,
  messages: ModeSwitchMessages = DEFAULT_MODE_MESSAGES,
): ModeSwitchPlan {
  // Structure is unavailable while the frontmatter does not parse, so the
  // request is ignored rather than treated as a switch to make.
  if (state.frontmatterBroken && !state.nextRaw) return { kind: 'ignore' };

  if (state.nextRaw === state.currentRaw) return { kind: 'ignore' };

  if (state.nextRaw) {
    return state.structuredDirty
      ? { kind: 'confirm', message: messages.structuredLoss }
      : { kind: 'switch', raw: true };
  }

  return state.rawDirty ? { kind: 'confirm', message: messages.rawLoss } : { kind: 'switch', raw: false };
}
