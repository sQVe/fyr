import { Effect, Schema } from 'effect';
import type { FileSystem, PlatformError } from 'effect';

import { findStateFolder } from '../git.ts';
import type { Git } from '../git.ts';
import { holdLock } from '../lock.ts';
import type { Lock } from '../lock.ts';
import { describePlatformError } from '../platformError.ts';
import { inputError, readInput, readJsonFile, readNamedJsonFile } from './json.ts';
import type { JsonFile } from './json.ts';
import { findResultTag, resultTags } from './result.ts';
import { sendWrites } from './send.ts';
import type { PublishServices, ReadError, SendResult, WriteReport, WriteSender } from './send.ts';
import { describeProblems } from './targets.ts';
import type { StopProblem } from './targets.ts';

export { decodeVersionedJson, inputError, readInput } from './json.ts';
export type { JsonFile, PublishInputError } from './json.ts';
export { readBack } from './confirm.ts';
export { hideCredentials } from './text.ts';

export {
  describePlanned,
  describePushCommand,
  describePushHeader,
  describeSent,
  escapeValue,
  indent,
} from './describe.ts';

export { absolutePath, argumentText, digestOfField, fullCommit } from './fields.ts';
export { readRemoteHead } from './git.ts';

export {
  confirmVerificationFiles,
  describeVerificationNotes,
  readVerificationFiles,
  unknownVerificationFiles,
  verificationPatterns,
} from './verificationFiles.ts';

export type { VerificationFilesResult } from './verificationFiles.ts';

export {
  checkPushCommit,
  checkPushTarget,
  makeLeasedPush,
  makePushWriter,
  recheckPushTarget,
} from './push.ts';

export type { CheckedPush, PlannedPush } from './push.ts';
export { findResultTag } from './result.ts';
export type { ResultTag } from './result.ts';
export { WriteNotSentError } from './send.ts';

export type { PublishServices, ReadError, WriteSender, Writer } from './send.ts';

export { checkHeadTarget, describeProblems, drift, findState } from './targets.ts';
export type { Drift, Problem, StopProblem, WriteState } from './targets.ts';

interface Stopped {
  outcome: 'stopped';
  problems: StopProblem[];
}

// A plan whose every target holds, with the digest that a later publish must be given.
export interface Preview<Write> {
  // `owner/name` of the repository of the pull request, for a command whose plan names it.
  repository?: string;
  // `undefined` before the pull request exists.
  url: string | undefined;
  notes: string[];
  writes: Write[];
  digest: string;
}

export type PreviewResult<Write> = ({ outcome: 'clear' } & Preview<Write>) | Stopped;

// A publish that sent a write reports every write of the plan, and the URL of the pull request.
export type SentResult<Write> = SendResult<Write> & { url: string | undefined; notes: string[] };

// `stopped` sent nothing.
export type PublishResult<Write> = Stopped | SentResult<Write>;

// A clear preflight hands on what it read, so each later write rereads only its own target.
export type Preflight<Write, Live> = { outcome: 'clear'; writes: Write[]; live: Live } | Stopped;

export type PublishError = ReadError | PlatformError.PlatformError;

// What one publish command gives the run that every publish command shares.
export interface PublishCommand<Plan, Planned, Write, Live> {
  // Throws `PublishInputError` for a plan that it cannot read.
  parsePlan: (value: unknown) => Plan;
  // The read that the plan was judged from, and the label that a refusal calls it.
  findRead: (plan: Plan) => { file: { path: string; sha256: string }; name: string };
  // `read` has the digest that the plan names.
  loadWrites: (
    plan: Plan,
    read: JsonFile,
  ) => Effect.Effect<Planned, PublishError, FileSystem.FileSystem | Git>;
  // `live` is what the preflight of this run returned, so a command may keep what a write learns in it.
  findUrl: (planned: Planned, live: Live) => string | undefined;
  // The repository that a preview names.
  findRepository?: (planned: Planned) => string;
  // Extra lines that a preview and a publish report print. A preview has no reports.
  findNotes: (planned: Planned, live: Live, reports: WriteReport<Write>[]) => string[];
  // The folder of the command's locks in the Git common folder. No two commands share one.
  lockFolder: string;
  findLock: (planned: Planned) => { id: string; describeHolder: (holder: number) => string };
  preflight: (
    planned: Planned,
  ) => Effect.Effect<Preflight<Write, Live>, PublishError, PublishServices>;
  makeSender: (planned: Planned, live: Live) => (write: Write) => WriteSender;
  describeReports: (result: SentResult<Write>) => string;
}

export class PublishLockError extends Schema.TaggedError<
  PublishLockError,
  { readonly brand: unique symbol }
>()('PublishLockError', { message: Schema.String }) {}

// The lock stayed after a publish. `reports` and `tag` say what the publish did before that.
export class PublishReleaseError extends Schema.TaggedError<
  PublishReleaseError,
  { readonly brand: unique symbol }
