import { beforeEach, expect, it, vi } from 'vitest';
import { forget, forgetAll, remember, suggestions, visited } from './browserHistory';
import { describeElements, type PickedElement } from './pickedElement';
import { MAX_QUOTE_CHARS } from './quotes';

const button: PickedElement = { tag: 'button', name: 'button.primary', selector: '.cart button.primary', text: 'Pay now', role: '', label: '', source: '/src/Checkout.tsx:41', html: '<button class="primary">Pay now</button>', components: ['CheckoutButton', 'Cart'], styles: { color: 'rgb(255, 255, 255)' }, box: { x: 812, y: 440, width: 120, height: 36 }, view: { x: 0, y: 0, width: 1200, height: 800 } };

it('tells where an element comes from, and what it looks like', () => {
  expect(describeElements([button], 'http://localhost:5173/cart?token=abc#top').split('\n')).toEqual([
    'button.primary on http://localhost:5173/cart', 'Component: CheckoutButton, inside Cart', 'Written in: /src/Checkout.tsx:41', 'Selector: .cart button.primary', 'Text: Pay now',
    'Place: 120 × 36 px at 812, 440 in a page of 1200 × 800', 'Look: color: rgb(255, 255, 255)', 'HTML: <button class="primary">Pay now</button>',
  ]);
  const many = describeElements(Array.from({ length: 5 }, () => ({ ...button, html: 'x'.repeat(5000) })), 'http://localhost/');
  expect(many.length).toBeLessThanOrEqual(MAX_QUOTE_CHARS);
  expect(many.match(/HTML: x+…/g)).toHaveLength(5);
});

beforeEach(() => { localStorage.clear(); vi.useRealTimers(); });
it('remembers pages without what signs somebody in', () => {
  remember('https://example.com/reset?token=abc#x', 'Reset');
  remember('file:///home/me/a.html', 'A');
  remember('https://user:pw@example.com/docs?page=2', 'Docs');
  expect(visited().map(entry => entry.url)).toEqual(['https://example.com/docs?page=2', 'https://example.com/reset']);
  forget('https://example.com/reset');
  expect(visited()).toHaveLength(1);
  forgetAll();
  expect(visited()).toEqual([]);
});
it('puts pages first whose address begins with what was typed', () => {
  vi.useFakeTimers({ now: 1_800_000_000_000 });
  remember('https://docs.rs/tokio', 'tokio, with example code');
  remember('https://www.example.com/', 'Example');
  remember('http://localhost:5173/', 'Shop');
  vi.advanceTimersByTime(60_000);
  remember('https://docs.rs/tokio');
  expect(suggestions('exam').map(entry => entry.title)).toEqual(['Example', 'tokio, with example code']);
  expect(suggestions('https://www.exam')[0].title).toBe('Example');
  expect(suggestions('docs tokio')).toMatchObject([{ count: 2, title: 'tokio, with example code' }]);
  expect(suggestions('nothing here')).toEqual([]);
  expect(suggestions('', 2)).toHaveLength(2);
});
