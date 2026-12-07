import { findBranchPullRequest, readPullRequest } from '../../core/pr/gh/gh.ts';
import type { RunGh } from '../../core/pr/gh/gh.ts';
import { describeStatus } from '../../core/pr/status.ts';
import { describeError } from '../output.ts';
import type { CliOutput } from '../output.ts';
import type { PrArgumentHandling } from './pr.ts';

const runPrStatus = (givenNumber: number | undefined, output: CliOutput, runGh: RunGh): number => {
  try {
    const number = givenNumber ?? findBranchPullRequest(runGh);
    const facts = readPullRequest(number, runGh);
    const report = describeStatus(facts);

    output.stdout(report.text);

    return report.isReady ? 0 : 1;
  } catch (error) {
    output.stderr(`fyr: pr status stopped: ${describeError(error)}\n`);

    return 2;
  }
};

export const runPrStatusCommand = (
  statusArguments: string[],
  output: CliOutput,
  runGh: RunGh,
  { parsePullRequestNumber, rejectArguments }: PrArgumentHandling,
): number => {
  const [number, extraArgument] = statusArguments;

  if (extraArgument !== undefined) {
    return rejectArguments(`unexpected argument '${extraArgument}' for pr status`);
  }

  if (number === undefined) {
    return runPrStatus(undefined, output, runGh);
  }

  const parsed = parsePullRequestNumber(number);

  if ('problem' in parsed) {
    return rejectArguments(parsed.problem);
  }

  return runPrStatus(parsed.number, output, runGh);
};
