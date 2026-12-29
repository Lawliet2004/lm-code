import { render, screen } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import { Execution } from './Execution';
vi.mock('../lib/api', () => ({ nativeAvailable: true, errorMessage: String, api: {
  getExecutionConfig: async () => ({ pythonPath: '/usr/bin/python3', nodePath: '', powershellPath: '' }),
} }));

it('configures interpreters without the retired web search settings', async () => {
  render(<Execution />);
  expect(await screen.findByDisplayValue('/usr/bin/python3')).toBeInTheDocument();
  expect(screen.queryByText(/web search|research/i)).toBeNull();
});
