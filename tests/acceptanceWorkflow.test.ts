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
      if?: string;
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
        with?: Record<string, unknown>;
      }[];
    };
  };
}

const workflow = parse(
  readFileSync(new URL('../.github/workflows/ci.yml', import.meta.url), 'utf8'),
) as Workflow;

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
    "github.run_attempt > 1 && format('rerun-{0}', github.run_id) || ((github.event.action == 'labeled' || github.event.action == 'unlabeled' || (github.event.action == 'edited' && !github.event.changes.base)) && format('skipped-{0}', github.run_id)) || 'active'",
  ),
].join('');

const expectedReportCondition = [
  'always()',
  "&& steps.dependencies.outcome == 'success'",
  "&& (steps.mutation.outcome == 'success' || steps.mutation.outcome == 'failure')",
].join(' ');

const expectedUploadCondition = [
  'always()',
  "&& steps.dependencies.outcome == 'success'",
  "&& (steps.mutation.outcome == 'success' || steps.mutation.outcome == 'failure')",
].join(' ');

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

test('reruns Mutation on retarget without skipping the required Check', () => {
  expect(workflow.on.pull_request.types).toContain('edited');
  expect(workflow.jobs.check.if).toBeUndefined();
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

test('skips artifact upload when the mutation command did not complete', () => {
  const uploadStep = workflow.jobs.mutation.steps.find(
    (step) => step.uses?.includes('upload-artifact') === true,
  );

  expect(uploadStep?.if).toBe(expectedUploadCondition);
});

test('keeps the dependency and mutation step ids used by later conditions', () => {
  const dependencyStep = workflow.jobs.mutation.steps.find(
    (step) => step.run === 'pnpm install --frozen-lockfile',
  );

  const mutationStep = workflow.jobs.mutation.steps.find(
    (step) => step.name === 'Mutation-test changed lines',
  );

  expect(dependencyStep?.id).toBe('dependencies');
  expect(mutationStep?.id).toBe('mutation');
});

test('keeps full history and wires the mutation report through to its artifact', () => {
  const checkoutStep = workflow.jobs.mutation.steps.find(
    (step) => step.uses?.includes('actions/checkout') === true,
  );

  const mutationStep = workflow.jobs.mutation.steps.find(
    (step) => step.name === 'Mutation-test changed lines',
  );

  const reportStep = workflow.jobs.mutation.steps.find((step) => step.name === 'Report survivors');

  const uploadStep = workflow.jobs.mutation.steps.find(
    (step) => step.uses?.includes('upload-artifact') === true,
  );

  const expectedArtifactPath = `${workflowExpression('runner.temp')}/mutation.json`;

  expect(checkoutStep?.with?.['fetch-depth']).toBe(0);

  expect(mutationStep?.run).toContain('> "$RUNNER_TEMP/mutation.json"');

  expect(reportStep?.run).toBe(
    'pnpm exec mutation report "$RUNNER_TEMP/mutation.json" --markdown "$GITHUB_STEP_SUMMARY"',
  );

  expect(uploadStep?.with?.path).toBe(expectedArtifactPath);
});
