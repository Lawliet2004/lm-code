import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import { FileResult } from './FileResult';
it('defers file code and raw serialization until their disclosures open', () => {
  const raw = { toJSON: () => { throw new Error('raw accessed too early'); } };
  render(<FileResult path="src/very-long-file.ts" content="const value = 1;" raw={raw} />);
  expect(screen.queryByLabelText('typescript source')).toBeNull();
  fireEvent.click(document.querySelector('.file-result > summary')!);
  const code = screen.getByLabelText('typescript source');
  expect(code).toHaveTextContent('const value = 1;');
  fireEvent.click(document.querySelector('.file-result > summary')!);
  expect(screen.getByLabelText('typescript source')).toBe(code);
});

it('numbers lines from the start of the range and copies the file text only', async () => {
  const writeText = vi.fn().mockResolvedValue(undefined);
  Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText } });
  render(<FileResult initiallyOpen path="src/a.ts" lineRange="lines 9–10" content={'9: const a = 1;\n10: const b = 2;'} raw={{}} />);
  expect(document.querySelector('.code-block-line-numbers')?.textContent).toBe('9\n10');
  expect(screen.getByLabelText('typescript source').textContent).toBe('const a = 1;\nconst b = 2;');
  fireEvent.click(screen.getByRole('button', { name: 'Copy code block' }));
  await waitFor(() => expect(writeText).toHaveBeenCalledWith('const a = 1;\nconst b = 2;'));
});
