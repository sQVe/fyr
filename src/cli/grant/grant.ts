import { Console, Effect, PlatformError } from 'effect';
import type { FileSystem } from 'effect';
import type { SecureRandom } from 'effect/crypto';

import type { Git } from '../../core/git.ts';
import {
  describeExpiry,
  endGrant,
  isGrantKind,
  isGrantSource,
  listActiveGrants,
  previewGrantStart,
  startGrant,
} from '../../core/grant/grant.ts';
import type {
  EndResult,
  Grant,
  GrantBranchError,
  GrantDigestError,
  GrantFileError,
  GrantKind,
  GrantLockError,
  ReadError,
  StartInput,
  StartRefusal,
  StartResult,
  StoreError,
} from '../../core/grant/grant.ts';
import type { Lock } from '../../core/lock.ts';
import type { Gh } from '../../core/pr/gh/gh.ts';
import { parseDigestChoice } from '../digest.ts';
import { parseOptions } from '../options.ts';
import { describeError, findStopExitCode, reportArgumentProblem } from '../output.ts';

type StoreServices = Git | FileSystem.FileSystem;

type LockedServices = StoreServices | Lock;

type GrantServices = Gh | LockedServices | SecureRandom.SecureRandom;

// `digest` names the planned record that a dry run printed. Without it the run is a dry run.
interface StartRequest {
  input: StartInput;
  digest: string | undefined;
}

type Parsed<Value> = Value | { problem: string };

const startValueOptions = ['--branch', '--task', '--words', '--source', '--sha256'];

// The message when a required option is missing or blank.
const requiredStartOptions = new Map([
  ['--branch', 'grant start needs --branch <branch>'],
  ['--task', 'grant start needs --task <text>'],
  ['--words', 'grant start needs --words <text>, the words of the owner'],
  ['--source', 'grant start needs --source <owner|schedule>'],
]);

const findMissingOption = (
  values: Map<string, string>,
  required: Map<string, string>,
): string | undefined => {
  for (const [option, problem] of required) {
    const value = values.get(option);

    if (value === undefined || value.trim() === '') {
      return problem;
    }
  }

  return undefined;
};

const parseKind = (positionals: string[]): Parsed<GrantKind> => {
  const [kind, extraArgument] = positionals;

  if (kind === undefined) {
    return { problem: 'grant start needs a kind: full-stop or full-send' };
  }

  if (extraArgument !== undefined) {
    return { problem: `unexpected argument '${extraArgument}' for grant start` };
  }

  if (!isGrantKind(kind)) {
    return { problem: `'${kind}' is not a grant kind; use full-stop or full-send` };
  }

  return kind;
};

const parseStartArguments = (startArguments: string[]): Parsed<StartRequest> => {
  const names = { values: startValueOptions, flags: ['--dry-run'] };
  const parsed = parseOptions(startArguments, names, 'grant start');

  if ('problem' in parsed) {
    return parsed;
  }

  const kind = parseKind(parsed.positionals);

  if (typeof kind === 'object') {
    return kind;
  }

  const missingOption = findMissingOption(parsed.values, requiredStartOptions);

  if (missingOption !== undefined) {
    return { problem: missingOption };
  }

  const source = parsed.values.get('--source') ?? '';

  if (!isGrantSource(source)) {
    return { problem: `'${source}' is not a grant source; use owner or schedule` };
  }

  const isDryRun = parsed.flags.has('--dry-run');
  const digestChoice = parseDigestChoice('grant start', isDryRun, parsed.values.get('--sha256'));

  if ('problem' in digestChoice) {
    return digestChoice;
  }

  const input = {
    kind,
    branch: parsed.values.get('--branch') ?? '',
    task: parsed.values.get('--task') ?? '',
    words: parsed.values.get('--words') ?? '',
    source,
  };

  return { input, digest: digestChoice.digest };
};

// A platform failure reads as the system's message, as `pr wait` and `pr feedback publish` print it.
const describeStop = (error: { readonly message: string }): string =>
  PlatformError.isPlatformError(error) ? describeError(error) : error.message;

