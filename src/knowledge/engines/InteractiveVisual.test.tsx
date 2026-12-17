import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { MarkdownView } from '../../components/MarkdownView';
import { extractArtifacts } from '../../lib/canvas';
import type { Message } from '../../lib/types';
import type { FrameInput, FrameResult } from '../visual/protocol';
import { parseKnowledgeFence } from '../artifacts/parser';

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

const code = '// Oscillation\nconst a=slider("Amplitude",0,10,1,4); animate(3);';
const content = '```lm-visual\n' + code + '\n```';

it('preserves visual source and revision identity and supports new and legacy quiz fences', () => {
  const messages = [content, content.replace('animate(3)', 'animate(5)')].map((content, i) =>
    ({ id: String(i), role: 'assistant', content } as Message));
  const artifacts = extractArtifacts(messages);
  expect(artifacts[0]).toMatchObject({ title: 'Oscillation', code, kind: 'knowledge' });
  expect(artifacts[1]).toMatchObject({ groupKey: artifacts[0].groupKey, version: 2 });
  const quiz = '{"id":"q","title":"Quiz","questions":[{"id":"1","type":"mcq","prompt":"Two plus two?","options":["3","4"],"answer":1}]}';
  expect(parseKnowledgeFence('lm-quiz', quiz)).toEqual(parseKnowledgeFence('locallm-quiz', quiz));
  expect(parseKnowledgeFence('lm-quiz', quiz).ok).toBe(true);
  expect(parseKnowledgeFence('lm-visual', code)).toMatchObject({ ok: true, artifact: { source: code } });
  expect(parseKnowledgeFence('lm-visual', '1'.repeat(65537)).ok).toBe(false);
});

it('only starts a finished assistant visual, handles controls and terminates on unmount', async () => {
  const stop = vi.fn();
  const draws = vi.fn();
  const post = vi.fn();
  vi.stubGlobal('Worker', class {
    terminate = stop;
    onmessage!: (event: { data: FrameResult }) => void;
    postMessage(input: FrameInput) {
      post(input);
      this.onmessage({ data: { frame: {
        duration: 0, commands: [['fillRect',0,0,1,1]],
        sliders: [{ label: 'Amplitude', min: 0, max: 10, step: 1, value: input.values[0]?.[1] ?? 4 }],
        metrics: [{ label: 'Height', value: '10 m' }],
      } } });
    }
  });
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue({
    canvas: {}, scale() {}, fillRect: draws,
  } as unknown as CanvasRenderingContext2D);
  const view = render(<MarkdownView content={content} />);
  expect(post).not.toHaveBeenCalled();
  view.rerender(<MarkdownView content={content.slice(0, -3)} assistant streaming />);
  expect(await screen.findByText('Preparing interactive visual…')).toBeVisible();
  expect(post).not.toHaveBeenCalled();
  view.rerender(<MarkdownView content={content} assistant />);
  expect(await screen.findByRole('img', { name: 'Oscillation' })).toBeVisible();
  const slider = await screen.findByRole('slider', { name: 'Amplitude' });
  expect(draws).toHaveBeenCalledWith(0, 0, 1, 1);
  fireEvent.change(slider, { target: { value: '8' } });
  await waitFor(() => expect(post).toHaveBeenLastCalledWith(expect.objectContaining({ source: code, values: [['Amplitude', 8]] })));
  fireEvent.click(screen.getByRole('button', { name: 'Reset visual' }));
  await waitFor(() => expect(slider).toHaveValue('4'));
  view.unmount();
  expect(stop).toHaveBeenCalled();
});
