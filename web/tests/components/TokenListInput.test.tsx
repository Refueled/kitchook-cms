import { describe, expect, test, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import { TokenListInput } from '../../src/components/TokenListInput.tsx';

function renderInput(values: string[] = []) {
  const onChange = vi.fn();
  const view = render(
    <TokenListInput label="Tags" values={values} onChange={onChange} placeholder="chicken" />,
  );

  const input = screen.getByLabelText('Tags') as HTMLInputElement;

  return { onChange, input, view };
}

describe('TokenListInput', () => {
  test('existing values render as chips', () => {
    renderInput(['chicken', 'curry']);

    expect(screen.getByText('chicken')).toBeDefined();
    expect(screen.getByText('curry')).toBeDefined();
  });

  test('Enter commits the typed value and clears the field', () => {
    const { onChange, input } = renderInput();

    fireEvent.change(input, { target: { value: 'chicken' } });
    fireEvent.keyDown(input, { key: 'Enter' });

    expect(onChange).toHaveBeenCalledWith(['chicken']);
    expect(input.value).toBe('');
  });

  test('a comma commits too, so pasting a list works', () => {
    const { onChange, input } = renderInput();

    fireEvent.change(input, { target: { value: 'curry' } });
    fireEvent.keyDown(input, { key: ',' });

    expect(onChange).toHaveBeenCalledWith(['curry']);
  });

  test('the committed value is trimmed', () => {
    const { onChange, input } = renderInput();

    fireEvent.change(input, { target: { value: '  curry  ' } });
    fireEvent.keyDown(input, { key: 'Enter' });

    expect(onChange).toHaveBeenCalledWith(['curry']);
  });

  test('blank and duplicate values are not added', () => {
    const { onChange, input } = renderInput(['chicken']);

    fireEvent.keyDown(input, { key: 'Enter' });
    expect(onChange).not.toHaveBeenCalled();

    fireEvent.change(input, { target: { value: 'chicken' } });
    fireEvent.keyDown(input, { key: 'Enter' });
    expect(onChange).not.toHaveBeenCalled();
  });

  test('the remove control drops only the named value', () => {
    const { onChange } = renderInput(['chicken', 'curry']);

    fireEvent.click(screen.getByRole('button', { name: /remove chicken/i }));

    expect(onChange).toHaveBeenCalledWith(['curry']);
  });

  test('Backspace on an empty field removes the last value', () => {
    const { onChange, input } = renderInput(['chicken', 'curry']);

    fireEvent.keyDown(input, { key: 'Backspace' });

    expect(onChange).toHaveBeenCalledWith(['chicken']);
  });

  test('Backspace while typing does not remove a value', () => {
    const { onChange, input } = renderInput(['chicken']);

    fireEvent.change(input, { target: { value: 'cur' } });
    fireEvent.keyDown(input, { key: 'Backspace' });

    expect(onChange).not.toHaveBeenCalled();
  });

  test('blurring commits what was typed', () => {
    const { onChange, input } = renderInput();

    fireEvent.change(input, { target: { value: 'dinner' } });
    fireEvent.blur(input);

    expect(onChange).toHaveBeenCalledWith(['dinner']);
  });
});
