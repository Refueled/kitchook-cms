import { afterEach, describe, expect, test, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import App from '../../src/App.tsx';
import type { FrontmatterView, RecipeDetail, RecipeSummary, TrashEntry } from '../../src/types.ts';

function draft(slug: string, title: string) {
  const frontmatter: FrontmatterView = {
    title,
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
    image: null,
    source: null,
    created: null,
    updated: null,
    status: 'draft',
  };
  const common = { slug, frontmatter, frontmatterError: null, images: [] };
  const summary: RecipeSummary = { ...common, validSlug: true, hasDocument: true };
  const detail: RecipeDetail = {
    ...common,
    text: `---\ntitle: ${title}\nstatus: draft\n---\n`,
    body: '',
    sections: [],
  };
  return { summary, detail };
}

const soup = draft('soup', 'Tomato soup');
const rice = draft('rice', 'Steamed rice');
const soupTag = '"soup-v1"';
const trashed: TrashEntry = {
  name: 'soup-2026-09-11T10-00-00-000Z',
  slug: 'soup',
  deletedAt: '2026-09-11T10-00-00-000Z',
};

async function renderApp(entries: TrashEntry[] = []) {
  const cookbook = { recipes: [soup.summary, rice.summary], entries };
  const request = vi.spyOn(globalThis, 'fetch').mockImplementation(async (path, init) => {
    switch (`${init?.method ?? 'GET'} ${path}`) {
      case 'GET /api/health':
        return Response.json({ ok: true, title: 'My cookbook', contentDir: '/cookbook/recipes' });
      case 'GET /api/recipes':
        return Response.json({ recipes: cookbook.recipes, problems: [] });
      case 'GET /api/trash':
        return Response.json({ entries: cookbook.entries });
      case 'GET /api/recipes/soup':
        return Response.json(soup.detail, { headers: { etag: soupTag } });
      case 'GET /api/recipes/rice':
        return Response.json(rice.detail, { headers: { etag: '"rice-v1"' } });
      default:
        throw new Error(`Unexpected request: ${init?.method} ${path}`);
    }
  });

  const { container } = render(<App />);
  // jsdom has no scrolling implementation for the editor's conflict notice.
  container.querySelector<HTMLElement>('.editor-pane')!.scrollTo = vi.fn();
  await screen.findByDisplayValue('Tomato soup');
  request.mockClear();
  return { cookbook, request };
}

function button(name: string | RegExp) {
  return screen.getByRole('button', { name });
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe('App', () => {
  test('browsing the library and returning to the same recipe preserves unsaved edits', async () => {
    const { request } = await renderApp();
    fireEvent.change(screen.getByLabelText('Title'), { target: { value: 'Roasted tomato soup' } });
    fireEvent.click(button('Library'));
    expect(button('Editor').getAttribute('aria-expanded')).toBe('true');
    fireEvent.click(button(/Tomato soup/));
    expect(button('Library').getAttribute('aria-expanded')).toBe('false');
    expect(screen.getByLabelText('Title')).toHaveProperty('value', 'Roasted tomato soup');
    expect(request).not.toHaveBeenCalled();
  });

  test('jumping to a metadata section moves focus without reloading the draft', async () => {
    const { request } = await renderApp();
    const target = document.getElementById('source')!;
    target.scrollIntoView = vi.fn();
    fireEvent.change(screen.getByLabelText('Jump to section'), { target: { value: 'source' } });
    expect(document.activeElement).toBe(target);
    expect(target.scrollIntoView).toHaveBeenCalledOnce();
    expect(request).not.toHaveBeenCalled();
  });

  test('loads trash on startup and restores an occupied slug under a new name', async () => {
    const { cookbook, request } = await renderApp([trashed]);
    fireEvent.click(screen.getByText('Trash (1)'));
    fireEvent.click(button('Use a new slug to restore soup'));
    fireEvent.change(screen.getByLabelText('New slug for soup'), { target: { value: 'old-soup' } });

    request.mockImplementationOnce(async () => {
      cookbook.entries = [];
      cookbook.recipes.push({ ...soup.summary, slug: 'old-soup' });
      return Response.json({ from: trashed.name, slug: 'old-soup', url: '/recipes/old-soup/' });
    });
    fireEvent.click(button('Confirm restore'));

    await screen.findByRole('button', { name: /old-soup/ });
    expect(request).toHaveBeenCalledWith(
      `/api/trash/${trashed.name}/restore`,
      expect.objectContaining({ method: 'POST', body: JSON.stringify({ to: 'old-soup' }) }),
    );
    expect(screen.getByText('Trash (0)')).toBeDefined();
  });

  test.each([
    { action: /Steamed rice/, title: 'Steamed rice' },
    { action: 'Revert', title: 'Tomato soup' },
  ])('$action discards dirty edits only after confirmation', async ({ action, title }) => {
    const { request } = await renderApp();
    const confirm = vi.spyOn(window, 'confirm').mockReturnValueOnce(false).mockReturnValueOnce(true);
    fireEvent.change(screen.getByLabelText('Title'), { target: { value: 'Spicy soup' } });

    fireEvent.click(button(action));
    expect(confirm).toHaveBeenCalledWith(expect.stringMatching(/discard unsaved edits.*soup/i));
    expect(request).not.toHaveBeenCalled();
    expect(button(/Tomato soup/).getAttribute('aria-current')).toBe('true');
    expect(screen.getByLabelText('Title')).toHaveProperty('value', 'Spicy soup');

    fireEvent.click(button(action));
    await screen.findByDisplayValue(title);
    expect(confirm).toHaveBeenCalledTimes(2);
    expect(screen.queryByText('Unsaved')).toBeNull();
  });

  test('a failed selection keeps the original recipe selected and its edits intact', async () => {
    const { request } = await renderApp();
    vi.spyOn(window, 'confirm').mockReturnValue(true);
    fireEvent.change(screen.getByLabelText('Title'), { target: { value: 'Spicy soup' } });
    request.mockResolvedValueOnce(
      Response.json({ error: { code: 'NOT_FOUND', message: 'Recipe not found.' } }, { status: 404 }),
    );
    fireEvent.click(button(/Steamed rice/));

    expect((await screen.findByRole('alert')).textContent).toContain('Could not open rice');
    expect(button(/Tomato soup/).getAttribute('aria-current')).toBe('true');
    expect(screen.getByLabelText('Title')).toHaveProperty('value', 'Spicy soup');
    expect(screen.getByText('Unsaved')).toBeDefined();
  });

  test('undo and redo stay local and a successful structured save starts a new history', async () => {
    const { request } = await renderApp();
    const title = screen.getByLabelText('Title');
    title.focus();
    fireEvent.change(title, { target: { value: 'Spicy' } });
    fireEvent.change(title, { target: { value: 'Spicy soup' } });
    fireEvent.click(button('Undo'));
    expect(title).toHaveProperty('value', 'Tomato soup');
    expect(button('Save')).toHaveProperty('disabled', true);
    fireEvent.click(button('Redo'));
    expect(title).toHaveProperty('value', 'Spicy soup');
    expect(request).not.toHaveBeenCalled();

    request.mockResolvedValueOnce(Response.json({ changed: true }))
      .mockResolvedValueOnce(Response.json(draft('soup', 'Spicy soup').detail, { headers: { etag: '"v2"' } }));
    fireEvent.click(button('Save'));
    await screen.findByText('Saved soup');
    expect(request.mock.calls[0]).toEqual(['/api/recipes/soup', expect.objectContaining({
      method: 'PATCH', body: JSON.stringify({ fields: { title: 'Spicy soup' }, sections: {} }),
    })]);
    expect(button('Undo')).toHaveProperty('disabled', true);
    expect(button('Redo')).toHaveProperty('disabled', true);
  });

  test('a stale plain-text save preserves the draft and does not upgrade If-Match on retry', async () => {
    const { request } = await renderApp();
    fireEvent.click(button('Plain text'));
    const edited = soup.detail.text.replace('Tomato soup', 'Spicy soup');
    fireEvent.change(await screen.findByLabelText('Recipe file'), { target: { value: edited } });
    request.mockClear();

    for (let attempt = 1; attempt <= 2; attempt++) {
      request.mockResolvedValueOnce(
        Response.json(
          { error: { code: 'STALE', message: 'The file changed.' } },
          { status: 412, headers: { etag: '"soup-v2"' } },
        ),
      );
      fireEvent.click(button('Save'));

      expect((await screen.findByRole('alert')).textContent).toMatch(/nothing was overwritten.*revert/i);
      expect(screen.getByLabelText('Recipe file')).toHaveProperty('value', edited);
      expect(request).toHaveBeenCalledTimes(attempt);
      const [path, init] = request.mock.calls[attempt - 1]!;
      expect(path).toBe('/api/recipes/soup');
      expect(init?.method).toBe('PUT');
      expect(init?.body).toBe(JSON.stringify({ text: edited }));
      expect(new Headers(init?.headers).get('If-Match')).toBe(soupTag);
      fireEvent.click(button('Dismiss'));
    }
  });

  test('sends the loaded ETag in If-Match on delete and refreshes the trash', async () => {
    const { cookbook, request } = await renderApp();
    vi.spyOn(window, 'confirm').mockReturnValue(true);
    request.mockImplementationOnce(async () => {
      cookbook.recipes = [rice.summary];
      cookbook.entries = [trashed];
      return Response.json({ slug: 'soup', trashPath: `.trash/${trashed.name}` });
    });
    fireEvent.click(button('Delete'));

    await screen.findByText('Trash (1)');
    const [path, init] = request.mock.calls[0]!;
    expect(path).toBe('/api/recipes/soup');
    expect(init?.method).toBe('DELETE');
    expect(new Headers(init?.headers).get('If-Match')).toBe(soupTag);
    expect(screen.queryByLabelText('Title')).toBeNull();
  });
});