>()('PublishReleaseError', {
  message: Schema.String,
  reports: Schema.String,
  tag: Schema.Literals(resultTags),
}) {}

const readPlanned = Effect.fn('readPlanned')(function* <Plan, Planned, Write, Live>(
  planFile: JsonFile,
  command: PublishCommand<Plan, Planned, Write, Live>,
): Effect.fn.Return<Planned, PublishError, FileSystem.FileSystem | Git> {
  const plan = yield* readInput(() => command.parsePlan(planFile.parse()));
  const { file, name } = command.findRead(plan);
  const read = yield* readNamedJsonFile(file, name);

  return yield* command.loadWrites(plan, read);
});

// Checks a plan against the pull request and writes nothing. The digest in its answer names this
// exact plan file to a later publish.
export const previewPlan: <Plan, Planned, Write, Live>(
  planPath: string,
  command: PublishCommand<Plan, Planned, Write, Live>,
) => Effect.Effect<PreviewResult<Write>, PublishError, PublishServices> = Effect.fn('previewPlan')(
  function* <Plan, Planned, Write, Live>(
    planPath: string,
    command: PublishCommand<Plan, Planned, Write, Live>,
  ) {
    const file = yield* readJsonFile(planPath, 'the plan');
    const planned = yield* readPlanned(file, command);
    const preflight = yield* command.preflight(planned);

    if (preflight.outcome === 'stopped') {
      return preflight;
    }

    const repository = command.findRepository?.(planned);
    const notes = command.findNotes(planned, preflight.live, []);

    return {
      outcome: 'clear' as const,
      ...(repository === undefined ? {} : { repository }),
      url: command.findUrl(planned, preflight.live),
      notes,
      writes: preflight.writes,
      digest: file.digest,
    };
  },
);

// The plan file must have `digest`, which is the plan file that was previewed.
const loadPreviewed = Effect.fn('loadPreviewed')(function* <Plan, Planned, Write, Live>(
  planPath: string,
  digest: string,
  command: PublishCommand<Plan, Planned, Write, Live>,
): Effect.fn.Return<Planned, PublishError, FileSystem.FileSystem | Git> {
  const file = yield* readJsonFile(planPath, 'the plan');

  if (file.digest !== digest) {
    return yield* inputError(
      `the plan ${planPath} has the digest ${file.digest}, and the given digest is ${digest}; ` +
        'preview the plan again',
    );
  }

  return yield* readPlanned(file, command);
});

const describeResult = <Write>(
  result: PublishResult<Write>,
  describeReports: (result: SentResult<Write>) => string,
): string =>
  result.outcome === 'stopped' ? describeProblems(result.problems) : describeReports(result);

// The URL is asked for after the writes, because a write can be what creates the pull request.
const sendPlanned = Effect.fn('sendPlanned')(function* <Plan, Planned, Write, Live>(
  planned: Planned,
  { writes, live }: { writes: Write[]; live: Live },
  command: PublishCommand<Plan, Planned, Write, Live>,
): Effect.fn.Return<SentResult<Write>, ReadError, PublishServices> {
  const sent = yield* sendWrites(writes, command.makeSender(planned, live));
  const notes = command.findNotes(planned, live, sent.reports);

  return { ...sent, url: command.findUrl(planned, live), notes };
});

// Publishes the plan file that has `digest`, which is the one that was previewed. Each command has
// its own lock folder, so the lock allows one publish per target of the same command, among checkouts
// that share the same Git common folder. Another command can publish to that target at the same time.
export const publishPlan: <Plan, Planned, Write, Live>(
  planPath: string,
  digest: string,
  command: PublishCommand<Plan, Planned, Write, Live>,
) => Effect.Effect<
  PublishResult<Write>,
  PublishError | PublishLockError | PublishReleaseError,
  PublishServices | Lock
> = Effect.fn('publishPlan')(function* <Plan, Planned, Write, Live>(
  planPath: string,
  digest: string,
  command: PublishCommand<Plan, Planned, Write, Live>,
) {
  const planned = yield* loadPreviewed(planPath, digest, command);
  const { id, describeHolder } = command.findLock(planned);
  const folder = yield* findStateFolder(command.lockFolder);

  const lock = yield* holdLock(
    folder,
    id,
    (holder) => new PublishLockError({ message: describeHolder(holder) }),
  );

  // Nothing checked the targets under this lock yet, so they are checked before any write.
  const preflight = yield* command.preflight(planned);

  const result: PublishResult<Write> =
    preflight.outcome === 'stopped' ? preflight : yield* sendPlanned(planned, preflight, command);

  // A lock that stays must not hide the writes that went out before it.
  yield* lock.release.pipe(
    Effect.mapError(
      (error) =>
        new PublishReleaseError({
          message: describePlatformError(error),
          reports: describeResult(result, command.describeReports),
          tag: findResultTag(result),
        }),
    ),
  );

  return result;
}, Effect.scoped);
