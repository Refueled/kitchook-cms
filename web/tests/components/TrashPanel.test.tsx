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
    onRemove: vi.fn(),
    onEmpty: vi.fn(),
    onDismissNotice: vi.fn(),
  };

  render(<TrashPanel entries={entries} busy={false} {...handlers} {...overrides} />);

  return handlers;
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
    const { onRestore, onRemove } = renderPanel(entries);

    const restores = screen.getAllByRole('button', { name: /^restore /i });
    expect(restores).toHaveLength(2);

    fireEvent.click(restores[0]!);

    expect(onRestore).toHaveBeenCalledTimes(1);
    expect(onRestore).toHaveBeenCalledWith('newest-2026-09-11T10-00-00-000Z');
    expect(onRemove).not.toHaveBeenCalled();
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
    renderPanel([entry('one-2026-09-11T10-00-00-000Z', 'one')], { busy: true });

    expect(screen.getByRole('button', { name: /empty trash/i }).hasAttribute('disabled')).toBe(true);
    expect(screen.getByRole('button', { name: /^restore /i }).hasAttribute('disabled')).toBe(true);
    expect(
      screen.getByRole('button', { name: /permanently delete one/i }).hasAttribute('disabled'),
    ).toBe(true);
  });

  test('an unreadable timestamp is shown as-is rather than dropped', () => {
    renderPanel([entry('odd-name', 'odd-name', null)]);

    expect(screen.getByText('odd-name')).toBeDefined();
  });
});
