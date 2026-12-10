const pullRequestNumberPattern = /^[1-9]\d*$/u;

// GitHub's GraphQL `Int` is a signed 32-bit integer.
const largestPullRequestNumber = 2_147_483_647;

export const findPullRequestNumberProblem = (text: string): string | undefined => {
  if (!pullRequestNumberPattern.test(text)) {
    return `'${text}' is not a pull request number`;
  }

  if (Number(text) > largestPullRequestNumber) {
    const limit = String(largestPullRequestNumber);

    return `'${text}' is above the largest pull request number, ${limit}`;
  }

  return undefined;
};
