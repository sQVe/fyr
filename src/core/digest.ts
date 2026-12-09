const digestPattern = /^[0-9a-f]{64}$/u;

export const findDigestProblem = (digest: string, name: string): string | undefined =>
  digestPattern.test(digest)
    ? undefined
    : `${name} is not a SHA-256 digest of 64 lowercase hex digits`;
