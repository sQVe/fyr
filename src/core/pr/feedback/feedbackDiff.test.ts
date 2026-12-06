import { describe, expect, test } from 'vitest';

import { diffLines } from './feedbackDiff.ts';

// A small generator with a fixed seed, so a failing case shows up again on the next run.
const makeRandom = (seed: number) => {
  let state = seed;

  return (limit: number): number => {
    state = (state * 1_103_515_245 + 12_345) % 2_147_483_648;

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

describe('diffLines', () => {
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

  test('marks no more lines than the two texts differ by', () => {
    const diff = diffLines('a\nb\nc\nd\ne', 'a\nc\nd\nx\ne');

    expect(diff).toEqual([' a', '-b', ' c', ' d', '+x', ' e']);
  });
});
