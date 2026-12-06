const maximumLinePairs = 1_000_000;

// The length of the longest run of lines that the two texts share, for each pair of starts: the
// entry at `[from][to]` is for the lines of `before` from `from` on and those of `after` from `to`
// on. A start past the end of a text has no entry, and shares nothing.
const measureSharedLines = (before: string[], after: string[]): number[][] => {
  const rows: number[][] = [];
  let below: number[] = [];

  for (const line of before.toReversed()) {
    const row: number[] = [];

    for (const [to, afterLine] of [...after.entries()].toReversed()) {
      const sharedHere = 1 + (below[to + 1] ?? 0);
      const sharedLater = Math.max(below[to] ?? 0, row[to + 1] ?? 0);

      row[to] = line === afterLine ? sharedHere : sharedLater;
    }

    rows.push(row);
    below = row;
  }

  return rows.toReversed();
};

// Lists every line of both texts once: a shared line after a space, a line only in `from` after
// `-`, and a line only in `to` after `+`.
export const diffLines = (from: string, to: string): string[] => {
  const before = from.split('\n');
  const after = to.split('\n');

  if (before.length * after.length > maximumLinePairs) {
    return [...before.map((line) => `-${line}`), ...after.map((line) => `+${line}`)];
  }

  const lengths = measureSharedLines(before, after);
  const lines: string[] = [];
  let fromIndex = 0;
  let toIndex = 0;

  while (fromIndex < before.length || toIndex < after.length) {
    const removed = before[fromIndex];
    const added = after[toIndex];
    const sharedAfterRemoval = lengths[fromIndex + 1]?.[toIndex] ?? 0;
    const sharedAfterAddition = lengths[fromIndex]?.[toIndex + 1] ?? 0;
    const removesNext = removed !== undefined && sharedAfterRemoval >= sharedAfterAddition;

    if (removed === added) {
      lines.push(` ${String(removed)}`);
      fromIndex += 1;
      toIndex += 1;
    } else if (removesNext) {
      lines.push(`-${removed}`);
      fromIndex += 1;
    } else {
      lines.push(`+${String(added)}`);
      toIndex += 1;
    }
  }

  return lines;
};
