import { readFileSync } from 'node:fs';

import { expect, test } from 'vitest';
import { parse } from 'yaml';

import { readInstructions } from './readInstructions.ts';

interface Workflow {
  on: {
    pull_request: {
      types: string[];
    };
  };
  jobs: {
    check: {
      if: string;
    };
    mutation: {
      concurrency: {
        group: string;
        'cancel-in-progress': boolean;
      };
      if: string;
      steps: {
        id?: string;
        if?: string;
        name?: string;
        outcome?: string;
        run?: string;
        uses?: string;
      }[];
    };
  };
}

const workflow = parse(
  readFileSync(new URL('../.github/workflows/ci.yml', import.meta.url), 'utf8'),
) as Workflow;

const expectedCheckCondition = [
  "github.event_name != 'pull_request'",
  "|| github.event.action != 'edited'",
  '|| github.event.changes.base',
].join(' ');

const expectedMutationCondition = [
  "github.event_name == 'pull_request'",
  "&& github.event.action != 'labeled'",
  "&& github.event.action != 'unlabeled'",
  "&& (github.event.action != 'edited' || github.event.changes.base)",
].join(' ');

const workflowExpression = (expression: string): string =>
  `${String.fromCharCode(36)}{{ ${expression} }}`;

const expectedConcurrencyGroup = [
  'mutation-',
  workflowExpression('github.event.pull_request.number'),
  '-',
  workflowExpression(
    "github.run_attempt > 1 || github.event.action == 'labeled' || github.event.action == 'unlabeled' || (github.event.action == 'edited' && !github.event.changes.base)",
  ),
].join('');

const expectedReportCondition = [
  'always()',
  "&& steps.dependencies.outcome == 'success'",
  "&& (steps.mutation.outcome == 'success' || steps.mutation.outcome == 'failure')",
].join(' ');

const expectedUploadCondition = "always() && steps.dependencies.outcome == 'success'";

test('requires an agreed result and proof before a partial PR can pass', () => {
  const audit = readInstructions('audit/SKILL.md');
  const publication = readInstructions('pr/SKILL.md');

  expect(audit).toContain('Only the owner or the agreed source can narrow scope');
  expect(audit).toContain('an observable result and a check');
  expect(publication).toContain('A partial PR needs proof of its own result');
  expect(publication).toContain('A closing PR needs the whole outcome');
});

test('blocks unattended merges on an in-scope gap even on a ready PR', () => {
  const delivery = readInstructions('full-send/SKILL.md');

  expect(delivery).toMatch(/Before every merge attempt.*stop.*any in-scope gap.*fyr pr merge/su);
});

test('reruns checks and mutation only when a pull request is retargeted', () => {
  expect(workflow.on.pull_request.types).toContain('edited');
  expect(workflow.jobs.check.if).toBe(expectedCheckCondition);
  expect(workflow.jobs.mutation.if).toBe(expectedMutationCondition);

  const mutationStep = workflow.jobs.mutation.steps.find(
    (step) => step.name === 'Mutation-test changed lines',
  );

  expect(mutationStep?.run).toContain('git rev-parse HEAD^1');
  expect(mutationStep?.run).toContain('pnpm exec mutation changed "$baseSha"');
});

test('isolates skipped events and reruns from active mutation concurrency', () => {
  expect(workflow.jobs.mutation.concurrency.group).toBe(expectedConcurrencyGroup);
  expect(workflow.jobs.mutation.concurrency['cancel-in-progress']).toBe(true);
});

test('reports only completed mutation results after dependency installation', () => {
  const reportStep = workflow.jobs.mutation.steps.find((step) => step.name === 'Report survivors');

  expect(reportStep?.if).toBe(expectedReportCondition);
});

test('skips artifact upload when dependencies did not install', () => {
  const uploadStep = workflow.jobs.mutation.steps.find(
    (step) => step.uses?.includes('upload-artifact') === true,
  );

  expect(uploadStep?.if).toBe(expectedUploadCondition);
});
