import { describe, expect, it } from '@effect/vitest';
import { PlatformError } from 'effect';

import { describeError } from './output.ts';

describe('describeError', () => {
  it('gives the message of the system for a platform failure', () => {
    const failure = PlatformError.systemError({
      _tag: 'Unknown',
      module: 'FileSystem',
      method: 'remove',
      pathOrDescriptor: '/locks/PR_1.lock',
      cause: new Error('EACCES: permission denied'),
    });

    expect(describeError(failure)).toBe('EACCES: permission denied');
  });

  it('gives its own message for an error that is not a platform failure', () => {
    const failure = new Error('git broke', { cause: new Error('spawn failed') });

    expect(describeError(failure)).toBe('git broke');
  });
});
