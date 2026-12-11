import { isAbsolute } from 'node:path';

import { Schema } from 'effect';

import { findDigestProblem } from '../digest.ts';

const commitPattern = /^[0-9a-f]{40}$/u;

// Publish hands each text to gh as a process argument, and the system cannot pass a NUL in one. A
// plan with it would fail at its send, after earlier writes landed. A lone surrogate has no UTF-8
// form, so the argument would carry U+FFFD in its place, and GitHub would get another text.
const argumentTextCheck = Schema.makeFilter((text: string) => {
  if (text.includes('\0')) {
    return 'holds a NUL character, which no gh argument can carry';
  }

  if (!text.isWellFormed()) {
    return 'holds a lone UTF-16 surrogate, which gh would send as U+FFFD';
  }

  return undefined;
});

export const argumentText = Schema.String.check(argumentTextCheck);

export const absolutePath = Schema.String.check(
  Schema.makeFilter((path: string) => (isAbsolute(path) ? undefined : 'is not an absolute path')),
);

export const digestOfField = (field: string): Schema.String =>
  Schema.String.check(Schema.makeFilter((sha256: string) => findDigestProblem(sha256, field)));

// A short SHA can name another commit once the repository grows, so a plan names the whole one.
export const fullCommit = Schema.String.check(
  Schema.makeFilter((sha: string) =>
    commitPattern.test(sha) ? undefined : 'is not a full commit SHA of 40 lowercase hex digits',
  ),
);