const reportStop =
  (command: string) =>
  (error: { readonly message: string }): Effect.Effect<number> =>
    Console.error(`fyr: grant ${command} stopped: ${describeStop(error)}`).pipe(
      Effect.as(findStopExitCode(error)),
    );

// Each failure that reaches here leaves the call to fix or the command unable to run.
const catchStops =
  (command: string) =>
  <Value, Services>(
    effect: Effect.Effect<Value, { readonly message: string }, Services>,
  ): Effect.Effect<Value | number, never, Services> =>
    effect.pipe(
      Effect.catch(reportStop(command)),
      Effect.catchDefect((defect) => reportStop(command)({ message: describeError(defect) })),
    );

const reportRefusals = Effect.fn('reportRefusals')(function* (
  refusals: readonly { message: string }[],
  tag: string,
): Effect.fn.Return<number> {
  for (const { message } of refusals) {
    yield* Console.log(`Refused: ${message}`);
  }

  yield* Console.log(`Result: ${tag}`);

  return 1;
});

const firstTag = ([first]: StartRefusal[]): string | undefined => first?.tag;

const runDryRun = Effect.fn('runDryRun')(function* (
  input: StartInput,
): Effect.fn.Return<number, ReadError | GrantBranchError, Gh | StoreServices> {
  const preview = yield* previewGrantStart(input);
  const tag = firstTag(preview.refusals);

  yield* Console.log(preview.text);
  yield* Console.log(`Digest: ${preview.digest}`);

  if (tag !== undefined) {
    return yield* reportRefusals(preview.refusals, tag);
  }

  yield* Console.log('Result: dry-run');

  return 0;
});

const printStartResult = Effect.fn('printStartResult')(function* (
  result: StartResult,
): Effect.fn.Return<number> {
  if (result.outcome === 'refused') {
    return yield* reportRefusals(result.refusals, result.refusals[0].tag);
  }

  yield* Console.log(`Started: ${result.grant.startedAt}`);
  yield* Console.log(`Expires: ${result.expiresAt}`);
  yield* Console.log(`Token: ${result.grant.token}`);
  yield* Console.log('Result: started');

  return 0;
});

// The step is done when the lock stays, so the problem goes to stderr and the exit code stands.
const reportReleaseProblem = (
  command: string,
  branch: string,
  problem: PlatformError.PlatformError | undefined,
): Effect.Effect<void> =>
  problem === undefined
    ? Effect.void
    : Console.error(
        `fyr: grant ${command}: the lock of the grant of ${branch} stays until this process ends: ` +
          describeError(problem),
      );

const runStart = Effect.fn('runStart')(function* (
  input: StartInput,
  digest: string,
): Effect.fn.Return<
  number,
  ReadError | GrantBranchError | GrantDigestError | GrantLockError,
  GrantServices
> {
  const { value, releaseProblem } = yield* startGrant(input, digest);
  const exitCode = yield* printStartResult(value);

  yield* reportReleaseProblem('start', input.branch, releaseProblem);

  return exitCode;
});

const describeGrantLine = (grant: Grant): string =>
  `Grant: ${grant.kind} ${grant.branch} repository=${grant.repository} source=${grant.source} ` +
  `started=${grant.startedAt} expires=${describeExpiry(grant)}`;

// The token stays out, so that a later session cannot read it and end or use a grant it did not
// start.
const describeGrantDocument = (grant: Grant) => {
  const { kind, branch, repository, task, words, source, startedAt } = grant;
  const expiresAt = describeExpiry(grant);

  return { kind, branch, repository, task, words, source, startedAt, expiresAt };
};

const runShow = Effect.fn('runShow')(function* (
  branch: string | undefined,
  isJson: boolean,
): Effect.fn.Return<number, StoreError, StoreServices> {
  const grants = yield* listActiveGrants(branch);
  const result = grants.length === 0 ? 'none' : 'active';

  if (isJson) {
    const document = { grants: grants.map(describeGrantDocument), result };

    yield* Console.log(JSON.stringify(document, undefined, 2));

    return 0;
  }

  if (grants.length === 0) {
    yield* Console.log('Grants: none');
  }

  for (const grant of grants) {
    yield* Console.log(describeGrantLine(grant));
  }

  yield* Console.log(`Result: ${result}`);

  return 0;
});

