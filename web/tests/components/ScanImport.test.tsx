import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { ScanImport } from '../../src/components/ScanImport.tsx';

const dialog = HTMLDialogElement.prototype;
const original = { showModal: dialog.showModal, close: dialog.close };
beforeEach(() => {
  dialog.showModal = function () { this.open = true; };
  dialog.close = function () { this.open = false; };
});
afterEach(() => {
  cleanup();
  Object.assign(dialog, original);
  vi.restoreAllMocks();
});

function button(name: string) { return screen.getByRole('button', { name }); }
function change(label: string, value: string) {
  fireEvent.change(screen.getByLabelText(label), { target: { value } });
}
function open(available = true) {
  const request = vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(Response.json({ available }));
  render(<ScanImport disabled={false} canCreate={() => true} onCreated={vi.fn()} />);
  fireEvent.click(button('Import scan'));
  return request;
}
async function configure() {
  await screen.findByLabelText('Recipe scan');
  change('API base URL', 'https://provider.test/v1');
  change('Vision model', 'test-model');
  change('API key', 'dummy-test-credential');
}

test('missing optional importer shows setup instructions without collecting credentials', async () => {
  const request = open(false);
  await screen.findByText('KITCHOOK_INGEST_DIR');
  expect(screen.queryByLabelText('API key')).toBeNull();
  expect(request).toHaveBeenCalledTimes(1);
});

test('probe never sends the scan, changing providers revokes consent and closing clears the key', async () => {
  const request = open();
  await configure();
  const input = screen.getByLabelText('Recipe scan');
  fireEvent.drop(input, { dataTransfer: { files: [new File(['private'], 'private-name.PNG')] } });
  expect(button('Extract recipe')).toHaveProperty('disabled', true);
  fireEvent.click(screen.getByRole('checkbox'));
  expect(button('Extract recipe')).toHaveProperty('disabled', false);
  request.mockResolvedValueOnce(Response.json({ ok: true }));
  fireEvent.click(button('Test vision'));
  await screen.findByText('Vision check passed.');
  expect(JSON.parse(String(request.mock.calls[1]?.[1]?.body))).toEqual({
    action: 'check', model: 'test-model', baseUrl: 'https://provider.test/v1', apiKey: 'dummy-test-credential',
  });
  change('Vision model', 'another');
  expect(screen.getByRole('checkbox')).toHaveProperty('checked', false);
  expect(screen.queryByText('Vision check passed.')).toBeNull();
  fireEvent.click(button('Close'));
  request.mockResolvedValueOnce(Response.json({ available: true }));
  fireEvent.click(button('Import scan'));
  expect(await screen.findByLabelText('API key')).toHaveProperty('value', '');
  expect(screen.getByLabelText('Vision model')).toHaveProperty('value', 'another');
  expect(screen.queryByText('private-name.PNG')).toBeNull();
});

test('rejects invalid files, omits filename from extraction, requires fresh consent after failure', async () => {
  const request = open();
  await configure();
  const input = screen.getByLabelText('Recipe scan');
  fireEvent.change(input, { target: { files: [new File(['x'], 'not-a-scan.txt')] } });
  expect(screen.getByRole('alert').textContent).toContain('JPEG');
  fireEvent.change(input, { target: { files: [new File(['foo'], 'private-name.PDF')] } });
  fireEvent.click(screen.getByRole('checkbox'));
  request.mockResolvedValueOnce(Response.json({ error: { message: 'Check failed' } }, { status: 422 }));
  fireEvent.click(button('Extract recipe'));
  expect((await screen.findByRole('alert')).textContent).toContain('Check failed');
  const init = request.mock.calls[1]?.[1];
  expect(JSON.parse(String(init?.body))).toEqual({
    action: 'extract', model: 'test-model', baseUrl: 'https://provider.test/v1', apiKey: 'dummy-test-credential',
    extension: '.pdf', data: 'Zm9v', allowUpload: true,
  });
  expect(new Headers(init?.headers).get('x-kitchook-cms')).toBe('1');
  expect(button('Extract recipe')).toHaveProperty('disabled', true);
});

test('a slug collision retains the review and retry sends only reviewed fields, not credentials or images', async () => {
  const request = open();
  await configure();
  fireEvent.change(screen.getByLabelText('Recipe scan'), { target: { files: [new File(['foo'], 'image.png')] } });
  fireEvent.click(screen.getByRole('checkbox'));
  request.mockResolvedValueOnce(Response.json({
    ok: true,
    pages: [{ preview: 'data:image/jpeg;base64,Zm9v', transcription: 'Soup' }],
    recipe: {
      title: { value: 'Soup' }, ingredientGroups: [{ name: null, ingredients: [{ sourceText: 'Salt' }] }],
      instructions: [{ sourceText: 'Serve.' }], notes: [], warnings: [],
    },
  }));
  fireEvent.click(button('Extract recipe'));
  await screen.findByText('Review scan');
  expect(request).toHaveBeenCalledTimes(2);
  expect(button('Create draft')).toHaveProperty('disabled', true);
  change('Title', 'New soup');
  fireEvent.click(screen.getByRole('checkbox'));
  request.mockResolvedValueOnce(Response.json({ error: { code: 'ALREADY_EXISTS' } }, { status: 409 }));
  fireEvent.click(button('Create draft'));
  expect((await screen.findByRole('alert')).textContent).toContain('already in use');
  expect(screen.getByLabelText('Title')).toHaveProperty('value', 'New soup');
  change('Slug', 'my-soup');
  fireEvent.click(screen.getByRole('checkbox'));
  request.mockResolvedValueOnce(Response.json({ slug: 'my-soup' }, { status: 201 }));
  fireEvent.click(button('Create draft'));
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  const [url, init] = request.mock.calls[3]!;
  expect(url).toBe('/api/ingest/draft');
  expect(JSON.parse(String(init?.body))).toEqual({
    title: 'New soup', slug: 'my-soup', ingredientGroups: [{ name: null, ingredients: ['Salt'] }],
    instructions: ['Serve.'], notes: [], reviewed: true,
  });
});

test('cancelling extraction aborts the request without making a draft', async () => {
  const request = open();
  await configure();
  fireEvent.change(screen.getByLabelText('Recipe scan'), { target: { files: [new File(['foo'], 'image.png')] } });
  fireEvent.click(screen.getByRole('checkbox'));
  request.mockImplementationOnce(() => new Promise(() => {}));
  fireEvent.click(button('Extract recipe'));
  await waitFor(() => expect(request).toHaveBeenCalledTimes(2));
  vi.spyOn(window, 'confirm').mockReturnValue(true);
  fireEvent.click(button('Cancel'));
  expect(request.mock.calls[1]?.[1]?.signal?.aborted).toBe(true);
  expect(screen.queryByRole('dialog')).toBeNull();
});
