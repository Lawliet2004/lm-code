import { expect, it, vi } from 'vitest';
import { indexMessages, messageRanges, textRanges } from './findRanges';

function dom(html: string) {
  const root = document.createElement('div');
  root.innerHTML = html;
  return root;
}
const texts = (ranges: Range[]) => ranges.map(range => range.toString());

it('finds text across inline marks but not across paragraphs', () => {
  const root = dom('<p>Run the <strong>build</strong> now</p><p>build</p><p>now</p>');
  expect(texts(textRanges(root, 'the BUILD now'))).toEqual(['the build now']);
  expect(texts(textRanges(root, 'build'))).toEqual(['build', 'build']);
  expect(textRanges(root, 'build now')).toHaveLength(1);
});

it('leaves out controls, hidden text and private reasoning', () => {
  const root = dom('<p>copy</p><button>copy</button><time>copy</time><span aria-hidden="true">copy</span><div class="reasoning-activity">copy</div>');
  expect(textRanges(root, 'copy')).toHaveLength(1);
  expect(textRanges(root, '  ')).toHaveLength(0);
});

it('keeps offsets right when lower case is longer than the original', () => {
  expect(texts(textRanges(dom('<p>İİ target</p>'), 'target'))).toEqual(['target']);
});

it('covers the progress notes of a reply in reading order', () => {
  const root = dom('<article data-message-id="m-round-3">fix one</article><article data-message-id="other">fix</article><article data-message-id="m">fix two</article>');
  const read = vi.spyOn(root, 'querySelectorAll');
  const index = indexMessages(root);
  expect(messageRanges(index, 'm', 'fix').map(range => range.startContainer.textContent)).toEqual(['fix one', 'fix two']);
  expect(messageRanges(index, 'other', 'fix')).toHaveLength(1);
  expect(messageRanges(index, 'not rendered', 'fix')).toEqual([]);
  expect(read).toHaveBeenCalledOnce();
});
