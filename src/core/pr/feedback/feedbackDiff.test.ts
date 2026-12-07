import { describe, expect, test } from 'vitest';

import { diffLines } from './feedbackDiff.ts';

// A small generator with a fixed seed, so a failing case shows up again on the next run. Each
// product stays below 2 ** 53, so no step loses digits.
const makeRandom = (seed: number) => {
  let state = seed;

  return (limit: number): number => {
    state = (state * 48_271) % 2_147_483_647;

    return state % limit;
  };
};

const makeText = (random: (limit: number) => number): string =>
  Array.from({ length: random(7) }, () => ['a', 'b', 'c', ''][random(4)]).join('\n');

const keep = (diff: string[], dropped: string): string =>
  diff
    .filter((line) => !line.startsWith(dropped))
    .map((line) => line.slice(1))
    .join('\n');

// The number of lines that two texts share in order, found by trying every choice.
const countShared = (before: string[], after: string[]): number => {
  const [first, ...rest] = before;

  if (first === undefined) {
    return 0;
  }

  const position = after.indexOf(first);
  const withoutFirst = countShared(rest, after);

  if (position === -1) {
    return withoutFirst;
  }

  return Math.max(withoutFirst, 1 + countShared(rest, after.slice(position + 1)));
};

describe('diffLines', () => {
  test('keeps shared lines in an uneven large diff', () => {
    const removed = Array.from({ length: 65_535 }, (_, index) => `old line ${index}`);
    const before = ['first shared line', ...removed, 'last shared line'].join('\n');
    const after = 'new line\nfirst shared line\nlast shared line';
    const removals = removed.map((line) => `-${line}`);

    expect(diffLines(before, after)).toEqual([
      '+new line',
      ' first shared line',
      ...removals,
      ' last shared line',
    ]);
  });

  test('keeps shared lines at the body diff limit', () => {
    const shared = Array.from({ length: 999 }, () => 'shared line').join('\n');

    const diff = diffLines(`old\n${shared}`, `new\n${shared}`);
    const kept = diff.filter((line) => line === ' shared line');

    expect(kept).toHaveLength(999);
  });

  test('shows a large body diff as a whole removal and addition', () => {
    const shared = Array.from({ length: 1_200 }, () => 'shared line');
    const before = ['old', ...shared];
    const after = ['new', ...shared];

    const diff = diffLines(before.join('\n'), after.join('\n'));
    const removed = before.map((line) => `-${line}`);
    const added = after.map((line) => `+${line}`);

    expect(diff.slice(0, removed.length)).toEqual(removed);
    expect(diff.slice(removed.length)).toEqual(added);
  });

  test('marks a changed line as removed and added, and keeps the lines around it', () => {
    const diff = diffLines(
      'Adds the read.\n\nCloses #1.',
      'Adds the read and the publish.\n\nCloses #1.',
    );

    expect(diff).toEqual([
      '-Adds the read.',
      '+Adds the read and the publish.',
      ' ',
      ' Closes #1.',
    ]);
  });

  test('marks every line of an added paragraph', () => {
    expect(diffLines('one', 'one\n\ntwo')).toEqual([' one', '+', '+two']);
  });

  test('marks every line of a removed paragraph', () => {
    expect(diffLines('one\ntwo\nthree', 'three')).toEqual(['-one', '-two', ' three']);
  });

  test('keeps every line of a text that did not change', () => {
    expect(diffLines('one\ntwo', 'one\ntwo')).toEqual([' one', ' two']);
  });

  test('keeps a line that both texts share between two changes', () => {
    expect(diffLines('a\nshared\nb', 'c\nshared\nd')).toEqual(['-a', '+c', ' shared', '-b', '+d']);
  });

  test('holds both texts in full, whatever they are', () => {
    const random = makeRandom(7);

    for (let round = 0; round < 500; round += 1) {
      const from = makeText(random);
      const to = makeText(random);
      const diff = diffLines(from, to);

      expect({ from: keep(diff, '+'), to: keep(diff, '-') }).toEqual({ from, to });
    }
  });

  test('keeps as many lines as the two texts share, whatever they are', () => {
    const random = makeRandom(11);

    for (let round = 0; round < 500; round += 1) {
      const from = makeText(random);
      const to = makeText(random);
      const kept = diffLines(from, to).filter((line) => line.startsWith(' '));

      expect({ from, to, kept: kept.length }).toEqual({
        from,
        to,
        kept: countShared(from.split('\n'), to.split('\n')),
      });
    }
  });

  test('adds a line before it removes one when that keeps more lines', () => {
    expect(diffLines('b\na', 'a\nb\na')).toEqual(['+a', ' b', ' a']);
  });

  test('marks no more lines than the two texts differ by', () => {
    const diff = diffLines('a\nb\nc\nd\ne', 'a\nc\nd\nx\ne');

    expect(diff).toEqual([' a', '-b', ' c', ' d', '+x', ' e']);
  });
});
