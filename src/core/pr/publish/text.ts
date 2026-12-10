import type { StopProblem } from '../../publish/publish.ts';

const userPattern = /(?<scheme>[a-z][\w+.-]*:\/\/)[^/\s'"]*@/giu;

// A push URL may hold a token, so no output names its user part.
export const hideCredentials = (text: string): string => text.replaceAll(userPattern, '$<scheme>');

export const hideInProblem = (problem: StopProblem): StopProblem => ({
  ...problem,
  text: hideCredentials(problem.text),
});
