import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import type { CookbookConfig } from '../../src/api.ts';
import { CookbookSettings } from '../../src/components/CookbookSettings.tsx';

const cookbook = {
  title: 'Our table',
  description: 'Family recipes.',
  canonicalOrigin: 'https://recipes.example.com',
};

const request = vi.fn<typeof fetch>();

beforeEach(() => {
  vi.stubGlobal('fetch', request.mockReset());
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

function response(config: CookbookConfig = cookbook, etag: string | null = '"one"') {
  return Response.json({ config }, { headers: etag === null ? {} : { etag } });
}

function failure(status: number, code: string, message: string) {
  return Response.json({ error: { code, message } }, { status });
}

function deferResponse() {
  let finish!: (response: Response) => void;
  request.mockReturnValueOnce(new Promise((resolve) => { finish = resolve; }));
  return finish;
}

function button(name: string) {
  return screen.getByRole('button', { name }) as HTMLButtonElement;
}

function renderSettings() {
  const onSaved = vi.fn();
  render(<CookbookSettings onSaved={onSaved} />);
  const trigger = button('Settings');
  const dialog = screen.getByRole('dialog', { hidden: true }) as HTMLDialogElement;
  // jsdom has the element but not the browser's modal top layer.
  if (typeof dialog.showModal !== 'function') {
    dialog.showModal = () => { dialog.open = true; };
    dialog.close = () => { dialog.open = false; };
  }
  return { trigger, dialog, onSaved };
}

async function openSettings() {
  const view = renderSettings();
  request.mockResolvedValueOnce(response());
  fireEvent.click(view.trigger);
  const title = (await screen.findByLabelText('Title')) as HTMLInputElement;
  const description = screen.getByLabelText('Description') as HTMLTextAreaElement;
  const origin = screen.getByLabelText('Canonical origin') as HTMLInputElement;
  return { ...view, title, description, origin };
}

describe('CookbookSettings', () => {
  test('loads on demand into a named dialog and returns focus on close', async () => {
    const { trigger, dialog } = renderSettings();
    expect(request).not.toHaveBeenCalled();
    expect(trigger.getAttribute('aria-haspopup')).toBe('dialog');
    expect(trigger.getAttribute('aria-controls')).toBe(dialog.id);
    expect(screen.queryByRole('dialog')).toBeNull();

    request.mockResolvedValueOnce(response());
    fireEvent.click(trigger);
    expect(screen.getByRole('dialog', { name: 'Cookbook settings' })).toBe(dialog);
    expect(screen.getByRole('status').textContent).toMatch(/loading/i);
    const title = await screen.findByDisplayValue(cookbook.title);
    expect(document.activeElement).toBe(title);
    expect(screen.getByLabelText('Description')).toHaveProperty('value', cookbook.description);
    expect(screen.getByLabelText('Canonical origin')).toHaveProperty('value', cookbook.canonicalOrigin);
    expect(request.mock.calls[0]?.[0]).toBe('/api/config');
    expect(request.mock.calls[0]?.[1]?.method ?? 'GET').toBe('GET');
    expect(button('Save').disabled).toBe(true);

    fireEvent.click(button('Close'));
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(document.activeElement).toBe(trigger);
  });

  test('sends a full conditional PUT, adopts the normalized result and uses its new ETag', async () => {
    const { title, description, origin, onSaved } = await openSettings();
    const saved = { title: 'Dinner', description: 'For two.', canonicalOrigin: 'https://dinner.test' };
    fireEvent.change(title, { target: { value: '  Dinner  ' } });
    fireEvent.change(description, { target: { value: 'For two. ' } });
    fireEvent.change(origin, { target: { value: 'https://DINNER.test/' } });
    request.mockResolvedValueOnce(response(saved, '"two"'));
    fireEvent.click(button('Save'));

    expect((await screen.findByRole('status')).textContent).toMatch(/settings saved/i);
    const [path, init] = request.mock.calls[1]!;
    expect(path).toBe('/api/config');
    expect(init?.method).toBe('PUT');
    const headers = new Headers(init?.headers);
    expect(headers.get('if-match')).toBe('"one"');
    expect(headers.get('x-kitchook-cms')).toBe('1');
    expect(headers.get('content-type')).toBe('application/json');
    expect(JSON.parse(String(init?.body))).toEqual({
      config: { ...saved, canonicalOrigin: 'https://DINNER.test/' },
    });
    expect(onSaved).toHaveBeenCalledWith(saved);
    expect(origin.value).toBe(saved.canonicalOrigin);
    expect(title.value).toBe(saved.title);
    expect(button('Save').disabled).toBe(true);
    expect(screen.queryByText('Unsaved')).toBeNull();

    // Clearing the optional address removes the property rather than sending an empty string.
    const withoutOrigin = { title: saved.title, description: saved.description };
    fireEvent.change(origin, { target: { value: '' } });
    request.mockResolvedValueOnce(response(withoutOrigin, '"three"'));
    fireEvent.click(button('Save'));
    await waitFor(() => expect(onSaved).toHaveBeenCalledTimes(2));
    const second = request.mock.calls[2]?.[1];
    expect(new Headers(second?.headers).get('if-match')).toBe('"two"');
    expect(JSON.parse(String(second?.body))).toEqual({ config: withoutOrigin });
    expect(origin.value).toBe('');
  });

  test('marks blank fields and non-origin addresses without sending a write', async () => {
    const { title, description, origin } = await openSettings();
    for (const field of [title, description]) {
      const original = field.value;
      fireEvent.change(field, { target: { value: '   ' } });
      fireEvent.click(button('Save'));
      expect(field.getAttribute('aria-invalid')).toBe('true');
      expect(field.getAttribute('aria-describedby')).toBe(screen.getByRole('alert').id);
      expect(document.activeElement).toBe(field);
      fireEvent.change(field, { target: { value: original } });
      expect(screen.queryByRole('alert')).toBeNull();
    }
    for (const value of [
      'bad',
      'ftp://a.test',
      'https://me@a.test',
      'https://a.test/path',
      'https://a.test?q',
      'https://a.test#id',
    ]) {
      fireEvent.change(origin, { target: { value } });
      fireEvent.click(button('Save'));
      expect(screen.getByRole('alert').textContent).toMatch(/HTTP or HTTPS/i);
      expect(origin.value).toBe(value);
      expect(document.activeElement).toBe(origin);
    }
    expect(request).toHaveBeenCalledTimes(1);
  });

  test('a server validation error leaves the draft editable with its original version', async () => {
    const { title, onSaved } = await openSettings();
    fireEvent.change(title, { target: { value: 'Rejected' } });
    request.mockResolvedValueOnce(failure(422, 'VALIDATION_FAILED', 'This title is not allowed.'));
    fireEvent.click(button('Save'));
    expect((await screen.findByRole('alert')).textContent).toContain('This title is not allowed.');
    expect(title.value).toBe('Rejected');
    expect(onSaved).not.toHaveBeenCalled();
    fireEvent.change(title, { target: { value: 'Corrected' } });
    request.mockResolvedValueOnce(response({ ...cookbook, title: 'Corrected' }));
    fireEvent.click(button('Save'));
    await screen.findByText(/settings saved/i);
    expect(new Headers(request.mock.calls[2]?.[1]?.headers).get('if-match')).toBe('"one"');
  });

  test('a stale replacement stays blocked until a confirmed reload succeeds', async () => {
    const { title, onSaved } = await openSettings();
    fireEvent.change(title, { target: { value: 'My draft' } });
    request.mockResolvedValueOnce(failure(412, 'CONFLICT', 'File changed.'));
    fireEvent.click(button('Save'));
    expect((await screen.findByRole('alert')).textContent).toMatch(/nothing was overwritten/i);
    expect(title.value).toBe('My draft');
    expect(button('Save').disabled).toBe(true);
    expect(onSaved).not.toHaveBeenCalled();
    const confirm = vi.spyOn(window, 'confirm').mockReturnValueOnce(false).mockReturnValue(true);
    fireEvent.click(button('Reload'));
    expect(confirm).toHaveBeenCalledWith(expect.stringMatching(/discard unsaved/i));
    expect(request).toHaveBeenCalledTimes(2);

    request.mockRejectedValueOnce(new Error('Offline'));
    fireEvent.click(button('Reload'));
    await screen.findByText('Offline');
    expect(title.value).toBe('My draft');
    expect(button('Save').disabled).toBe(true);

    request.mockResolvedValueOnce(response({ ...cookbook, title: 'From disk' }, '"new"'));
    fireEvent.click(button('Reload'));
    await screen.findByDisplayValue('From disk');
    expect(screen.queryByRole('alert')).toBeNull();
    expect(screen.queryByText('Unsaved')).toBeNull();
    fireEvent.change(title, { target: { value: 'Merged' } });
    request.mockResolvedValueOnce(response({ ...cookbook, title: 'Merged' }));
    fireEvent.click(button('Save'));
    await screen.findByText(/settings saved/i);
    expect(new Headers(request.mock.calls[4]?.[1]?.headers).get('if-match')).toBe('"new"');
  });

  test('guards Close, native Escape cancellation and page unload only while dirty', async () => {
    const { title, dialog, trigger } = await openSettings();
    const confirm = vi.spyOn(window, 'confirm').mockReturnValue(false);
    const unload = () => window.dispatchEvent(new Event('beforeunload', { cancelable: true }));
    expect(unload()).toBe(true);
    fireEvent.change(title, { target: { value: 'Unsaved title' } });
    expect(unload()).toBe(false);
    fireEvent.click(button('Close'));
    fireEvent(dialog, new Event('cancel', { cancelable: true }));
    expect(confirm).toHaveBeenCalledTimes(2);
    expect(dialog.open).toBe(true);
    expect(title.value).toBe('Unsaved title');
    confirm.mockReturnValue(true);
    fireEvent(dialog, new Event('cancel', { cancelable: true }));
    expect(dialog.open).toBe(false);
    expect(document.activeElement).toBe(trigger);
    expect(unload()).toBe(true);
  });

  test('a failed load and a missing ETag both offer reload without permitting unsafe writes', async () => {
    const { trigger } = renderSettings();
    request.mockResolvedValueOnce(failure(500, 'INTERNAL_ERROR', 'Could not read the file.'));
    fireEvent.click(trigger);
    expect((await screen.findByRole('alert')).textContent).toContain('Could not read the file.');
    expect(button('Save').disabled).toBe(true);
    request.mockResolvedValueOnce(response(cookbook, null));
    fireEvent.click(button('Reload'));
    expect((await screen.findByRole('alert')).textContent).toMatch(/ETag/);
    expect(screen.getByLabelText('Title')).toHaveProperty('readOnly', true);
    expect(button('Save').disabled).toBe(true);
    expect(request).toHaveBeenCalledTimes(2);
  });

  test('closing during a read prevents its response from replacing a reopened draft', async () => {
    const { trigger } = renderSettings();
    const finish = deferResponse();
    fireEvent.click(trigger);
    fireEvent.click(button('Close'));
    request.mockResolvedValueOnce(response());
    fireEvent.click(trigger);
    const title = await screen.findByLabelText('Title');
    fireEvent.change(title, { target: { value: 'Keep me' } });
    await act(async () => finish(response({ ...cookbook, title: 'Late result' })));
    expect(title).toHaveProperty('value', 'Keep me');
  });

  test('a pending save cannot be interrupted by editing, reloading or closing', async () => {
    const { title, dialog } = await openSettings();
    fireEvent.change(title, { target: { value: 'Saving now' } });
    const finish = deferResponse();
    fireEvent.click(button('Save'));
    expect(title.disabled).toBe(true);
    expect(button('Saving…').disabled).toBe(true);
    expect(button('Reload').disabled).toBe(true);
    expect(button('Close').disabled).toBe(true);
    fireEvent(dialog, new Event('cancel', { cancelable: true }));
    expect(dialog.open).toBe(true);
    finish(response({ ...cookbook, title: 'Saving now' }));
    await screen.findByText(/settings saved/i);
    expect(title.disabled).toBe(false);
  });
});
