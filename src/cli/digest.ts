import { findDigestProblem } from '../core/digest.ts';
import type { OptionGroup } from './options.ts';

export const makeDigestOption = (
  name: string,
  missingValue?: string,
): OptionGroup['oneOf'][number] => ({
  name,
  value: '<digest>',
  ...(missingValue === undefined ? {} : { missingValue }),
  check: (digest: string) => findDigestProblem(digest, `'${digest}'`),
});

// A run takes `--dry-run`, or `--sha256` with the digest that the dry run printed.
export const makeDigestChoice = (command: string, missingValue?: string): OptionGroup => ({
  oneOf: [{ name: '--dry-run' }, makeDigestOption('--sha256', missingValue)],
  missing: `${command} needs --dry-run or --sha256 <digest>`,
  conflict: () => `${command} takes --dry-run or --sha256, not both`,
});
