import { useState, type KeyboardEvent } from 'react';

interface Props {
  label: string;
  values: string[];
  onChange: (values: string[]) => void;
  placeholder?: string;
}

/**
 * Chip-style list editor. Enter or comma commits a value, Backspace on an empty
 * input removes the last one, and duplicates are ignored.
 */
export function TokenListInput({ label, values, onChange, placeholder }: Props) {
  const [draft, setDraft] = useState('');

  function commit(): void {
    const value = draft.trim();
    setDraft('');
    if (value === '' || values.includes(value)) return;
    onChange([...values, value]);
  }

  function handleKeyDown(event: KeyboardEvent<HTMLInputElement>): void {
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
          placeholder={values.length === 0 ? placeholder : ''}
          onChange={(event) => setDraft(event.target.value)}
          onKeyDown={handleKeyDown}
          onBlur={commit}
        />
      </div>
    </div>
  );
}
