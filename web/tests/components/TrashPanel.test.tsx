import { describe, expect, test, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import { TrashPanel } from '../../src/components/TrashPanel.tsx';
import type { TrashEntry } from '../../src/types.ts';

function entry(name: string, slug: string, deletedAt: string | null = null): TrashEntry {
  return { name, slug, deletedAt };
}

function renderPanel(entries: TrashEntry[], overrides: Partial<Parameters<typeof TrashPanel>[0]> = {}) {
  const handlers = {
    onRestore: vi.fn(),
    onRestoreAs: vi.fn(),
    onRemove: vi.fn(),
    onEmpty: vi.fn(),
    onDismissNotice: vi.fn(),
  };

  const view = render(<TrashPanel entries={entries} busy={false} {...handlers} {...overrides} />);

  return { ...handlers, ...view };
}

describe('TrashPanel', () => {
  test('an empty trash says so and offers no destructive action', () => {
    renderPanel([]);

    expect(screen.getByText(/trash \(0\)/i)).toBeDefined();
    expect(screen.getByText(/nothing deleted/i)).toBeDefined();
    expect(screen.queryByRole('button', { name: /empty trash/i })).toBeNull();
  });

  test('each entry is listed with its slug and formatted time', () => {
    renderPanel([entry('one-2026-09-11T14-49-26-729Z', 'one', '2026-09-11T14-49-26-729Z')]);

    expect(screen.getByText('one')).toBeDefined();
    expect(screen.getByText('2026-09-11 14:49')).toBeDefined();
  });

  test('restoring an entry reports that entry and nothing else', () => {
    const entries = [
      entry('newest-2026-09-11T10-00-00-000Z', 'newest', '2026-09-11T10-00-00-000Z'),
      entry('oldest-2026-09-10T10-00-00-000Z', 'oldest', '2026-09-10T10-00-00-000Z'),
    ];
    const { onRestore, onRestoreAs, onRemove } = renderPanel(entries);

    const restores = screen.getAllByRole('button', { name: /^restore /i });
    expect(restores).toHaveLength(2);

    fireEvent.click(restores[0]!);

    expect(onRestore).toHaveBeenCalledTimes(1);
    expect(onRestore).toHaveBeenCalledWith('newest-2026-09-11T10-00-00-000Z');
    expect(onRestoreAs).not.toHaveBeenCalled();
    expect(onRemove).not.toHaveBeenCalled();
  });

  test('hides the new-slug action when restore-under-new-slug is not wired', () => {
    renderPanel([entry('one-2026-09-11T10-00-00-000Z', 'one')], { onRestoreAs: undefined });

    expect(screen.queryByRole('button', { name: /new slug/i })).toBeNull();
    expect(screen.getByRole('button', { name: /^restore one$/i })).toBeDefined();
  });

  test('opens an accessible inline form, focuses the input, and restores under a trimmed new slug', () => {
    const entries = [entry('soup-2026-09-11T10-00-00-000Z', 'soup', '2026-09-11T10-00-00-000Z')];
    const { onRestore, onRestoreAs } = renderPanel(entries);

    const toggle = screen.getByRole('button', { name: /use a new slug to restore soup/i });
    expect(toggle.getAttribute('aria-expanded')).toBe('false');

    fireEvent.click(toggle);

    expect(toggle.getAttribute('aria-expanded')).toBe('true');
    const form = screen.getByRole('form', { name: /restore soup under a new slug/i });
    expect(toggle.getAttribute('aria-controls')).toBe(form.id);

    const input = screen.getByLabelText(/new slug for soup/i) as HTMLInputElement;
    expect(document.activeElement).toBe(input);
    expect(input.value).toBe('soup');
    expect(input.getAttribute('aria-invalid')).toBe('false');

    fireEvent.change(input, { target: { value: '  soup-old  ' } });
    expect(screen.getByText('/recipes/soup-old/')).toBeDefined();

    fireEvent.click(screen.getByRole('button', { name: /confirm restore/i }));

    expect(onRestoreAs).toHaveBeenCalledTimes(1);
    expect(onRestoreAs).toHaveBeenCalledWith('soup-2026-09-11T10-00-00-000Z', 'soup-old');
    expect(onRestore).not.toHaveBeenCalled();
  });

  test('rejects blank, malformed, and unchanged slugs with inline alert errors', () => {
    const entries = [entry('soup-2026-09-11T10-00-00-000Z', 'soup')];
    const { onRestoreAs, onRestore } = renderPanel(entries);

    fireEvent.click(screen.getByRole('button', { name: /use a new slug to restore soup/i }));
    const input = screen.getByLabelText(/new slug for soup/i);
    const submit = screen.getByRole('button', { name: /confirm restore/i });

    // Unchanged slug
    fireEvent.click(submit);
    expect(screen.getByRole('alert').textContent).toMatch(/different slug/i);
    expect(input.getAttribute('aria-invalid')).toBe('true');
    expect(input.getAttribute('aria-describedby')).toContain(screen.getByRole('alert').id);

    // Blank slug
    fireEvent.change(input, { target: { value: '   ' } });
    expect(screen.queryByRole('alert')).toBeNull();
    fireEvent.click(submit);
    expect(screen.getByRole('alert').textContent).toMatch(/enter a slug/i);

    // Invalid slugs (uppercase, traversal, double dash)
    for (const bad of ['Bad-Slug', '../escape', 'soup--2', '-soup', 'soup-']) {
      fireEvent.change(input, { target: { value: bad } });
      fireEvent.click(submit);
      expect(screen.getByRole('alert').textContent).toMatch(/lowercase letters, numbers, and single dashes/i);
    }

    expect(onRestoreAs).not.toHaveBeenCalled();
    expect(onRestore).not.toHaveBeenCalled();
  });

  test('keeps the inline form open on error and clears it when the entry is removed from the list', () => {
    const item = entry('soup-2026-09-11T10-00-00-000Z', 'soup');
    const { rerender, onRestoreAs } = renderPanel([item]);

    fireEvent.click(screen.getByRole('button', { name: /use a new slug to restore soup/i }));
    const input = screen.getByLabelText(/new slug for soup/i) as HTMLInputElement;
    fireEvent.change(input, { target: { value: 'taken-slug' } });
    fireEvent.click(screen.getByRole('button', { name: /confirm restore/i }));

    expect(onRestoreAs).toHaveBeenCalledWith(item.name, 'taken-slug');
    // Entry still present: form stays open with typed slug intact while showing notice.
    rerender(
      <TrashPanel
        entries={[item]}
        busy={false}
        notice={{ kind: 'error', title: 'Could not restore as "taken-slug"', detail: 'Already exists.' }}
        onRestore={vi.fn()}
        onRestoreAs={onRestoreAs}
        onRemove={vi.fn()}
        onEmpty={vi.fn()}
        onDismissNotice={vi.fn()}
      />,
    );
    expect(screen.getByRole('alert').textContent).toContain('Could not restore as "taken-slug"');
    expect((screen.getByLabelText(/new slug for soup/i) as HTMLInputElement).value).toBe('taken-slug');

    // Entry disappears after successful retry.
    rerender(
      <TrashPanel
        entries={[]}
        busy={false}
        onRestore={vi.fn()}
        onRestoreAs={onRestoreAs}
        onRemove={vi.fn()}
        onEmpty={vi.fn()}
        onDismissNotice={vi.fn()}
      />,
    );
    expect(screen.queryByRole('form')).toBeNull();
  });

  test('cancelling with Cancel or Escape closes the form and returns focus to the trigger', () => {
    const item = entry('soup-2026-09-11T10-00-00-000Z', 'soup');
    renderPanel([item]);

    const toggle = screen.getByRole('button', { name: /use a new slug to restore soup/i });
    fireEvent.click(toggle);
    expect(screen.getByRole('form')).toBeDefined();

    fireEvent.click(screen.getByRole('button', { name: /^cancel$/i }));
    expect(screen.queryByRole('form')).toBeNull();
    expect(document.activeElement).toBe(toggle);

    fireEvent.click(toggle);
    const input = screen.getByLabelText(/new slug for soup/i);
    fireEvent.keyDown(input, { key: 'Escape' });
    expect(screen.queryByRole('form')).toBeNull();
    expect(document.activeElement).toBe(toggle);
  });

  test('only one entry has the inline restore form open at a time', () => {
    const entries = [
      entry('one-2026-09-11T10-00-00-000Z', 'one'),
      entry('two-2026-09-10T10-00-00-000Z', 'two'),
    ];
    renderPanel(entries);

    fireEvent.click(screen.getByRole('button', { name: /use a new slug to restore one/i }));
    expect(screen.getByLabelText(/new slug for one/i)).toBeDefined();

    fireEvent.click(screen.getByRole('button', { name: /use a new slug to restore two/i }));
    expect(screen.queryByLabelText(/new slug for one/i)).toBeNull();
    expect((screen.getByLabelText(/new slug for two/i) as HTMLInputElement).value).toBe('two');
  });

  test('permanent deletion reports the entry name and warns that it is permanent', () => {
    const { onRemove, onRestore } = renderPanel([entry('one-2026-09-11T10-00-00-000Z', 'one')]);

    fireEvent.click(screen.getByRole('button', { name: /permanently delete one/i }));

    expect(onRemove).toHaveBeenCalledWith('one-2026-09-11T10-00-00-000Z');
    expect(onRestore).not.toHaveBeenCalled();
    expect(screen.getByText(/permanent/i)).toBeDefined();
  });

  test('emptying the trash is a single action', () => {
    const { onEmpty } = renderPanel([entry('one-2026-09-11T10-00-00-000Z', 'one')]);

    fireEvent.click(screen.getByRole('button', { name: /empty trash/i }));

    expect(onEmpty).toHaveBeenCalledTimes(1);
  });

  test('actions are disabled while a request is in flight', () => {
    const item = entry('one-2026-09-11T10-00-00-000Z', 'one');
    const { rerender } = renderPanel([item]);

    fireEvent.click(screen.getByRole('button', { name: /use a new slug to restore one/i }));

    rerender(
      <TrashPanel
        entries={[item]}
        busy
        onRestore={vi.fn()}
        onRestoreAs={vi.fn()}
        onRemove={vi.fn()}
        onEmpty={vi.fn()}
        onDismissNotice={vi.fn()}
      />,
    );

    expect(screen.getByRole('button', { name: /empty trash/i }).hasAttribute('disabled')).toBe(true);
    expect(screen.getByRole('button', { name: /^restore /i }).hasAttribute('disabled')).toBe(true);
    expect(
      screen.getByRole('button', { name: /use a new slug to restore one/i }).hasAttribute('disabled'),
    ).toBe(true);
    expect(screen.getByLabelText(/new slug for one/i).hasAttribute('disabled')).toBe(true);
    expect(screen.getByRole('button', { name: /confirm restore/i }).hasAttribute('disabled')).toBe(true);
    expect(screen.getByRole('button', { name: /^cancel$/i }).hasAttribute('disabled')).toBe(true);
    expect(
      screen.getByRole('button', { name: /permanently delete one/i }).hasAttribute('disabled'),
    ).toBe(true);
  });

  test('an unreadable timestamp is shown as-is rather than dropped', () => {
    renderPanel([entry('odd-name', 'odd-name', null)]);

    expect(screen.getByText('odd-name')).toBeDefined();
  });
});
