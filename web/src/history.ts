import type { RecipeFormState } from './form.ts';
import type { BodySection } from './types.ts';

export interface Draft {
  form: RecipeFormState | null;
  sections: BodySection[] | null;
}

export interface History {
  past: Draft[];
  present: Draft;
  future: Draft[];
  typing: { control: object; time: number } | null;
}

export const emptyHistory: History = {
  past: [], present: { form: null, sections: null }, future: [], typing: null,
};

type Action =
  | { type: 'load'; draft: Draft }
  | { type: 'edit'; changes: Partial<Draft>; typing: History['typing'] }
  | { type: 'undo' | 'redo' };

/** Immutable snapshots share unchanged sections. History belongs to one loaded
 * version only; undo never replays a disk operation or changes an entity tag. */
export function draftHistory(state: History, action: Action): History {
  const { past, present, future } = state;
  switch (action.type) {
    case 'load':
      return { ...emptyHistory, present: action.draft };
    case 'edit': {
      const { typing } = action;
      const continued = typing && state.typing?.control === typing.control &&
        typing.time - state.typing.time < 750;
      return {
        past: continued ? past : [...past.slice(-49), present],
        present: { ...present, ...action.changes },
        future: [], typing,
      };
    }
    case 'undo': {
      const previous = past.at(-1);
      if (!previous) return state;
      return { past: past.slice(0, -1), present: previous, future: [...future, present], typing: null };
    }
    case 'redo': {
      const next = future.at(-1);
      if (!next) return state;
      return { past: [...past, present], present: next, future: future.slice(0, -1), typing: null };
    }
  }
}
