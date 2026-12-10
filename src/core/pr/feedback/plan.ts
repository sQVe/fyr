import { Schema } from 'effect';

import {
  absolutePath,
  argumentText,
  decodeVersionedJson,
  digestOfField,
  fullCommit,
} from '../../publish/publish.ts';

const planVersion = 2;

// GitHub refuses a comment without text, and a refused write would stop a run after its push.
const nonBlankText = argumentText.check(
  Schema.makeFilter((text: string) => (text.trim() === '' ? 'is blank' : undefined)),
);

// The position of the first entry that repeats an earlier one, with the position of that one.
const findRepeat = (keys: readonly unknown[]): { first: number; second: number } | undefined => {
  const second = keys.findIndex((key, index) => keys.indexOf(key) < index);

  return second === -1 ? undefined : { first: keys.indexOf(keys[second]), second };
};

const plannedRerunSchema = Schema.Struct({
  runId: Schema.Int,
  jobId: Schema.Int,
});

// A second rerun of one run clashes with the attempt that the first one started.
const rerunsSchema = Schema.Array(plannedRerunSchema).check(
  Schema.makeFilter((reruns) => {
    const runIds = reruns.map((rerun) => rerun.runId);
    const repeat = findRepeat(runIds);

    return repeat === undefined
      ? undefined
      : `plan.reruns[${repeat.second}] reruns the run ${runIds[repeat.second]}, ` +
          `which plan.reruns[${repeat.first}] already reruns`;
  }),
);

const plannedReplySchema = Schema.Struct({
  threadId: Schema.String,
  body: nonBlankText,
});

// Publish knows its own reply in a thread again as the one new comment there, so a thread takes one.
const repliesSchema = Schema.Array(plannedReplySchema).check(
  Schema.makeFilter((replies) => {
    const threadIds = replies.map((reply) => reply.threadId);
    const repeat = findRepeat(threadIds);

    return repeat === undefined
      ? undefined
      : `plan.replies[${repeat.second}] answers the thread ${threadIds[repeat.second]}, ` +
          `which plan.replies[${repeat.first}] already answers`;
  }),
);

const resolvesSchema = Schema.Array(Schema.String).check(
  Schema.makeFilter((resolves) => {
    const repeat = findRepeat(resolves);

    return repeat === undefined
      ? undefined
      : `plan.resolves[${repeat.second}] names the thread ${resolves[repeat.second]}, ` +
          `which plan.resolves[${repeat.first}] already names`;
  }),
);

const planDocumentSchema = Schema.Struct({
  path: absolutePath,
  sha256: digestOfField('plan.document.sha256'),
});

// A rerun is for the head that was judged, and a push replaces that head.
const publishPlanFileSchema = Schema.Struct({
  version: Schema.Literal(planVersion),
  document: planDocumentSchema,
  push: Schema.optionalKey(fullCommit),
  body: Schema.optionalKey(argumentText),
  reruns: rerunsSchema,
  replies: repliesSchema,
  summaryComment: Schema.optionalKey(nonBlankText),
  resolves: resolvesSchema,
}).check(
  Schema.makeFilter((plan) =>
    plan.push !== undefined && plan.reruns.length > 0
      ? 'plan.reruns cannot go with plan.push, because the push replaces the head that the jobs ran for'
      : undefined,
  ),
);

// The decisions of one publish. It names the read document it was judged from, and holds no state
// of the pull request itself.
export interface PublishPlan {
  readonly document: { readonly path: string; readonly sha256: string };
  readonly push: string | undefined;
  readonly body: string | undefined;
  readonly reruns: readonly (typeof plannedRerunSchema.Type)[];
  readonly replies: readonly (typeof plannedReplySchema.Type)[];
  readonly summaryComment: string | undefined;
  readonly resolves: readonly string[];
}

const decodePlan = decodeVersionedJson({
  schema: publishPlanFileSchema,
  version: planVersion,
  root: 'plan',
  fix: `write the plan again with version ${planVersion}, and run fyr pr feedback publish <plan> --dry-run again`,
});

export const parsePlan = (value: unknown): PublishPlan => {
  const decoded = decodePlan(value);

  return {
    document: decoded.document,
    push: decoded.push,
    body: decoded.body,
    reruns: decoded.reruns,
    replies: decoded.replies,
    summaryComment: decoded.summaryComment,
    resolves: decoded.resolves,
  };
};
