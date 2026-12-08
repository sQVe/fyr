import { findDigestProblem } from '../core/digest.ts';

// Without a digest the run is a dry run.
type DigestChoice = { digest: string | undefined } | { problem: string };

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
