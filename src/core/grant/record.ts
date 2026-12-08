import { createHash } from 'node:crypto';

import { Schema } from 'effect';

export interface StartRefusal {
  tag: 'above-ceiling' | 'scheduled-full-send' | 'default-branch' | 'grant-active';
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

const isoInstantPattern = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/u;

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

export const grantRecord = Schema.Struct({
  kind: grantKind,
  branch: Schema.String,
  repository: Schema.String,
  task: Schema.String,
  words: Schema.String,
  source: grantSource,
  startedAt: Schema.String.check(Schema.isPattern(isoInstantPattern)),
  token: Schema.String,
});

export type Grant = typeof grantRecord.Type;

export type GrantKind = typeof grantKind.Type;

export type PlannedGrant = Omit<typeof grantRecord.Type, 'startedAt' | 'token'>;

export interface GrantProblem {
  reason: (typeof grantProblemReasons)[number];
  message: string;
}

const lifetimeMinutes = 90;
const minuteMilliseconds = 60_000;
const lifetimeMilliseconds = lifetimeMinutes * minuteMilliseconds;

const kindRanks: Record<GrantKind, number> = { 'full-stop': 1, 'full-send': 2 };

// The start time and the token are made when the grant is written, so the digest of a dry run
// cannot cover them.
export const describePlannedGrant = ({
  kind,
  branch,
  repository,
  task,
  words,
  source,
}: PlannedGrant): string =>
  JSON.stringify({ kind, branch, repository, task, words, source }, undefined, 2);

export const digestPlannedGrant = (planned: PlannedGrant): string =>
  createHash('sha256').update(describePlannedGrant(planned)).digest('hex');

const findExpiry = (grant: Grant): number => Date.parse(grant.startedAt) + lifetimeMilliseconds;

export const describeExpiry = (grant: Grant): string => new Date(findExpiry(grant)).toISOString();

export const isExpired = (grant: Grant, now: number): boolean => now >= findExpiry(grant);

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
