import { updatePullRequestBody, updatePullRequestText } from '../pr/gh/gh.ts';
import type { Writer } from './send.ts';
import { drift, findState } from './targets.ts';
import type { Drift, WriteState } from './targets.ts';

export interface CheckedBody {
  kind: 'body';
  state: WriteState;
  from: string;
  to: string;
}

export const checkBodyTarget = (
  from: string,
  to: string,
  liveBody: string,
): CheckedBody | Drift => {
  const isKnownBody = liveBody === from || liveBody === to;

  if (!isKnownBody) {
    return drift('the body of the pull request changed since the document was read');
  }

  return { kind: 'body', state: findState(liveBody === to), from, to };
};

// A title goes out in the same call as the body. Sending either again changes nothing.
export const makeBodyWriter = (pullRequestId: string, body: string, title?: string): Writer => ({
  send:
    title === undefined
      ? updatePullRequestBody(pullRequestId, body)
      : updatePullRequestText(pullRequestId, title, body),
  isUnsafeToRepeat: false,
});
