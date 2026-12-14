import { it } from '@effect/vitest';
import { Effect } from 'effect';
import { describe, expect } from 'vitest';

import {
  commitAt,
  findReviewFolder,
  inReviewRepository,
  linearHistory,
  nextName,
  outsideCommit,
  wholeRangeName,
  writeReport,
} from '../../../tests/reviewRepository.ts';
import { Git } from '../git.ts';
import { findMergeRefusal } from './merge.ts';
import type { ReviewRecord } from './record.ts';
import { writeRecord } from './store.ts';

const range = { base: commitAt(1), head: commitAt(5) };

// A whole-range round of commits 1 to 3, and the round that follows it up to commit 5.
const firstRound: ReviewRecord = {
  report: wholeRangeName,
  base: commitAt(1),
  head: commitAt(3),
  from: commitAt(1),
  previous: null,
  status: 'complete',
  clean: true,
  independent: true,
  findings: [],
  verdicts: {},
};

const nextRound: ReviewRecord = {
  ...firstRound,
  report: nextName,
  head: commitAt(5),
  from: commitAt(3),
  previous: wholeRangeName,
};

const repeatName = `${commitAt(1)}..${commitAt(5)}-2.md`;

const secondFirstName = `${commitAt(1)}..${commitAt(3)}-2.md`;

const thirdName = `${commitAt(1)}..${commitAt(5)}-3.md`;

// A second round at commit 5 that reads the whole range.
const wholeRound: ReviewRecord = {
  ...firstRound,
  report: repeatName,
  head: commitAt(5),
};

const writeRounds = (commonFolder: string, rounds: readonly ReviewRecord[]) =>
  Effect.forEach(rounds, (round) =>
    writeReport(commonFolder, round.report).pipe(
      Effect.andThen(writeRecord(findReviewFolder(commonFolder), round)),
    ),
  );

const listRange = (revisions: string): string => {
  const [from = '', to = ''] = revisions.split('..');
  const { commits } = linearHistory;
  const listed = commits.slice(commits.indexOf(from) + 1, commits.indexOf(to) + 1);

  return listed.map((commit) => `${commit}\n`).join('');
};

const treeSuffix = '^{tree}';

// The reads of a rebase comparison. The linear history has no merge. Every commit has its own
// message and tree, so no commit is the replay of another.
const answerRebaseRead = (gitArguments: readonly string[]): string | undefined => {
  const [command] = gitArguments;
  const last = gitArguments.at(-1) ?? '';

  if (command === 'show' || command === 'merge-tree') {
    return last;
  }

  if (command === 'rev-parse' && last.endsWith(treeSuffix)) {
    return last.slice(0, -treeSuffix.length);
  }

  if (command !== 'rev-list') {
    return undefined;
  }

  return gitArguments.includes('--merges') ? '' : listRange(last);
};

// The fake history has no replacement, so the option that turns them off changes nothing.
const answerMergeGit = Effect.updateService(Git, (git) => ({
  run: (gitArguments, environment) => {
    const call = gitArguments.filter((argument) => argument !== '--no-replace-objects');
    const answer = answerRebaseRead(call);

    return answer === undefined ? git.run(call, environment) : Effect.succeed(answer);
  },
}));

const checkRounds = (rounds: readonly ReviewRecord[], checked = range) =>
  inReviewRepository(linearHistory, (commonFolder) => {
    const check = findMergeRefusal(checked).pipe(answerMergeGit);

    return writeRounds(commonFolder, rounds).pipe(Effect.andThen(check));
  });

const uncovered = `no clean, complete, independent review record covers ${range.base}..${range.head}`;

const broken = `the chain of "${nextName}" does not reach a first round`;

const unusable = `the round "${wholeRangeName}" is incomplete, not clean or not independent`;

const otherBase = `the first round "${wholeRangeName}" starts at ${commitAt(2)}, not at ${commitAt(1)}`;

