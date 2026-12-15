import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { expect, it, vi } from 'vitest';
import { ProjectDocuments } from './ProjectDocuments';
import { api } from '../lib/api';

vi.mock('../lib/api', () => ({
  nativeAvailable: true,
  errorMessage: String,
  api: {
    documentIndexStatus: vi.fn().mockResolvedValue({ enabled: false, paths: [] }),
    saveDocumentIndex: vi.fn(async (_root, enabled, paths) => ({ enabled, paths: enabled ? paths : [] })),
  },
}));

it('keeps document setup separate from enabling or deleting a selection', async () => {
  const user = userEvent.setup();
  render(<ProjectDocuments root="/project" busy={false} />);
  const toggle = screen.getByRole('button', { name: /Local document retrieval/ });
  expect(toggle).toHaveAttribute('aria-expanded', 'false');
  expect(screen.queryByRole('textbox')).toBeNull();
  await user.click(toggle);
  const paths = screen.getByRole('textbox', { name: 'Document paths, one per line' });
  await user.type(paths, 'notes.md');
  await user.click(toggle);
  expect(paths).not.toBeVisible();
  expect(api.saveDocumentIndex).not.toHaveBeenCalled();
  await user.click(toggle);
  expect(paths).toHaveValue('notes.md');
  await user.click(screen.getByRole('button', { name: 'Enable project documents' }));
  expect(api.saveDocumentIndex).toHaveBeenCalledWith('/project', true, ['notes.md']);
  expect(toggle).toHaveTextContent('On');
  await user.click(toggle);
  expect(api.saveDocumentIndex).toHaveBeenCalledTimes(1);
  await user.click(toggle);
  await user.click(screen.getByRole('button', { name: 'Disable and delete selection' }));
  expect(toggle).toHaveTextContent('Off');
  expect(paths).toHaveValue('');
});