const printEndResult = Effect.fn('printEndResult')(function* (
  result: EndResult,
): Effect.fn.Return<number> {
  if (result.outcome === 'refused') {
    return yield* reportRefusals([result.refusal], result.refusal.tag);
  }

  yield* Console.log('Result: ended');

  return 0;
});

const runEnd = Effect.fn('runEnd')(function* (
  branch: string,
  token: string,
): Effect.fn.Return<number, StoreError | GrantLockError, LockedServices> {
  const { value, releaseProblem } = yield* endGrant(branch, token);
  const exitCode = yield* printEndResult(value);

  yield* reportReleaseProblem('end', branch, releaseProblem);

  return exitCode;
});

const runStartCommand = (
  startArguments: string[],
  usage: string,
): Effect.Effect<number, never, GrantServices> => {
  const request = parseStartArguments(startArguments);

  if ('problem' in request) {
    return reportArgumentProblem(request.problem, usage);
  }

  const run =
    request.digest === undefined
      ? runDryRun(request.input)
      : runStart(request.input, request.digest);

  return run.pipe(catchStops('start'));
};

// A caller of --json reads stdout, so the problem goes there too, as the one document.
const reportUnreadableJson = Effect.fn('reportUnreadableJson')(function* (
  error: GrantFileError,
): Effect.fn.Return<number> {
  const document = { problem: error.message, result: 'unreadable' };

  yield* Console.log(JSON.stringify(document, undefined, 2));

  return yield* reportStop('show')(error);
});

const runShowCommand = (
  showArguments: string[],
  usage: string,
): Effect.Effect<number, never, StoreServices> => {
  const names = { values: ['--branch'], flags: ['--json'] };
  const parsed = parseOptions(showArguments, names, 'grant show');

  if ('problem' in parsed) {
    return reportArgumentProblem(parsed.problem, usage);
  }

  const [extraArgument] = parsed.positionals;

  if (extraArgument !== undefined) {
    return reportArgumentProblem(`unexpected argument '${extraArgument}' for grant show`, usage);
  }

  const branch = parsed.values.get('--branch');
  const isJson = parsed.flags.has('--json');
  const show = runShow(branch, isJson);
  const shown = isJson ? show.pipe(Effect.catchTag('GrantFileError', reportUnreadableJson)) : show;

  return shown.pipe(catchStops('show'));
};

const requiredEndOptions = new Map([
  ['--branch', 'grant end needs --branch <branch>'],
  ['--token', 'grant end needs --token <token>'],
]);

const runEndCommand = (
  endArguments: string[],
  usage: string,
): Effect.Effect<number, never, LockedServices> => {
  const names = { values: ['--branch', '--token'], flags: [] };
  const parsed = parseOptions(endArguments, names, 'grant end');

  if ('problem' in parsed) {
    return reportArgumentProblem(parsed.problem, usage);
  }

  const [extraArgument] = parsed.positionals;

  if (extraArgument !== undefined) {
    return reportArgumentProblem(`unexpected argument '${extraArgument}' for grant end`, usage);
  }

  const missingOption = findMissingOption(parsed.values, requiredEndOptions);

  if (missingOption !== undefined) {
    return reportArgumentProblem(missingOption, usage);
  }

  const branch = parsed.values.get('--branch') ?? '';
  const token = parsed.values.get('--token') ?? '';

  return runEnd(branch, token).pipe(catchStops('end'));
};

export const runGrantCommand = (
  grantArguments: string[],
  usage: string,
): Effect.Effect<number, never, GrantServices> => {
  const [command, ...commandArguments] = grantArguments;

  if (command === undefined) {
    return reportArgumentProblem('grant needs a command: start, show or end', usage);
  }

  if (command === 'start') {
    return runStartCommand(commandArguments, usage);
  }

  if (command === 'show') {
    return runShowCommand(commandArguments, usage);
  }

  if (command === 'end') {
    return runEndCommand(commandArguments, usage);
  }

  return reportArgumentProblem(`unknown grant command '${command}'`, usage);
};
