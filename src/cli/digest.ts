import { findDigestProblem } from '../core/digest.ts';
import type { OptionGroup } from './options.ts';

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
