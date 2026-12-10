import { findDigestProblem } from '../core/digest.ts';
import type { OptionGroup } from './options.ts';

// Without a digest the run is a dry run.
type DigestChoice = { digest: string | undefined } | { problem: string };

// A run takes `--dry-run`, or `--sha256` with the digest that the dry run printed.
export const makeDigestChoice = (command: string, missingValue?: string): OptionGroup => ({
  oneOf: [
    { name: '--dry-run' },
    {
      name: '--sha256',
      value: '<digest>',
      ...(missingValue === undefined ? {} : { missingValue }),
      check: (digest) => findDigestProblem(digest, `'${digest}'`),
    },
  ],
  missing: `${command} needs --dry-run or --sha256 <digest>`,
  conflict: () => `${command} takes --dry-run or --sha256, not both`,
});

export const parseDigestChoice = (
  command: string,
  isDryRun: boolean,
  digest: string | undefined,
): DigestChoice => {
  if (isDryRun && digest !== undefined) {
    return { problem: `${command} takes --dry-run or --sha256, not both` };
  }

  if (!isDryRun && digest === undefined) {
    return { problem: `${command} needs --dry-run or --sha256 <digest>` };
  }

  const problem = digest === undefined ? undefined : findDigestProblem(digest, `'${digest}'`);

  return problem === undefined ? { digest } : { problem };
};
