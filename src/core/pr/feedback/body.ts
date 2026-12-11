import { drift, findState } from '../../publish/publish.ts';
import type { Drift, Writer, WriteState } from '../../publish/publish.ts';
import { updatePullRequestBody } from '../gh/gh.ts';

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

// Sending a body again changes nothing.
export const makeBodyWriter = (pullRequestId: string, body: string): Writer => ({
  send: updatePullRequestBody(pullRequestId, body),
  isUnsafeToRepeat: false,
});
