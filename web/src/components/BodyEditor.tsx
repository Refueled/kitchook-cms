import { useLayoutEffect, useRef } from 'react';
import type { BodyGroup, BodySection, BodySectionContent } from '../types.ts';

interface SectionProps {
  sections: BodySection[];
  disabled: boolean;
  onChange: (index: number, content: BodySectionContent) => void;
}

interface ItemRowsProps {
  items: string[];
  ordered: boolean;
  disabled: boolean;
  onChange: (items: string[]) => void;
}

/** One line per item, with keyboard-reachable reordering. */
function ItemRows({ items, ordered, disabled, onChange }: ItemRowsProps) {
  const rows = useRef<HTMLDivElement>(null);
  const focusRow = useRef<number | null>(null);

  useLayoutEffect(() => {
    const index = focusRow.current;
    if (index === null) return;
    focusRow.current = null;
    const input = rows.current?.querySelectorAll('textarea')[index];
    (input ?? rows.current?.querySelector<HTMLButtonElement>('.add-item'))?.focus();
  }, [items]);

  function insert(index: number): void {
    const next = [...items];
    next.splice(index, 0, '');
    focusRow.current = index;
    onChange(next);
  }

  function replace(index: number, value: string): void {
    const next = [...items];
    // A list entry wraps visually but must remain one line in Markdown.
    next[index] = value.replace(/[\r\n]+/g, ' ');
    onChange(next);
  }

  function remove(index: number): void {
    focusRow.current = Math.min(index, items.length - 2);
    onChange(items.filter((_, position) => position !== index));
  }

  function move(index: number, delta: number): void {
    const target = index + delta;
    if (target < 0 || target >= items.length) return;

    const next = [...items];
    const [moved] = next.splice(index, 1);
    if (moved === undefined) return;
    next.splice(target, 0, moved);
    focusRow.current = target;
    onChange(next);
  }

  return (
    <div className="item-rows" ref={rows}>
      {items.map((item, index) => (
        <div className="item-row" key={`${index}-${ordered ? 'o' : 'u'}`}>
          <span className="item-row__marker" aria-hidden="true">
            {ordered ? `${index + 1}.` : '•'}
          </span>
          <textarea
            rows={1}
            placeholder={ordered ? 'Describe this step…' : 'Add an item…'}
            value={item}
            disabled={disabled}
            aria-label={ordered ? `Step ${index + 1}` : `Item ${index + 1}`}
            onChange={(event) => replace(index, event.target.value)}
            onKeyDown={event => {
              if (event.key !== 'Enter' || event.nativeEvent.isComposing) return;
              event.preventDefault();
              if (item.trim()) insert(index + 1);
            }}
          />
          <button
            type="button"
            className="icon-button"
            disabled={disabled || index === 0}
            aria-label="Move up" title="Move up"
            onClick={() => move(index, -1)}
          >
            <svg className="icon" viewBox="0 0 24 24" aria-hidden="true"><path d="m6 15 6-6 6 6" /></svg>
          </button>
          <button
            type="button"
            className="icon-button"
            disabled={disabled || index === items.length - 1}
            aria-label="Move down" title="Move down"
            onClick={() => move(index, 1)}
          >
            <svg className="icon" viewBox="0 0 24 24" aria-hidden="true"><path d="m6 9 6 6 6-6" /></svg>
          </button>
          <button
            type="button"
            className="icon-button icon-button--danger"
            disabled={disabled}
            aria-label="Remove" title={ordered ? 'Remove step' : 'Remove item'}
            onClick={() => remove(index)}
          >
            ×
          </button>
        </div>
      ))}

      <button
        type="button"
        className="button button--compact button--quiet add-item"
        disabled={disabled}
        onClick={() => insert(items.length)}
      >
        <span className="plus" aria-hidden="true">+</span> Add {ordered ? 'step' : 'item'}
      </button>
    </div>
  );
}

interface GroupedProps {
  groups: BodyGroup[];
  ordered: boolean;
  disabled: boolean;
  onChange: (groups: BodyGroup[]) => void;
}

