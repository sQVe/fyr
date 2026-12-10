import { Console, Effect } from 'effect';
import type { FileSystem, PlatformError } from 'effect';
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
import { makeDigestChoice } from '../digest.ts';
import { readRequired, requireText } from '../options.ts';
import type { Command, ParsedCommand } from '../options.ts';
import { catchStops, describeError, reportStop } from '../output.ts';

type StoreServices = Git | FileSystem.FileSystem;

type LockedServices = StoreServices | Lock;

type GrantServices = Gh | LockedServices | SecureRandom.SecureRandom;

// `digest` names the planned record that a dry run printed. Without it the run is a dry run.
interface StartRequest {
  input: StartInput;
  digest: string | undefined;
}

const parseKind = (kind: string): { kind: GrantKind } | { problem: string } =>
  isGrantKind(kind)
    ? { kind }
    : { problem: `'${kind}' is not a grant kind; use full-stop or full-send` };

const parseStartRequest = ({
  positionals: [kindText],
  values,
}: ParsedCommand): StartRequest | { problem: string } => {
  const parsedKind = parseKind(readRequired(kindText, '<full-stop|full-send>'));

  if ('problem' in parsedKind) {
    return parsedKind;
  }

  const source = readRequired(values.get('--source'), '--source');

  if (!isGrantSource(source)) {
    return { problem: `'${source}' is not a grant source; use owner or schedule` };
  }

  const input = {
    kind: parsedKind.kind,
    branch: readRequired(values.get('--branch'), '--branch'),
    task: readRequired(values.get('--task'), '--task'),
    words: readRequired(values.get('--words'), '--words'),
    source,
  };

  return { input, digest: values.get('--sha256') };
};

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

const grantStartCommand: Command<unknown, GrantServices> = {
  spec: {
    name: 'grant start',
    positionals: [
      {
        name: '<full-stop|full-send>',
        missing: 'grant start needs a kind: full-stop or full-send',
      },
    ],
    options: [
      requireText('--branch', '<branch>', 'grant start needs --branch <branch>'),
      requireText('--task', '<text>', 'grant start needs --task <text>'),
      requireText('--words', '<text>', 'grant start needs --words <text>, the words of the owner'),
      requireText('--source', '<owner|schedule>', 'grant start needs --source <owner|schedule>'),
      makeDigestChoice('grant start'),
    ],
  },
  run: (parsed) => {
    const request = parseStartRequest(parsed);

    if ('problem' in request) {
      return request;
    }

    const run =
      request.digest === undefined
        ? runDryRun(request.input)
        : runStart(request.input, request.digest);

    return run.pipe(catchStops('grant start'));
  },
};

// A caller of --json reads stdout, so the problem goes there too, as the one document.
const reportUnreadableJson = Effect.fn('reportUnreadableJson')(function* (
  error: GrantFileError,
): Effect.fn.Return<number> {
  const document = { problem: error.message, result: 'unreadable' };

  yield* Console.log(JSON.stringify(document, undefined, 2));

  return yield* reportStop('grant show')(error);
});

const grantShowCommand: Command<unknown, StoreServices> = {
  spec: {
    name: 'grant show',
    options: [{ name: '--branch', value: '<branch>' }, { name: '--json' }],
  },
  run: ({ values, flags }) => {
    const branch = values.get('--branch');
    const isJson = flags.has('--json');
    const show = runShow(branch, isJson);

    const shown = isJson
      ? show.pipe(Effect.catchTag('GrantFileError', reportUnreadableJson))
      : show;

    return shown.pipe(catchStops('grant show'));
  },
};

const grantEndCommand: Command<unknown, LockedServices> = {
  spec: {
    name: 'grant end',
    options: [
      requireText('--branch', '<branch>', 'grant end needs --branch <branch>'),
      requireText('--token', '<token>', 'grant end needs --token <token>'),
    ],
  },
  run: ({ values }) => {
    const branch = readRequired(values.get('--branch'), '--branch');
    const token = readRequired(values.get('--token'), '--token');

    return runEnd(branch, token).pipe(catchStops('grant end'));
  },
};

export const grantCommands: readonly Command<unknown, GrantServices>[] = [
  grantStartCommand,
  grantShowCommand,
  grantEndCommand,
];
