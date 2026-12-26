import { describe, expect, test, vi } from 'vitest';
import { fireEvent, render, screen, within } from '@testing-library/react';
import { ScanReview } from '../../src/components/ScanReview.tsx';
import type { ScanDraft, ScanResult } from '../../src/scan.ts';

function scan(): ScanResult {
  return {
    pages: [
      { preview: 'data:image/jpeg;base64,YQ==', transcription: 'Crème brûlée\n  <img src=x>' },
      { preview: 'data:image/jpeg;base64,Yg==', transcription: 'Bake at 160°C.' },
    ],
    recipe: {
      title: { value: 'Crème brûlée!' },
      ingredientGroups: [
        { name: null, ingredients: [
          { sourceText: '• 1 cup cream' }, { sourceText: '1/2 cup milk' }, { sourceText: '1.5 tsp vanilla' },
        ] },
        { name: 'Topping', ingredients: [{ sourceText: '- 1 1/2 tbsp sugar' }] },
      ],
      instructions: [{ sourceText: '1. Whisk.' }, { sourceText: '2) Bake.' }, { sourceText: 'Step 3: Cool.' }],
      notes: ['* Make ahead.', '•Serve chilled.'],
      warnings: ['Check <b>temperature</b>.', 'Quantity unclear.'],
    },
  };
}

function button(name: string | RegExp) {
  return screen.getByRole('button', { name }) as HTMLButtonElement;
}

function field(name: string) {
  return screen.getByLabelText(name) as HTMLInputElement | HTMLTextAreaElement;
}

function change(control: HTMLElement, value: string) {
  fireEvent.change(control, { target: { value } });
}

function review(result = scan()) {
  const onCreate = vi.fn<(draft: ScanDraft) => void>();
  const panel = (busy: boolean) => <ScanReview result={result} busy={busy} onCreate={onCreate} />;
  const { rerender } = render(panel(false));
  const verify = screen.getByRole('checkbox', { name: /verified.*source pages/i }) as HTMLInputElement;
  return { onCreate, verify, setBusy: (busy: boolean) => rerender(panel(busy)) };
}

