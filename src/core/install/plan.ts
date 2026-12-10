import { Schema } from 'effect';

export type InstallAction =
  | { kind: 'link'; path: string; target: string }
  | { kind: 'relink'; path: string; target: string; previousTarget: string }
  | { kind: 'remove'; path: string; previousTarget: string }
  | {
      kind: 'writeBlock';
      path: string;
      destination: string;
      text: string;
      previousText: string | undefined;
      previousLineCount: number | undefined;
      lineCount: number;
    };

export interface InstallConflict {
  path: string;
  reason: string;
}

export interface SkippedHarness {
  harness: string;
  folder: string;
}

export interface InstallPlan extends PlanPart {
  skipped: SkippedHarness[];
}

export interface PlanPart {
  actions: InstallAction[];
  conflicts: InstallConflict[];
}

export class InstallError extends Schema.TaggedError<
  InstallError,
  { readonly brand: unique symbol }
>()('InstallError', { message: Schema.String }) {}

export const noChange: PlanPart = { actions: [], conflicts: [] };

export const conflictAt = (path: string, reason: string): PlanPart => ({
  actions: [],
  conflicts: [{ path, reason }],
});

export const combinePlanParts = (parts: PlanPart[]): PlanPart => ({
  actions: parts.flatMap((part) => part.actions),
  conflicts: parts.flatMap((part) => part.conflicts),
});
