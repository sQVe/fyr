// A plan can start a rerun only of a job that ran in the latest attempt of its run, and only while
// that is the first attempt.
export type RerunVerdict = 'allowed' | 'refused' | 'out-of-date';

export const judgeRerun = (attempt: number, latest: number): RerunVerdict => {
  if (latest !== attempt) {
    return 'out-of-date';
  }

  return attempt === 1 ? 'allowed' : 'refused';
};
