import { createHash } from 'node:crypto';

import { Schema } from 'effect';

export interface StartRefusal {
  tag:
    | 'above-ceiling'
    | 'scheduled-full-send'
    | 'default-branch'
    | 'no-default-branch'
    | 'grant-active';
  message: string;
}

export interface StartFacts {
  planned: PlannedGrant;
  defaultBranch: string | undefined;
  ceiling: GrantKind | undefined;
  activeGrant: Grant | undefined;
}

export interface GrantRequest {
  kind: GrantKind;
  branch: string;
  repository: string;
  token: string;
}

const grantKinds = ['full-stop', 'full-send'] as const;

const grantSources = ['owner', 'schedule'] as const;

export const grantProblemReasons = [
  'absent',
  'expired',
  'other-repository',
  'wrong-token',
  'lower-kind',
] as const;

const grantKind = Schema.Literals(grantKinds);

const grantSource = Schema.Literals(grantSources);

export const isGrantKind = Schema.is(grantKind);

export const isGrantSource = Schema.is(grantSource);

// `Date.parse` moves a day past the end of its month into the next month, so only an instant that
// prints back as the same text names a real time.
const isRealInstant = Schema.makeFilter((value: string) => {
  const time = Date.parse(value);
  const isSameText = Number.isFinite(time) && new Date(time).toISOString() === value;

  return isSameText ? undefined : `'${value}' is not a real instant`;
});

// The start time and the token are made when the grant is written, so a dry run plans the rest.
const plannedGrant = Schema.Struct({
  kind: grantKind,
  branch: Schema.String,
  repository: Schema.String,
  task: Schema.String,
  words: Schema.String,
  source: grantSource,
});

export const grantRecord = Schema.Struct({
  ...plannedGrant.fields,
  startedAt: Schema.String.check(isRealInstant),
  token: Schema.String,
});

export type Grant = typeof grantRecord.Type;

export type GrantKind = typeof grantKind.Type;

export type PlannedGrant = typeof plannedGrant.Type;

const plannedFieldNames = Object.keys(plannedGrant.fields);

export interface GrantProblem {
  reason: (typeof grantProblemReasons)[number];
  message: string;
}

const lifetimeMinutes = 90;
const minuteMilliseconds = 60_000;
const lifetimeMilliseconds = lifetimeMinutes * minuteMilliseconds;

// The clocks of two runs on one machine can differ a little after a clock adjustment.
const clockSkewMilliseconds = minuteMilliseconds;

const kindRanks: Record<GrantKind, number> = { 'full-stop': 1, 'full-send': 2 };

// Only the planned fields enter the text, in the order of the schema, whatever else the value holds.
export const describePlannedGrant = (planned: PlannedGrant): string =>
  JSON.stringify(planned, plannedFieldNames, 2);

export const digestPlannedGrant = (planned: PlannedGrant): string =>
  createHash('sha256').update(describePlannedGrant(planned)).digest('hex');

const findExpiry = (grant: Grant): number => Date.parse(grant.startedAt) + lifetimeMilliseconds;

export const describeExpiry = (grant: Grant): string => new Date(findExpiry(grant)).toISOString();

export const isExpired = (grant: Grant, now: number): boolean => now >= findExpiry(grant);

// A start later than now would make the grant outlive its 90 minutes.
export const findFutureStart = (grant: Grant, now: number): string | undefined => {
  const startsInFuture = Date.parse(grant.startedAt) > now + clockSkewMilliseconds;

  return startsInFuture
    ? `it starts at ${grant.startedAt}, after now, ${new Date(now).toISOString()}`
    : undefined;
};

const findCeilingRefusal = (kind: GrantKind, ceiling: GrantKind | undefined) => {
  if (ceiling === undefined) {
    return {
      tag: 'above-ceiling',
      message:
        'this clone allows no grant; the owner sets the highest kind with ' +
        '`git config fyr.grant.max full-stop` or `full-send`',
    } as const;
  }

  if (kindRanks[kind] > kindRanks[ceiling]) {
    return {
      tag: 'above-ceiling',
      message: `${kind} is above ${ceiling}, the highest kind that git config fyr.grant.max allows`,
    } as const;
  }

  return undefined;
};

// The caller passes only a grant that has not expired.
export const findStartRefusals = ({
  planned,
  defaultBranch,
  ceiling,
  activeGrant,
}: StartFacts): StartRefusal[] => {
  const refusals: StartRefusal[] = [];
  const ceilingRefusal = findCeilingRefusal(planned.kind, ceiling);

  if (ceilingRefusal !== undefined) {
    refusals.push(ceilingRefusal);
  }

  // A schedule grants with no owner present, so it never grants full-send, whatever the ceiling.
  if (planned.source === 'schedule' && planned.kind === 'full-send') {
    refusals.push({
      tag: 'scheduled-full-send',
      message: 'a schedule never grants full-send; it may grant full-stop',
    });
  }

  // Any branch could become the default of a repository that has none, so this case fails closed.
  if (defaultBranch === undefined) {
    refusals.push({
      tag: 'no-default-branch',
      message:
        `${planned.repository} has no default branch on GitHub, so fyr cannot tell that ` +
        `${planned.branch} is a task branch`,
    });
  }

  if (planned.branch === defaultBranch) {
    refusals.push({
      tag: 'default-branch',
      message:
        `${planned.branch} is the default branch of ${planned.repository}; ` +
        'a grant covers a task branch',
    });
  }

  if (activeGrant !== undefined) {
    refusals.push({
      tag: 'grant-active',
      message:
        `${planned.branch} has an active ${activeGrant.kind} grant from ` +
        `${activeGrant.startedAt} until ${describeExpiry(activeGrant)}`,
    });
  }

  return refusals;
};

export const describeAbsentGrant = (branch: string): GrantProblem => ({
  reason: 'absent',
  message: `${branch} has no grant in this clone`,
});

export const describeWrongToken = (branch: string): GrantProblem => ({
  reason: 'wrong-token',
  message: `the token does not match the grant of ${branch}`,
});

export const findGrantProblem = (
  grant: Grant,
  request: GrantRequest,
  now: number,
): GrantProblem | undefined => {
  const { branch } = request;

  if (isExpired(grant, now)) {
    return {
      reason: 'expired',
      message: `the grant of ${branch} expired at ${describeExpiry(grant)}`,
    };
  }

  if (grant.repository !== request.repository) {
    return {
      reason: 'other-repository',
      message: `the grant of ${branch} is for ${grant.repository}, not ${request.repository}`,
    };
  }

  if (grant.token !== request.token) {
    return describeWrongToken(branch);
  }

  if (kindRanks[grant.kind] < kindRanks[request.kind]) {
    return {
      reason: 'lower-kind',
      message: `the grant of ${branch} is ${grant.kind}, and this write needs ${request.kind}`,
    };
  }

  return undefined;
};
