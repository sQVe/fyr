import { describe, expect, test } from 'vitest';

import { parseCommand } from './options.ts';
import type { CommandSpec } from './options.ts';

const checkDigits = (value: string) =>
  /^\d+$/u.test(value) ? undefined : `'${value}' is not a number`;

const spec: CommandSpec = {
  name: 'send',
  positionals: [{ name: '<pr>', missing: 'send needs a pull request', check: checkDigits }],
  options: [
    {
      name: '--to',
      value: '<branch>',
      missingValue: 'send --to needs a branch',
    },
    { name: '--limit', value: '<count>', check: checkDigits },
    {
      oneOf: [{ name: '--dry-run' }, { name: '--sha256', value: '<digest>', check: checkDigits }],
      conflict: (second) => `send cannot take ${second} too`,
    },
  ],
};

const listSpec: CommandSpec = {
  name: 'list',
  positionals: [
    { name: '<pr>', missing: 'list needs a pull request', isRepeated: true, check: checkDigits },
  ],
};

const requiredSpec: CommandSpec = {
  name: 'end',
  options: [
    { name: '--token', value: '<token>', missing: 'end needs --token <token>' },
    {
      oneOf: [{ name: '--yes' }, { name: '--no' }],
      missing: 'end needs --yes or --no',
      conflict: () => 'end takes --yes or --no, not both',
    },
  ],
};

describe('parseCommand', () => {
  test('returns the positionals, values and flags of a command line it accepts', () => {
    const parsed = parseCommand(spec, ['--to', '-main', '30', '--dry-run']);

    expect(parsed).toEqual({
      positionals: ['30'],
      values: new Map([['--to', '-main']]),
      flags: new Set(['--dry-run']),
    });
  });

  test.each([
    {
      case: 'an unknown option',
      commandArguments: ['30', '--force'],
      problem: "unknown option '--force' for send",
    },
    {
      case: 'a repeated option',
      commandArguments: ['30', '--dry-run', '--dry-run'],
      problem: '--dry-run was given twice',
    },
    {
      case: 'a value option at the end',
      commandArguments: ['30', '--limit'],
      problem: '--limit needs a value',
    },
    {
      case: 'a value that starts with --',
      commandArguments: ['30', '--to', '--dry-run'],
      problem: 'send --to needs a branch',
    },
    {
      case: 'an extra positional',
      commandArguments: ['30', '31'],
      problem: "unexpected argument '31' for send",
    },
    { case: 'a missing positional', commandArguments: [], problem: 'send needs a pull request' },
    {
      case: 'two members of an exclusive group',
      commandArguments: ['30', '--sha256', '1', '--dry-run'],
      problem: 'send cannot take --dry-run too',
    },
    {
      case: 'a positional that fails its check',
      commandArguments: ['thirty'],
      problem: "'thirty' is not a number",
    },
    {
      case: 'a value that fails its check',
      commandArguments: ['30', '--limit', 'all'],
      problem: "'all' is not a number",
    },
    {
      case: 'a group member whose value fails its check',
      commandArguments: ['30', '--sha256', 'abc'],
      problem: "'abc' is not a number",
    },
    {
      case: 'a bad value before a bad positional',
      commandArguments: ['thirty', '--limit', 'all'],
      problem: "'all' is not a number",
    },
  ])('reports $case', ({ commandArguments, problem }) => {
    const parsed = parseCommand(spec, commandArguments);

    expect(parsed).toEqual({ problem });
  });

  test.each([
    {
      case: 'a missing required option',
      commandArguments: ['--yes'],
      problem: 'end needs --token <token>',
    },
    {
      case: 'a missing required group',
      commandArguments: ['--token', 'x'],
      problem: 'end needs --yes or --no',
    },
  ])('reports $case', ({ commandArguments, problem }) => {
    const parsed = parseCommand(requiredSpec, commandArguments);

    expect(parsed).toEqual({ problem });
  });

  test('takes every word for a repeated positional', () => {
    const parsed = parseCommand(listSpec, ['30', '31', '32']);

    expect(parsed).toMatchObject({ positionals: ['30', '31', '32'] });
  });

  test.each([
    {
      case: 'a repeated positional that is not given',
      commandArguments: [],
      problem: 'list needs a pull request',
    },
    {
      case: 'a later word of a repeated positional that fails its check',
      commandArguments: ['30', 'x'],
      problem: "'x' is not a number",
    },
    {
      case: 'a word that looks like an option as a positional of a command without options',
      commandArguments: ['--all'],
      problem: "'--all' is not a number",
    },
  ])('reports $case', ({ commandArguments, problem }) => {
    const parsed = parseCommand(listSpec, commandArguments);

    expect(parsed).toEqual({ problem });
  });
});