const unreviewedCases: readonly {
  case: string;
  rounds: readonly ReviewRecord[];
  message: string;
}[] = [
  { case: 'the clone has no review folder', rounds: [], message: uncovered },
  {
    case: 'the only round at the head is incomplete',
    rounds: [{ ...nextRound, status: 'incomplete' }],
    message: uncovered,
  },
  {
    case: 'the only round covering the range lost independence',
    rounds: [{ ...wholeRound, independent: false }],
    message: uncovered,
  },
  { case: 'a round before the head is missing', rounds: [nextRound], message: broken },
  {
    case: 'a whole-range round names a previous round that is missing',
    rounds: [{ ...nextRound, from: commitAt(1) }],
    message: broken,
  },
  {
    case: 'an earlier round is incomplete',
    rounds: [{ ...firstRound, status: 'incomplete' }, nextRound],
    message: unusable,
  },
  {
    case: 'an earlier round is not clean',
    rounds: [{ ...firstRound, clean: false }, nextRound],
    message: unusable,
  },
  {
    case: 'an earlier round lost independence',
    rounds: [{ ...firstRound, independent: false }, nextRound],
    message: unusable,
  },
  {
    case: 'the first round does not read from its base',
    rounds: [{ ...nextRound, previous: null }],
    message: `the first round "${nextName}" does not read from its base`,
  },
  {
    case: 'the first round starts at another base',
    rounds: [{ ...firstRound, base: commitAt(2), from: commitAt(2) }, nextRound],
    message: otherBase,
  },
  { case: 'the only round ends before the head', rounds: [firstRound], message: uncovered },
  {
    case: 'three chains to the head are broken',
    rounds: [
      nextRound,
      { ...nextRound, report: repeatName, previous: null },
      { ...nextRound, report: thirdName, previous: null },
    ],
    message: `the first round "${thirdName}" does not read from its base`,
  },
  {
    case: 'a broken chain holds a blocked finding',
    rounds: [{ ...nextRound, findings: ['1'], verdicts: { '1': { verdict: 'blocked' } } }],
    message: broken,
  },
];

const findingCases: readonly {
  case: string;
  tag: string;
  verdicts: ReviewRecord['verdicts'];
}[] = [
  {
    case: 'a finding of an earlier round without a verdict',
    tag: 'untriaged-finding',
    verdicts: {},
  },
  {
    case: 'a blocked finding',
    tag: 'blocked-finding',
    verdicts: { '1': { verdict: 'blocked' } },
  },
  {
    case: 'a finding fixed in a commit that the head does not hold',
    tag: 'untriaged-finding',
    verdicts: { '1': { verdict: 'fixed', commit: outsideCommit } },
  },
  {
    case: 'a finding fixed in a commit that the local repository lacks',
    tag: 'untriaged-finding',
    verdicts: { '1': { verdict: 'fixed', commit: 'f'.repeat(40) } },
  },
];

