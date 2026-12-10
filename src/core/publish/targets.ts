import { Effect, Result } from 'effect';

// `already` says that the target holds the planned state, so publish has nothing to send for it.
export type WriteState = 'planned' | 'already';

// A target that left the state that the plan was judged from.
export interface Drift {
  kind: 'drift';
  text: string;
}

// A refusal is a planned write that the publish rules forbid.
export type Problem = Drift | { kind: 'refused'; text: string };

export const drift = (text: string): Drift => ({ kind: 'drift', text });

export const findState = (isInPlace: boolean): WriteState => (isInPlace ? 'already' : 'planned');

// `head` is the commit that the branch points at now, and `source` names what holds `baselineHead`.
export const checkHeadTarget = (
  baselineHead: string,
  pushSha: string | undefined,
  head: string | undefined,
  source: string,
): WriteState | Drift => {
  if (head !== undefined && head === pushSha) {
    return 'already';
  }

  if (head === baselineHead) {
    return 'planned';
  }

  return drift(`the head is ${String(head)}, and ${source} has ${baselineHead}`);
};

const problemLabels: Record<Problem['kind'], string> = { drift: 'Drift', refused: 'Refused' };

export const describeProblems = (problems: Problem[]): string =>
  problems.map((problem) => `${problemLabels[problem.kind]}: ${problem.text}\n`).join('');

// A read that dies after a write gives a reason like a failed read, so the run still reports the
// writes that went out instead of ending.
export const readThatDied = (
  defect: unknown,
): Effect.Effect<Result.Result<never, { message: string }>> => {
  const message = defect instanceof Error ? defect.message : String(defect);

  return Effect.succeed(Result.fail({ message }));
};
