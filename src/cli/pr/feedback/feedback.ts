import { readFeedback } from '../../../core/pr/feedback/feedback.ts';
import type { FeedbackEffects } from '../../../core/pr/feedback/feedback.ts';
import { describeError } from '../../output.ts';
import type { CliOutput } from '../../output.ts';
import type { CliEffects, ParsedNumber, PrArgumentHandling } from '../pr.ts';
import { runPrFeedbackPublishCommand } from './feedbackPublish.ts';

const runPrFeedback = (number: number, output: CliOutput, effects: FeedbackEffects): number => {
  try {
    const document = readFeedback(number, effects);

    output.stdout(`${JSON.stringify(document, null, 2)}\n`);

    return 0;
  } catch (error) {
    output.stderr(`fyr: pr feedback stopped: ${describeError(error)}\n`);

    return 2;
  }
};

// The document is the only output for now, so `--json` is required and a later output can become
// the default.
const parseFeedbackArguments = (
  feedbackArguments: string[],
  parsePullRequestNumber: PrArgumentHandling['parsePullRequestNumber'],
): ParsedNumber => {
  const others = feedbackArguments.filter((argument) => argument !== '--json');
  const [number, extraArgument] = others;
  const unknownOption = others.find((argument) => argument.startsWith('-'));

  if (unknownOption !== undefined) {
    return { problem: `unknown option '${unknownOption}' for pr feedback` };
  }

  if (number === undefined) {
    return { problem: 'pr feedback needs a pull request number' };
  }

  if (extraArgument !== undefined) {
    return { problem: `unexpected argument '${extraArgument}' for pr feedback` };
  }

  if (!feedbackArguments.includes('--json')) {
    return { problem: 'pr feedback needs --json' };
  }

  return parsePullRequestNumber(number);
};

export const runPrFeedbackCommand = (
  feedbackArguments: string[],
  output: CliOutput,
  effects: CliEffects,
  { parsePullRequestNumber, rejectArguments }: PrArgumentHandling,
): number => {
  const [command, ...publishArguments] = feedbackArguments;

  if (command === 'publish') {
    return runPrFeedbackPublishCommand(publishArguments, output, effects, rejectArguments);
  }

  const parsed = parseFeedbackArguments(feedbackArguments, parsePullRequestNumber);

  if ('problem' in parsed) {
    return rejectArguments(parsed.problem);
  }

  return runPrFeedback(parsed.number, output, {
    runGh: effects.runGh,
    makeLogFolder: effects.makeLogFolder,
    writeFile: (path, text) => {
      effects.files.writeFileSync(path, text);
    },
  });
};