describe('findMergeRefusal', () => {
  it.effect.each(unreviewedCases)(
    'refuses the head as unreviewed when $case',
    ({ rounds, message }) =>
      Effect.gen(function* () {
        const refusal = yield* checkRounds(rounds);

        expect(refusal).toEqual({ tag: 'unreviewed-head', message });
      }),
  );

  it.effect.each([
    { case: 'merge base', checked: { base: 'f'.repeat(40), head: commitAt(5) } },
    { case: 'head', checked: { base: commitAt(1), head: 'f'.repeat(40) } },
  ])('refuses as unreviewed a $case that the local repository lacks', ({ checked }) =>
    Effect.gen(function* () {
      const refusal = yield* checkRounds([firstRound, nextRound], checked);

      expect(refusal).toEqual({
        tag: 'unreviewed-head',
        message: `the commit ${'f'.repeat(40)} is not in the local repository`,
      });
    }),
  );

  it.effect.each(findingCases)('refuses $case as $tag', ({ tag, verdicts }) =>
    Effect.gen(function* () {
      const refusal = yield* checkRounds([{ ...firstRound, findings: ['1'], verdicts }, nextRound]);

      expect(refusal?.tag).toBe(tag);
    }),
  );

  it.effect('accepts a chain whose every finding is fixed, left or incorrect', () =>
    Effect.gen(function* () {
      const refusal = yield* checkRounds([
        { ...firstRound, findings: ['1', '2', 'constructor'] },
        {
          ...nextRound,
          verdicts: {
            '1': { verdict: 'fixed', commit: commitAt(4) },
            '2': { verdict: 'not-worth-changing' },
            // A finding ID can be the name of an object property.
            constructor: { verdict: 'incorrect' as const },
          },
        },
      ]);

      expect(refusal).toBeUndefined();
    }),
  );

  it.effect('counts a finding named like an object property as untriaged without a verdict', () =>
    Effect.gen(function* () {
      const refusal = yield* checkRounds([{ ...firstRound, findings: ['constructor'] }, nextRound]);

      expect(refusal).toEqual({
        tag: 'untriaged-finding',
        message: 'finding "constructor" has no triage verdict',
      });
    }),
  );

  it.effect('passes a finding that a later round marks fixed after an earlier one blocked it', () =>
    Effect.gen(function* () {
      const refusal = yield* checkRounds([
        { ...firstRound, findings: ['1'], verdicts: { '1': { verdict: 'blocked' } } },
        { ...nextRound, verdicts: { '1': { verdict: 'fixed', commit: commitAt(4) } } },
      ]);

      expect(refusal).toBeUndefined();
    }),
  );

  it.effect(
    'refuses a finding that a later round blocks after an earlier one marked it fixed',
    () =>
      Effect.gen(function* () {
        const refusal = yield* checkRounds([
          {
            ...firstRound,
            findings: ['1'],
            verdicts: { '1': { verdict: 'fixed', commit: commitAt(2) } },
          },
          { ...nextRound, verdicts: { '1': { verdict: 'blocked' } } },
        ]);

        expect(refusal?.tag).toBe('blocked-finding');
      }),
  );

  it.effect('accepts a chain of three rounds', () =>
    Effect.gen(function* () {
      const startName = `${commitAt(1)}..${commitAt(2)}.md`;

      const refusal = yield* checkRounds([
        { ...firstRound, report: startName, head: commitAt(2) },
        { ...firstRound, from: commitAt(2), previous: startName },
        nextRound,
      ]);

      expect(refusal).toBeUndefined();
    }),
  );

  it.effect('names the fix commit that the head does not hold', () =>
    Effect.gen(function* () {
      const verdicts = { '1': { verdict: 'fixed' as const, commit: outsideCommit } };
      const refusal = yield* checkRounds([{ ...firstRound, findings: ['1'], verdicts }, nextRound]);

      expect(refusal?.message).toBe(
        `finding "1" was fixed in ${outsideCommit}, which ${commitAt(5)} does not hold`,
      );
    }),
  );

  it.effect('checks the chain of the latest repeat of the round at the head', () =>
    Effect.gen(function* () {
      const refusal = yield* checkRounds([
        firstRound,
        nextRound,
        { ...nextRound, report: repeatName, findings: ['1'] },
      ]);

      expect(refusal?.tag).toBe('untriaged-finding');
    }),
  );

  it.effect('refuses a blocked finding of an earlier round at the head that a repeat passes', () =>
    Effect.gen(function* () {
      const refusal = yield* checkRounds([
        firstRound,
        { ...nextRound, findings: ['1'], verdicts: { '1': { verdict: 'blocked' } } },
        { ...nextRound, report: repeatName },
      ]);

      expect(refusal).toEqual({ tag: 'blocked-finding', message: 'finding "1" is blocked' });
    }),
  );

  it.effect('refuses a blocked finding of a second round that no later round continues', () =>
    Effect.gen(function* () {
      const refusal = yield* checkRounds([
        firstRound,
        nextRound,
        {
          ...firstRound,
          report: secondFirstName,
          findings: ['1'],
          verdicts: { '1': { verdict: 'blocked' } },
        },
      ]);

      expect(refusal).toEqual({ tag: 'blocked-finding', message: 'finding "1" is blocked' });
    }),
  );

  it.effect('refuses a blocked finding of a second round that lost independence', () =>
    Effect.gen(function* () {
      const refusal = yield* checkRounds([
        firstRound,
        nextRound,
        {
          ...firstRound,
          report: secondFirstName,
          independent: false,
          findings: ['1'],
          verdicts: { '1': { verdict: 'blocked' } },
        },
      ]);

      expect(refusal).toEqual({ tag: 'blocked-finding', message: 'finding "1" is blocked' });
    }),
  );

  it.effect('keeps a blocked finding that only a round that lost independence settles', () =>
    Effect.gen(function* () {
      const refusal = yield* checkRounds([
        { ...firstRound, findings: ['1'], verdicts: { '1': { verdict: 'blocked' } } },
        { ...nextRound, independent: false, verdicts: { '1': { verdict: 'incorrect' } } },
        wholeRound,
      ]);

      expect(refusal).toEqual({ tag: 'blocked-finding', message: 'finding "1" is blocked' });
    }),
  );

  it.effect('refuses a blocked finding of a round that names itself as its previous round', () =>
    Effect.gen(function* () {
      const refusal = yield* checkRounds([
        {
          ...firstRound,
          previous: wholeRangeName,
          findings: ['1'],
          verdicts: { '1': { verdict: 'blocked' } },
        },
        wholeRound,
      ]);

      expect(refusal).toEqual({ tag: 'blocked-finding', message: 'finding "1" is blocked' });
    }),
  );

  it.effect('ignores a blocked finding of a round of another base', () =>
    Effect.gen(function* () {
      const refusal = yield* checkRounds([
        {
          ...firstRound,
          report: `${commitAt(2)}..${commitAt(3)}.md`,
          base: commitAt(2),
          from: commitAt(2),
          findings: ['1'],
          verdicts: { '1': { verdict: 'blocked' } },
        },
        wholeRound,
      ]);

      expect(refusal).toBeUndefined();
    }),
  );

  it.effect('accepts one sound chain beside a chain that holds an unclean round', () =>
    Effect.gen(function* () {
      const refusal = yield* checkRounds([{ ...firstRound, clean: false }, nextRound, wholeRound]);

      expect(refusal).toBeUndefined();
    }),
  );

  it.effect('refuses a blocked finding of a broken chain beside a sound one', () =>
    Effect.gen(function* () {
      const refusal = yield* checkRounds([
        {
          ...firstRound,
          clean: false,
          findings: ['1'],
          verdicts: { '1': { verdict: 'blocked' } },
        },
        nextRound,
        wholeRound,
      ]);

      expect(refusal).toEqual({ tag: 'blocked-finding', message: 'finding "1" is blocked' });
    }),
  );
});
