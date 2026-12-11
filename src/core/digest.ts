import { createHash } from 'node:crypto';

const digestPattern = /^[0-9a-f]{64}$/u;

export const findDigestProblem = (digest: string, name: string): string | undefined =>
  digestPattern.test(digest)
    ? undefined
    : `${name} is not a SHA-256 digest of 64 lowercase hex digits`;

export const sha256Of = (content: string): string =>
  createHash('sha256').update(content).digest('hex');