describe('ScanReview', () => {
  test('compares original pages and literal transcriptions without opening another dialog', () => {
    const result = scan();
    review(result);
    expect(screen.queryByRole('dialog')).toBeNull();
    const warnings = screen.getByRole('note', { name: 'Scan warnings' });
    expect(within(warnings).getAllByRole('listitem').map((li) => li.textContent)).toEqual(result.recipe.warnings);
    expect(warnings.querySelector('b')).toBeNull();
    expect(screen.getByAltText('Original page 1').getAttribute('src')).toBe(result.pages[0]!.preview);
    expect(button('Original').getAttribute('aria-pressed')).toBe('true');
    expect(button('Previous page').disabled).toBe(true);

    fireEvent.click(button('Transcription'));
    expect(button('Transcription').getAttribute('aria-pressed')).toBe('true');
    expect(screen.queryByRole('img')).toBeNull();
    const text = screen.getByRole('region', { name: 'Transcription of page 1' });
    expect(text.textContent).toBe(result.pages[0]!.transcription);
    expect(text.tabIndex).toBe(0);
    fireEvent.click(button('Next page'));
    expect(screen.getByText('Page 2 of 2')).toBeDefined();
    expect(screen.getByText('Bake at 160°C.')).toBeDefined();
    expect(button('Next page').disabled).toBe(true);
    fireEvent.click(button('Original'));
    expect(screen.getByAltText('Original page 2').getAttribute('src')).toBe(result.pages[1]!.preview);
    fireEvent.click(button('Previous page'));
    expect(screen.getByAltText('Original page 1')).toBeDefined();
  });

  test('zooms inside a keyboard-scrollable preview, with limits and a reset', () => {
    const result = scan();
    result.pages.pop();
    result.recipe.warnings = [];
    review(result);
    expect(screen.queryByRole('button', { name: 'Next page' })).toBeNull();
    expect(screen.queryByRole('note')).toBeNull();
    expect(screen.getByRole('region', { name: 'Original page 1' }).tabIndex).toBe(0);
    const image = screen.getByRole('img');
    const plus = button('Zoom in');
    const minus = button('Zoom out');
    fireEvent.click(plus);
    expect(image.style.width).toBe('125%');
    for (let i = 0; i < 10; i++) fireEvent.click(plus);
    expect(plus.disabled).toBe(true);
    for (let i = 0; i < 12; i++) fireEvent.click(minus);
    expect(minus.disabled).toBe(true);
    fireEvent.click(button(/reset zoom/i));
    expect(image.style.width).toBe('100%');
  });

  test('requires verification and strips imported list markers without stripping quantities', () => {
    const result = scan();
    result.recipe.ingredientGroups[0]!.ingredients.push({ sourceText: '1 cup flour' });
    result.recipe.instructions.push({ sourceText: '• (4) Sprinkle\nwith sugar.' });
    const { onCreate, verify } = review(result);
    expect(field('Slug').value).toBe('creme-brulee');
    expect(field('Instructions').value).toBe('Whisk.\nBake.\nCool.\nSprinkle with sugar.');
    expect(field('Notes').value).toBe('Make ahead.\nServe chilled.');
    expect(verify.checked).toBe(false);
    expect(button('Create draft').disabled).toBe(true);
    fireEvent.submit(screen.getByRole('form'));
    expect(onCreate).not.toHaveBeenCalled();

    fireEvent.click(verify);
    fireEvent.click(button('Create draft'));
    expect(onCreate).toHaveBeenCalledExactlyOnceWith({
      title: 'Crème brûlée!', slug: 'creme-brulee',
      ingredientGroups: [
        { name: null, ingredients: ['1 cup cream', '1/2 cup milk', '1.5 tsp vanilla', '1 cup flour'] },
        { name: 'Topping', ingredients: ['1 1/2 tbsp sugar'] },
      ],
      instructions: ['Whisk.', 'Bake.', 'Cool.', 'Sprinkle with sugar.'],
      notes: ['Make ahead.', 'Serve chilled.'],
    });
  });

  test('keeps a custom slug, edits each group separately and submits nonblank lines as typed', () => {
    const { onCreate, verify } = review();
    change(field('Title'), 'Grandma’s Pudding');
    expect(field('Slug').value).toBe('grandmas-pudding');
    change(field('Slug'), '  pudding-2 ');
    change(field('Title'), '  <b>Pudding</b> ');
    const first = within(screen.getByRole('group', { name: 'Ingredient group 1' }));
    const second = within(screen.getByRole('group', { name: 'Ingredient group 2' }));
    change(first.getByLabelText('Group heading'), ' Custard ');
    change(first.getByLabelText('Ingredients'), ' 3 eggs\n\n 1 cup milk  \n');
    change(second.getByLabelText('Group heading'), '   ');
    change(field('Instructions'), ' Stir well. \n \n 1. Keep this marker. ');
    change(field('Notes'), '\n Optional: berries. \n Serve warm.  ');
    fireEvent.click(verify);
    fireEvent.click(button('Create draft'));
    expect(onCreate).toHaveBeenCalledExactlyOnceWith({
      title: '<b>Pudding</b>', slug: 'pudding-2',
      ingredientGroups: [
        { name: 'Custard', ingredients: ['3 eggs', '1 cup milk'] },
        { name: null, ingredients: ['1 1/2 tbsp sugar'] },
      ],
      instructions: ['Stir well.', '1. Keep this marker.'],
      notes: ['Optional: berries.', 'Serve warm.'],
    });
  });

  test('guards submission for invalid slugs, blank required fields and unverified changes', () => {
    const { onCreate, verify } = review();
    const slug = field('Slug');
    for (const value of ['', 'Bad', 'two words', 'x--y', '-bad', 'bad-', '../recipe']) {
      change(slug, value);
      expect(slug.getAttribute('aria-invalid')).toBe('true');
      expect(document.getElementById(slug.getAttribute('aria-describedby')!)?.textContent).toMatch(/single dashes/);
      fireEvent.click(verify);
      expect(button('Create draft').disabled).toBe(true);
      fireEvent.submit(screen.getByRole('form'));
    }
    change(slug, 'cake-2');
    expect(verify.checked).toBe(false);
    for (const input of [field('Title'), field('Instructions'), screen.getAllByLabelText('Ingredients')[1]!]) {
      change(input, '   ');
      expect(input.getAttribute('aria-invalid')).toBe('true');
      fireEvent.click(verify);
      expect(button('Create draft').disabled).toBe(true);
      fireEvent.submit(screen.getByRole('form'));
      change(input, 'Fixed');
    }
    expect(onCreate).not.toHaveBeenCalled();
    expect(button('Create draft').disabled).toBe(true);
    fireEvent.click(verify);
    expect(button('Create draft').disabled).toBe(false);
  });

  test('allows a missing group to be filled and extra groups to be added or removed', () => {
    const result = scan();
    result.recipe.ingredientGroups = [];
    result.recipe.notes = [];
    const { onCreate, verify } = review(result);
    change(field('Ingredients'), 'Flour');
    fireEvent.click(button('Add group'));
    const added = within(screen.getByRole('group', { name: 'Ingredient group 2' }));
    expect(document.activeElement).toBe(added.getByLabelText('Group heading'));
    change(added.getByLabelText('Group heading'), 'Filling');
    change(added.getByLabelText('Ingredients'), 'Apples');
    fireEvent.click(button('Remove group 1'));
    expect(document.activeElement).toBe(button('Add group'));
    fireEvent.click(verify);
    fireEvent.click(button('Create draft'));
    expect(onCreate.mock.calls[0]?.[0]).toMatchObject({
      ingredientGroups: [{ name: 'Filling', ingredients: ['Apples'] }], notes: [],
    });
  });

  test('locks a pending submission and retains edits and verification for a retry after failure', () => {
    const { onCreate, verify, setBusy } = review();
    change(field('Title'), 'My custard');
    change(field('Notes'), 'Serve tomorrow.');
    fireEvent.click(verify);
    fireEvent.click(button('Create draft'));
    setBusy(true);
    expect(button('Creating…').disabled).toBe(true);
    expect(button('Add group').disabled).toBe(true);
    expect(verify.disabled).toBe(true);
    for (const control of screen.getAllByRole('textbox')) expect(control).toHaveProperty('disabled', true);
    fireEvent.submit(screen.getByRole('form'));
    expect(onCreate).toHaveBeenCalledTimes(1);

    setBusy(false);
    expect(field('Title').value).toBe('My custard');
    expect(field('Notes').value).toBe('Serve tomorrow.');
    expect(verify.checked).toBe(true);
    fireEvent.click(button('Create draft'));
    expect(onCreate).toHaveBeenCalledTimes(2);
    expect(onCreate.mock.calls[1]).toEqual(onCreate.mock.calls[0]);
  });

  test('cannot verify a result without source pages', () => {
    const result = scan();
    result.pages = [];
    const { verify } = review(result);
    expect(screen.getByText(/no source pages/i)).toBeDefined();
    expect(verify.disabled).toBe(true);
    expect(button('Create draft').disabled).toBe(true);
  });
});
