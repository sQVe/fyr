import { readFileSync } from 'node:fs';

import { expect, test } from 'vitest';
import { parse } from 'yaml';

interface Workflow {
  on: {
    pull_request: {
      types: string[];
    };
  };
  jobs: {
    mutation: {
      concurrency: {
        group: string;
        'cancel-in-progress': boolean;
      };
      if: string;
      steps: {
        id: string;
        if?: string;
        name?: string;
        outcome?: string;
      }[];
    };
  };
}

const workflow = parse(
  readFileSync(new URL('../.github/workflows/ci.yml', import.meta.url), 'utf8'),
) as Workflow;

test('reruns the mutation job when a pull request is retargeted', () => {
  expect(workflow.on.pull_request.types).toContain('edited');
});

test('skips the mutation job on label-only workflow events', () => {
  expect(workflow.jobs.mutation.if).toContain("github.event.action != 'labeled'");
  expect(workflow.jobs.mutation.if).toContain("github.event.action != 'unlabeled'");
});

test('cancels a superseded mutation run for the same pull request', () => {
  expect(workflow.jobs.mutation.concurrency.group).toContain('pull_request.number');
  expect(workflow.jobs.mutation.concurrency['cancel-in-progress']).toBe(true);
});

test('reports mutation errors when dependencies installed successfully', () => {
  const reportStep = workflow.jobs.mutation.steps.find((step) => step.name === 'Report survivors');

  expect(reportStep?.if).toContain('always()');
  expect(reportStep?.if).toContain("steps.dependencies.outcome == 'success'");
});