function GroupedListEditor({ groups, ordered, disabled, onChange }: GroupedProps) {
  const container = useRef<HTMLDivElement>(null);
  const focusAfterEdit = useRef<'heading' | 'add' | 'item' | null>(null);
  useLayoutEffect(() => {
    if (focusAfterEdit.current === 'heading') {
      const headings = container.current?.querySelectorAll('input');
      if (headings?.length) headings[headings.length - 1]?.focus();
    } else if (focusAfterEdit.current === 'item') {
      container.current?.querySelector('textarea')?.focus();
    } else if (focusAfterEdit.current === 'add') {
      container.current?.querySelector<HTMLButtonElement>('.add-group')?.focus();
    }
    focusAfterEdit.current = null;
  }, [groups]);

  function replaceGroup(index: number, next: BodyGroup): void {
    onChange(groups.map((group, position) => (position === index ? next : group)));
  }

  return (
    <div className="grouped-list" ref={container}>
      {groups.map((group, index) => (
        <div className="group" key={index} role="group"
          aria-label={`${ordered ? 'Step' : 'Ingredient'} group ${index + 1}`}>
          <div className="group__header">
            <input
              type="text"
              value={group.name ?? ''}
              placeholder="Group heading (optional)"
              disabled={disabled}
              aria-label="Group heading"
              onChange={(event) =>
                replaceGroup(index, {
                  ...group,
                  name: event.target.value === '' ? null : event.target.value,
                })
              }
            />
            <button
              type="button"
              className="button button--compact button--quiet remove-group"
              disabled={disabled}
              onClick={() => {
                focusAfterEdit.current = 'add';
                onChange(groups.filter((_, position) => position !== index));
              }}
            >
              Remove group
            </button>
          </div>

          <ItemRows
            items={group.items}
            ordered={ordered}
            disabled={disabled}
            onChange={(items) => replaceGroup(index, { ...group, items })}
          />
        </div>
      ))}

      {groups.length === 0 && (
        <button type="button" className="button button--compact button--quiet add-item" disabled={disabled}
          onClick={() => {
            focusAfterEdit.current = 'item';
            onChange([{ name: null, items: [''] }]);
          }}>
          <span className="plus" aria-hidden="true">+</span> Add {ordered ? 'step' : 'item'}
        </button>
      )}
      <button
        type="button"
        className="button button--compact add-group"
        disabled={disabled}
        onClick={() => {
          focusAfterEdit.current = 'heading';
          onChange([...groups, { name: null, items: [] }]);
        }}
      >
        <span className="plus" aria-hidden="true">+</span> Add group
      </button>
    </div>
  );
}

export function BodyEditor({ sections, disabled, onChange }: SectionProps) {
  if (sections.length === 0) {
    return <p className="empty">This recipe has no sections yet. Add headings in Plain text to get started.</p>;
  }

  return (
    <>
      {sections.map((section) => {
        const content = section.content;

        return (
          <section className="section body-section" key={section.index} id={`section-${section.index}`}
            tabIndex={-1} aria-labelledby={`heading-${section.index}`}>
            <h2 className="section__title" id={`heading-${section.index}`}>
              {section.heading}
              {!section.structured && <span className="badge badge--archived">Markdown</span>}
            </h2>

            {!section.structured && (
              <p className="section__note">
                This section is not a simple list. Edit the Markdown directly.
              </p>
            )}

            {content.kind === 'ingredients' && (
              <GroupedListEditor
                groups={content.groups}
                ordered={false}
                disabled={disabled}
                onChange={(groups) => onChange(section.index, { kind: 'ingredients', groups })}
              />
            )}

            {content.kind === 'instructions' && (
              <GroupedListEditor
                groups={content.groups}
                ordered
                disabled={disabled}
                onChange={(groups) => onChange(section.index, { kind: 'instructions', groups })}
              />
            )}

            {content.kind === 'list' && (
              <ItemRows
                items={content.items}
                ordered={false}
                disabled={disabled}
                onChange={(items) => onChange(section.index, { kind: 'list', items })}
              />
            )}

            {content.kind === 'raw' && (
              <div className="field">
                <textarea
                  className="markdown-field"
                  rows={Math.min(16, Math.max(4, content.markdown.split('\n').length + 1))}
                  value={content.markdown}
                  disabled={disabled}
                  aria-label={`${section.heading} Markdown`}
                  onChange={(event) =>
                    onChange(section.index, { kind: 'raw', markdown: event.target.value })
                  }
                />
              </div>
            )}
          </section>
        );
      })}
    </>
  );
}
