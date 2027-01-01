import { expect, it } from 'vitest';
import { above, below, stackOf } from './pullStack';

const pr = (number: number, headRefName: string, baseRefName: string, isCrossRepository = false) => ({ number, headRefName, baseRefName, isCrossRepository });
const one = pr(1, 'a', 'main'), two = pr(2, 'b', 'a'), three = pr(3, 'c', 'b'), side = pr(4, 'd', 'a'), alone = pr(5, 'x', 'main');

it('orders a stack from the bottom, wherever one looks from', () => {
  const all = [three, side, alone, one, two];
  for (const from of [one, two, three, side]) expect(stackOf(all, from).map(layer => [layer.item.number, layer.level])).toEqual([[1, 0], [4, 1], [2, 1], [3, 2]]);
  expect(stackOf(all, alone)).toEqual([]);
  expect([below(all, two)?.number, above(all, one).map(item => item.number)]).toEqual([1, [4, 2]]);
});

it('does not take a branch of a fork for the base of another pull request', () => {
  const fork = pr(6, 'main', 'develop', true);
  expect(below([fork, one], one)).toBeUndefined();
  expect(stackOf([fork, one], fork)).toEqual([]);
});

it('ends when branches point at each other', () => {
  const left = pr(7, 'l', 'r'), right = pr(8, 'r', 'l');
  expect(stackOf([left, right], left)).toHaveLength(2);
});
