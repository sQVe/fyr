import { Effect, Result } from 'effect';

import { Gh, GhCommandError, hasGhExitStatus, httpStatusesOf } from '../gh/gh.ts';

// 0.3.0 pushes atomically and stops replaying commits of a merged parent.
const minimumVersion = '0.3.0'.split('.').map(Number);

const installStep = 'run `gh extension install --force github/gh-stack`';

const versionPattern = /^gh stack version (\d+)\.(\d+)\.(\d+)$/u;

const isBelowMinimum = (version: number[]): boolean => {
  for (const [index, minimum] of minimumVersion.entries()) {
    const part = version[index] ?? 0;

    if (part !== minimum) {
      return part < minimum;
    }
  }

  return false;
};

// gh prints this when no extension adds the `stack` command.
const isMissingCommand = (error: GhCommandError): boolean =>
  /unknown command "stack"/u.test(error.message);

const notFound = 404;

// gh-stack answers 404 when the repository has stacked pull requests turned off.
const isNotFound = (error: GhCommandError): boolean => httpStatusesOf(error).includes(notFound);

// Only a refusal that `isRefusal` accepts is an answer. Any other error is a failed call.
const runRefusable = Effect.fn('runRefusable')(function* (
  ghArguments: readonly string[],
  isRefusal: (error: GhCommandError) => boolean,
  failure: string,
): Effect.fn.Return<{ output: string } | { refusal: string }, GhCommandError, Gh> {
  const gh = yield* Gh;
  const answer = yield* Effect.result(gh.run(ghArguments));

  if (Result.isSuccess(answer)) {
    return { output: answer.success };
  }

  const error = answer.failure;

  if (hasGhExitStatus(error) && isRefusal(error)) {
    return { refusal: error.message };
  }

  return yield* new GhCommandError({
    message: `${failure}: ${error.message}`,
    exitStatus: error.exitStatus,
    ...(error.isToolMissing === true ? { isToolMissing: true } : {}),
  });
});

const checkVersion = Effect.fn('checkVersion')(function* (): Effect.fn.Return<
  string | undefined,
  GhCommandError,
  Gh
> {
  const answer = yield* runRefusable(
    ['stack', '--version'],
    isMissingCommand,
    'gh stack --version failed',
  );

  if ('refusal' in answer) {
    return `gh-stack is not installed; ${installStep}`;
  }

  const match = versionPattern.exec(answer.output.trim());

  // A version that is not a release, such as `dev` from a source build, passes.
  if (match === null) {
    return undefined;
  }

  const version = match.slice(1).map(Number);

  if (isBelowMinimum(version)) {
    return `gh-stack ${version.join('.')} is older than ${minimumVersion.join('.')}; ${installStep}`;
  }

  return undefined;
});

const checkStacksApi = Effect.fn('checkStacksApi')(function* (): Effect.fn.Return<
  string | undefined,
  GhCommandError,
  Gh
> {
  const answer = yield* runRefusable(
    ['api', 'repos/{owner}/{repo}/stacks?per_page=1'],
    isNotFound,
    'the Stacks API call failed',
  );

  if ('refusal' in answer) {
    return (
      'the repository has stacked pull requests turned off, as the Stacks API answers 404; turn ' +
      "them on in the repository's settings"
    );
  }

  return undefined;
});

export const checkStackTools: Effect.Effect<string | undefined, GhCommandError, Gh> = Effect.gen(
  function* () {
    const versionProblem = yield* checkVersion();

    if (versionProblem !== undefined) {
      return versionProblem;
    }

    return yield* checkStacksApi();
  },
);
