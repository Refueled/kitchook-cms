import { useState, type KeyboardEvent } from 'react';

interface Props {
  label: string;
  values: string[];
  onChange: (values: string[]) => void;
  placeholder?: string;
  disabled?: boolean;
  describedBy?: string;
}

/**
 * Chip-style list editor. Enter or comma commits a value, Backspace on an empty
 * input removes the last one, and duplicates are ignored.
 */
export function TokenListInput({ label, values, onChange, placeholder, disabled, describedBy }: Props) {
  const [draft, setDraft] = useState('');

  function commit(): void {
    if (disabled) return;
    const tokens = draft.split(',').map(token => token.trim()).filter(Boolean);
    setDraft('');
    const added = [...new Set(tokens)].filter(token => !values.includes(token));
    if (added.length) onChange([...values, ...added]);
  }

  function handleKeyDown(event: KeyboardEvent<HTMLInputElement>): void {
    if (disabled || event.nativeEvent.isComposing) return;
    if (event.key === 'Enter' || event.key === ',') {
      event.preventDefault();
      commit();
      return;
    }

    if (event.key === 'Backspace' && draft === '' && values.length > 0) {
      onChange(values.slice(0, -1));
    }
  }

  return (
    <div className="field">
      <label htmlFor={`tokens-${label}`}>{label}</label>
      <div className="token-list">
        {values.map((value) => (
          <span className="token-list__item" key={value}>
            {value}
            <button
              type="button"
              className="token-list__remove"
              disabled={disabled}
              aria-label={`Remove ${value} from ${label}`}
              onClick={() => onChange(values.filter((item) => item !== value))}
            >
              ×
            </button>
          </span>
        ))}
        <input
          id={`tokens-${label}`}
          className="token-list__input"
          type="text"
          value={draft}
          disabled={disabled}
          aria-describedby={describedBy}
          placeholder={values.length === 0 ? placeholder : ''}
          onChange={(event) => setDraft(event.target.value)}
          onKeyDown={handleKeyDown}
          onBlur={commit}
        />
      </div>
    </div>
  );
}
