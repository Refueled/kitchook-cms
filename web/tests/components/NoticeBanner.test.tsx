import { describe, expect, test, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import { NoticeBanner } from '../../src/components/NoticeBanner.tsx';
import { FrontmatterEditor } from '../../src/components/FrontmatterEditor.tsx';
import { toFormState } from '../../src/form.ts';
import type { FrontmatterView } from '../../src/types.ts';

const VIEW: FrontmatterView = {
  title: 'Chicken Tikka Masala',
  description: null,
  aliases: [],
  tags: [],
  categories: [],
  cuisine: [],
  meal: [],
  prep_minutes: null,
  cook_minutes: null,
  total_minutes: null,
  servings: null,
  difficulty: null,
  favorite: false,
  image: 'hero.jpg',
  source: null,
  created: null,
  updated: null,
  status: 'active',
};

describe('NoticeBanner', () => {
  test('a confirmation is announced politely and an error immediately', () => {
    const { unmount } = render(
      <NoticeBanner notice={{ kind: 'ok', title: 'Saved', detail: null }} onDismiss={vi.fn()} />,
    );
    expect(screen.getByRole('status')).toBeDefined();
    unmount();

    // An error needs announcing straight away, because the user is waiting to
    // find out whether what they just did worked.
    render(
      <NoticeBanner
        notice={{ kind: 'error', title: 'Upload failed', detail: null }}
        onDismiss={vi.fn()}
      />,
    );
    expect(screen.getByRole('alert')).toBeDefined();
  });

  test('it carries a title and an optional detail', () => {
    render(
      <NoticeBanner
        notice={{ kind: 'warning', title: 'hero.jpg already exists', detail: 'Selected it instead.' }}
        onDismiss={vi.fn()}
      />,
    );

    expect(screen.getByText('hero.jpg already exists')).toBeDefined();
    expect(screen.getByText('Selected it instead.')).toBeDefined();
  });

  test('dismissing reports the request', () => {
    const onDismiss = vi.fn();
    render(
      <NoticeBanner notice={{ kind: 'ok', title: 'Saved', detail: null }} onDismiss={onDismiss} />,
    );

    fireEvent.click(screen.getByRole('button', { name: 'Dismiss' }));

    expect(onDismiss).toHaveBeenCalledTimes(1);
  });

  test('placement is explicit, so a message can sit in its own section', () => {
    const { container: page } = render(
      <NoticeBanner
        notice={{ kind: 'ok', title: 'Saved', detail: null }}
        placement="page"
        onDismiss={vi.fn()}
      />,
    );
    expect(page.querySelector('.notice--page')).not.toBeNull();

    const { container: inline } = render(
      <NoticeBanner notice={{ kind: 'ok', title: 'Saved', detail: null }} onDismiss={vi.fn()} />,
    );
    expect(inline.querySelector('.notice--inline')).not.toBeNull();
  });
});

describe('messages belong to their section', () => {
  function renderEditor(notices: Parameters<typeof FrontmatterEditor>[0]['notices']) {
    const onDismissNotice = vi.fn();
    render(
      <FrontmatterEditor
        slug="chicken-tikka-masala"
        form={toFormState(VIEW)}
        images={['hero.jpg']}
        disabled={false}
        canRename
        errors={[]}
        notices={notices}
        imageUrlFor={(name) => `/images/${name}`}
        onChange={vi.fn()}
        onUpload={vi.fn()}
        onRename={vi.fn()}
        onDeleteImage={vi.fn()}
        onDismissNotice={onDismissNotice}
      />,
    );
    return { onDismissNotice };
  }

  test('an image message renders inside the images section', () => {
    renderEditor({ images: { kind: 'warning', title: 'hero.jpg already exists', detail: null } });

    const message = screen.getByText('hero.jpg already exists');
    const section = message.closest('section');

    // The section it sits in is the one whose heading says Images, rather than
    // the top of a long scrolling editor where it would be out of view.
    expect(section?.querySelector('.section__title')?.textContent).toBe('Images');
  });

  test('a rename message renders in the identity section', () => {
    renderEditor({ identity: { kind: 'error', title: 'Rename failed', detail: 'Taken.' } });

    const section = screen.getByText('Rename failed').closest('section');
    expect(section?.querySelector('.section__title')?.textContent).toBe('Basics');
  });

  test('each message dismisses on its own', () => {
    const { onDismissNotice } = renderEditor({
      images: { kind: 'error', title: 'Upload failed', detail: null },
    });

    fireEvent.click(screen.getByRole('button', { name: 'Dismiss' }));

    expect(onDismissNotice).toHaveBeenCalledWith('images');
  });

  test('no message renders when there is nothing to say', () => {
    renderEditor({});
    expect(screen.queryByRole('alert')).toBeNull();
    expect(screen.queryByRole('status')).toBeNull();
  });
});
