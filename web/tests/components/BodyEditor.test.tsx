import { describe, expect, test, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import { BodyEditor } from '../../src/components/BodyEditor.tsx';
import type { BodySection, BodySectionContent } from '../../src/types.ts';

function section(index: number, heading: string, content: BodySectionContent, structured = true): BodySection {
  return { index, heading, content, raw: '', structured };
}

function ingredients(items: string[], name: string | null = null): BodySection {
  return section(0, 'Ingredients', { kind: 'ingredients', groups: [{ name, items }] });
}

function renderEditor(sections: BodySection[], disabled = false) {
  const onChange = vi.fn<(index: number, content: BodySectionContent) => void>();
  render(<BodyEditor sections={sections} disabled={disabled} onChange={onChange} />);
  return { onChange };
}

describe('BodyEditor', () => {
  test('an ingredients group renders one input per item', () => {
    renderEditor([ingredients(['2 lb chicken', '1 cup yogurt'])]);

    expect((screen.getByLabelText('Item 1') as HTMLInputElement).value).toBe('2 lb chicken');
    expect((screen.getByLabelText('Item 2') as HTMLInputElement).value).toBe('1 cup yogurt');
  });

  test('instructions are labelled as steps and numbered', () => {
    renderEditor([
      section(1, 'Instructions', { kind: 'instructions', groups: [{ name: null, items: ['Mix.', 'Cook.'] }] }),
    ]);

    expect(screen.getByLabelText('Step 1')).toBeDefined();
    expect(screen.getByLabelText('Step 2')).toBeDefined();
    expect(screen.getByText('1.')).toBeDefined();
    expect(screen.getByText('2.')).toBeDefined();
  });

  test('editing an item reports the whole section with the new value', () => {
    const { onChange } = renderEditor([ingredients(['2 lb chicken', '1 cup yogurt'])]);

    fireEvent.change(screen.getByLabelText('Item 1'), { target: { value: '3 lb chicken' } });

    expect(onChange).toHaveBeenCalledWith(0, {
      kind: 'ingredients',
      groups: [{ name: null, items: ['3 lb chicken', '1 cup yogurt'] }],
    });
  });

  test('adding an item appends a blank one for the user to fill in', () => {
    const { onChange } = renderEditor([ingredients(['2 lb chicken'])]);

    fireEvent.click(screen.getByRole('button', { name: /add item/i }));

    expect(onChange).toHaveBeenCalledWith(0, {
      kind: 'ingredients',
      groups: [{ name: null, items: ['2 lb chicken', ''] }],
    });
  });

  test('removing an item takes out the right one', () => {
    const { onChange } = renderEditor([ingredients(['a', 'b', 'c'])]);

    // The remove control is the last in each row.
    const removes = screen.getAllByRole('button', { name: 'Remove' });
    fireEvent.click(removes[1]!);

    expect(onChange).toHaveBeenCalledWith(0, {
      kind: 'ingredients',
      groups: [{ name: null, items: ['a', 'c'] }],
    });
  });

  test('moving an item reorders without losing either value', () => {
    const { onChange } = renderEditor([ingredients(['a', 'b', 'c'])]);

    fireEvent.click(screen.getAllByRole('button', { name: 'Move down' })[0]!);

    expect(onChange).toHaveBeenCalledWith(0, {
      kind: 'ingredients',
      groups: [{ name: null, items: ['b', 'a', 'c'] }],
    });
  });

  test('the first item cannot move up and the last cannot move down', () => {
    renderEditor([ingredients(['a', 'b'])]);

    const ups = screen.getAllByRole('button', { name: 'Move up' });
    const downs = screen.getAllByRole('button', { name: 'Move down' });

    expect(ups[0]!.hasAttribute('disabled')).toBe(true);
    expect(ups[1]!.hasAttribute('disabled')).toBe(false);
    expect(downs[0]!.hasAttribute('disabled')).toBe(false);
    expect(downs[1]!.hasAttribute('disabled')).toBe(true);
  });

  test('a group heading can be renamed', () => {
    const { onChange } = renderEditor([ingredients(['a'], 'Chicken')]);

    fireEvent.change(screen.getByLabelText('Group heading'), { target: { value: 'Sauce' } });

    expect(onChange).toHaveBeenCalledWith(0, {
      kind: 'ingredients',
      groups: [{ name: 'Sauce', items: ['a'] }],
    });
  });

  test('clearing a group heading removes the name rather than leaving an empty one', () => {
    const { onChange } = renderEditor([ingredients(['a'], 'Chicken')]);

    fireEvent.change(screen.getByLabelText('Group heading'), { target: { value: '' } });

    expect(onChange).toHaveBeenCalledWith(0, {
      kind: 'ingredients',
      groups: [{ name: null, items: ['a'] }],
    });
  });

  test('a notes list renders items without numbering', () => {
    renderEditor([section(2, 'Notes', { kind: 'list', items: ['Serve with rice.'] })]);

    expect((screen.getByLabelText('Item 1') as HTMLInputElement).value).toBe('Serve with rice.');
    expect(screen.queryByText('1.')).toBeNull();
  });

  test('an unrecognised section is edited as Markdown and says so', () => {
    renderEditor([section(3, 'Optional Ingredients', { kind: 'raw', markdown: 'From the fridge.' }, false)]);

    const textarea = screen.getByLabelText('Optional Ingredients Markdown') as HTMLTextAreaElement;
    expect(textarea.value).toBe('From the fridge.');
    expect(screen.getByText('Markdown')).toBeDefined();
    expect(screen.getByText(/does not match a known list shape/i)).toBeDefined();
  });

  test('editing raw Markdown reports the whole markdown back', () => {
    const { onChange } = renderEditor([
      section(3, 'Optional Ingredients', { kind: 'raw', markdown: 'Old.' }, false),
    ]);

    fireEvent.change(screen.getByLabelText('Optional Ingredients Markdown'), {
      target: { value: 'New.' },
    });

    expect(onChange).toHaveBeenCalledWith(3, { kind: 'raw', markdown: 'New.' });
  });

  test('a recipe with no sections says so instead of rendering nothing', () => {
    renderEditor([]);

    expect(screen.getByText(/no sections yet/i)).toBeDefined();
  });

  test('controls are disabled while a request is in flight', () => {
    renderEditor([ingredients(['a'])], true);

    expect((screen.getByLabelText('Item 1') as HTMLInputElement).disabled).toBe(true);
    expect(screen.getByRole('button', { name: /add item/i }).hasAttribute('disabled')).toBe(true);
  });
});
