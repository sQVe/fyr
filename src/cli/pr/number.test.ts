import { describe, expect, test } from 'vitest';

import { findPullRequestNumberProblem } from './number.ts';

describe('findPullRequestNumberProblem', () => {
  test.each(['1', '30', '2147483647'])('accepts %s', (text) => {
    expect(findPullRequestNumberProblem(text)).toBeUndefined();
  });

  test.each(['', '0', '01', '-1', '1.5', '1e3', ' 1', 'x'])('refuses %j as no number', (text) => {
    expect(findPullRequestNumberProblem(text)).toBe(`'${text}' is not a pull request number`);
  });

  test.each(['2147483648', '99999999999999999999'])('refuses %s as too large', (text) => {
    expect(findPullRequestNumberProblem(text)).toBe(
      `'${text}' is above the largest pull request number, 2147483647`,
    );
  });
});
