import { Suspense } from 'react';
import { act, render, screen } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import { onDemand } from './onDemand';

const module = { Hello: ({ name }: { name: string }) => <p>Hello {name}</p> };
const show = (Hello: React.ComponentType<{ name: string }>) => <Suspense fallback={<p>Loading</p>}><Hello name="you" /></Suspense>;

it('draws in the same frame once its module has been fetched', async () => {
  const load = vi.fn(async () => module);
  const code = onDemand(load);
  const Hello = code.component('Hello');
  expect(load).not.toHaveBeenCalled();
  await act(async () => { code.preload(); });
  render(show(Hello));
  expect(screen.queryByText('Loading')).toBeNull();
  expect(screen.getByText('Hello you')).toBeInTheDocument();
  expect(load).toHaveBeenCalledTimes(1);
});

it('still loads by itself when nobody asked for it earlier', async () => {
  const Hello = onDemand(async () => module).component('Hello');
  render(show(Hello));
  expect(screen.getByText('Loading')).toBeInTheDocument();
  expect(await screen.findByText('Hello you')).toBeInTheDocument();
});

it('tries again after a preload that failed', async () => {
  const load = vi.fn<() => Promise<typeof module>>().mockRejectedValueOnce(new Error('offline')).mockResolvedValue(module);
  const code = onDemand(load);
  await act(async () => { code.preload(); });
  render(show(code.component('Hello')));
  expect(await screen.findByText('Hello you')).toBeInTheDocument();
  expect(load).toHaveBeenCalledTimes(2);
});
