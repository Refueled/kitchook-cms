import { describe, expect, test, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import { FrontmatterEditor } from '../../src/components/FrontmatterEditor.tsx';
import { toFormState } from '../../src/form.ts';
import type { FrontmatterView } from '../../src/types.ts';

const VIEW: FrontmatterView = {
  title: 'Chicken Tikka Masala',
  description: 'A curry.',
  aliases: [],
  tags: ['chicken'],
  categories: [],
  cuisine: [],
  meal: [],
  prep_minutes: 20,
  cook_minutes: null,
  total_minutes: null,
  servings: 4,
  difficulty: null,
  favorite: false,
  image: 'hero.jpg',
  source: null,
  created: null,
  updated: null,
  status: 'active',
};

type Props = Parameters<typeof FrontmatterEditor>[0];

function renderEditor(overrides: Partial<Props> = {}, form = toFormState(VIEW)) {
  const handlers = {
    onChange: vi.fn(),
    onUpload: vi.fn(),
    onRename: vi.fn(),
    onDeleteImage: vi.fn(),
    onDismissNotice: vi.fn(),
  };

  const view = render(
    <FrontmatterEditor
      slug="chicken-tikka-masala"
      form={form}
      images={['hero.jpg', 'extra.png']}
      disabled={false}
      canRename
      errors={[]}
      notices={{}}
      imageUrlFor={(name) => `/api/recipes/chicken-tikka-masala/images/${name}`}
      {...handlers}
      {...overrides}
    />,
  );

  return { ...handlers, container: view.container };
}

describe('FrontmatterEditor', () => {
  test('every image in the directory is listed with a preview', () => {
    const { container } = renderEditor();

    // The thumbnails are decorative (the file name sits next to each one), so
    // they are deliberately not exposed as images to assistive technology.
    const sources = [...container.querySelectorAll('img')].map((image) => image.getAttribute('src'));
    expect(sources).toEqual([
      '/api/recipes/chicken-tikka-masala/images/hero.jpg',
      '/api/recipes/chicken-tikka-masala/images/extra.png',
    ]);
  });

  test('the recipe image is marked and cannot be selected or deleted', () => {
    renderEditor();

    expect(screen.getByText('Recipe image')).toBeDefined();

    // Only the non-recipe image offers "Use".
    expect(screen.getAllByRole('button', { name: 'Use' })).toHaveLength(1);

    // The recipe image's delete control is disabled, because removing it would
    // leave the frontmatter pointing at a file that is not there.
    const dels = screen.getAllByRole('button', { name: /^delete /i });
    expect(dels[0]!.hasAttribute('disabled')).toBe(true);
    expect(dels[1]!.hasAttribute('disabled')).toBe(false);
  });

  test('choosing a different image reports the whole form with it set', () => {
    const { onChange } = renderEditor();

    fireEvent.click(screen.getByRole('button', { name: 'Use' }));

    expect(onChange).toHaveBeenCalledTimes(1);
    expect(onChange.mock.calls[0]?.[0]).toMatchObject({ image: 'extra.png' });
  });

  test('deleting an image reports that file name', () => {
    const { onDeleteImage, onChange } = renderEditor();

    fireEvent.click(screen.getByRole('button', { name: 'Delete extra.png' }));

    expect(onDeleteImage).toHaveBeenCalledWith('extra.png');
    expect(onChange).not.toHaveBeenCalled();
  });

  test('clearing the recipe image is available only when one is set', () => {
    const { onChange } = renderEditor();
    fireEvent.click(screen.getByRole('button', { name: /clear recipe image/i }));
    expect(onChange.mock.calls[0]?.[0]).toMatchObject({ image: '' });

    renderEditor({}, toFormState({ ...VIEW, image: null }));
    expect(
      screen.getAllByRole('button', { name: /clear recipe image/i })[1]!.hasAttribute('disabled'),
    ).toBe(true);
  });

  test('a referenced image that is missing is called out', () => {
    renderEditor({}, toFormState({ ...VIEW, image: 'gone.jpg' }));

    expect(screen.getByText(/missing from the recipe folder/i)).toBeDefined();
    expect(screen.getByText('Missing')).toBeDefined();
  });

  test('renaming is unavailable while there are unsaved changes', () => {
    renderEditor({ canRename: false });

    expect(screen.getByRole('button', { name: 'Rename' }).hasAttribute('disabled')).toBe(true);
    expect(screen.getByText(/save your other changes first/i)).toBeDefined();
  });

  test('a new slug must differ before it can be applied', () => {
    renderEditor();

    const rename = screen.getByRole('button', { name: 'Rename' });
    expect(rename.hasAttribute('disabled')).toBe(true);

    fireEvent.change(screen.getByLabelText('Address'), { target: { value: 'tikka-masala' } });
    expect(rename.hasAttribute('disabled')).toBe(false);
  });

  test('renaming reports the trimmed slug', () => {
    const { onRename } = renderEditor();

    fireEvent.change(screen.getByLabelText('Address'), { target: { value: '  tikka-masala  ' } });
    fireEvent.click(screen.getByRole('button', { name: 'Rename' }));

    expect(onRename).toHaveBeenCalledWith('tikka-masala');
  });

  test('the slug field warns which URL changes', () => {
    renderEditor();

    expect(screen.getByText(/address of this recipe on your site/i).textContent ?? '').toContain(
      '/recipes/chicken-tikka-masala/',
    );

    fireEvent.change(screen.getByLabelText('Address'), { target: { value: 'tikka-masala' } });
    expect(screen.getByText(/address of this recipe on your site/i).textContent ?? '').toContain(
      '/recipes/tikka-masala/',
    );
  });

  test('editing a field reports the whole form, not just the field', () => {
    const { onChange } = renderEditor();

    fireEvent.change(screen.getByLabelText('Title'), { target: { value: 'Renamed' } });

    expect(onChange).toHaveBeenCalledTimes(1);
    expect(onChange.mock.calls[0]?.[0]).toMatchObject({
      title: 'Renamed',
      image: 'hero.jpg',
      prepMinutes: '20',
    });
  });

  test('uploads are reported as files', () => {
    const { onUpload } = renderEditor();

    const file = new File(['x'], 'new.png', { type: 'image/png' });
    fireEvent.change(screen.getByLabelText('Upload image file'), {
      target: { files: [file] },
    });

    expect(onUpload).toHaveBeenCalledWith(file);
  });

  test('all controls are disabled while a request is in flight', () => {
    renderEditor({ disabled: true });

    expect((screen.getByLabelText('Title') as HTMLInputElement).disabled).toBe(true);
    expect(screen.getByLabelText('Address')).toHaveProperty('disabled', true);
    expect(screen.getByRole('button', { name: 'Rename' }).hasAttribute('disabled')).toBe(true);
  });

  test('a field with a problem is marked where it is, not only in the summary', () => {
    renderEditor({ errors: [{ field: 'title', message: 'A title is required.' }] });

    const input = screen.getByLabelText('Title') as HTMLInputElement;

    // Both cues, because the page-level summary can be scrolled out of view.
    expect(screen.getByText('A title is required.')).toBeDefined();
    expect(input.getAttribute('aria-invalid')).toBe('true');
    expect(input.closest('.field')?.className).toContain('field--invalid');
  });

  test('a numeric field can be marked too', () => {
    renderEditor({ errors: [{ field: 'prepMinutes', message: 'Prep minutes must be a whole number.' }] });

    const input = screen.getByLabelText('Prep minutes') as HTMLInputElement;
    expect(input.getAttribute('aria-invalid')).toBe('true');
    expect(input.closest('.field')?.className).toContain('field--invalid');

    // The message sits under its own field, not under a neighbour.
    const marked = [...document.querySelectorAll('.field--invalid')];
    expect(marked).toHaveLength(1);
    expect(marked[0]?.textContent).toContain('Prep minutes must be a whole number.');
  });

  test('nothing is marked when there is nothing wrong', () => {
    renderEditor({ errors: [] });

    expect(screen.queryByText(/must be a whole number/i)).toBeNull();
    expect(document.querySelectorAll('.field--invalid')).toHaveLength(0);
    expect(screen.getByLabelText('Title').getAttribute('aria-invalid')).toBe('false');
  });
});
