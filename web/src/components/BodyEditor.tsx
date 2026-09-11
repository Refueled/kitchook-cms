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
  function replace(index: number, value: string): void {
    const next = [...items];
    next[index] = value;
    onChange(next);
  }

  function remove(index: number): void {
    onChange(items.filter((_, position) => position !== index));
  }

  function move(index: number, delta: number): void {
    const target = index + delta;
    if (target < 0 || target >= items.length) return;

    const next = [...items];
    const [moved] = next.splice(index, 1);
    if (moved === undefined) return;
    next.splice(target, 0, moved);
    onChange(next);
  }

  return (
    <div className="item-rows">
      {items.map((item, index) => (
        <div className="item-row" key={`${index}-${ordered ? 'o' : 'u'}`}>
          <span className="item-row__marker" aria-hidden="true">
            {ordered ? `${index + 1}.` : '•'}
          </span>
          <input
            type="text"
            value={item}
            disabled={disabled}
            aria-label={ordered ? `Step ${index + 1}` : `Item ${index + 1}`}
            onChange={(event) => replace(index, event.target.value)}
          />
          <button
            type="button"
            className="icon-button"
            disabled={disabled || index === 0}
            aria-label="Move up"
            onClick={() => move(index, -1)}
          >
            ↑
          </button>
          <button
            type="button"
            className="icon-button"
            disabled={disabled || index === items.length - 1}
            aria-label="Move down"
            onClick={() => move(index, 1)}
          >
            ↓
          </button>
          <button
            type="button"
            className="icon-button"
            disabled={disabled}
            aria-label="Remove"
            onClick={() => remove(index)}
          >
            ×
          </button>
        </div>
      ))}

      <button
        type="button"
        className="button button--quiet"
        disabled={disabled}
        onClick={() => onChange([...items, ''])}
      >
        Add {ordered ? 'step' : 'item'}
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
  function replaceGroup(index: number, next: BodyGroup): void {
    onChange(groups.map((group, position) => (position === index ? next : group)));
  }

  return (
    <>
      {groups.map((group, index) => (
        <div className="group" key={index}>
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
              className="button button--quiet"
              disabled={disabled}
              onClick={() => onChange(groups.filter((_, position) => position !== index))}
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

      <button
        type="button"
        className="button button--quiet"
        disabled={disabled}
        onClick={() => onChange([...groups, { name: null, items: [] }])}
      >
        Add group
      </button>
    </>
  );
}

export function BodyEditor({ sections, disabled, onChange }: SectionProps) {
  if (sections.length === 0) {
    return <p className="empty">This recipe has no sections yet.</p>;
  }

  return (
    <>
      {sections.map((section) => {
        const content = section.content;

        return (
          <section className="section" key={section.index}>
            <h2 className="section__title">
              {section.heading}
              {!section.structured && <span className="badge badge--archived">Markdown</span>}
            </h2>

            {!section.structured && (
              <p className="section__note">
                This section does not match a known list shape, so it is edited as Markdown
                exactly as written. Nothing is restructured.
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
