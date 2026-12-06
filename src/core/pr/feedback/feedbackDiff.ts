// The length of the longest run of lines that the two texts share, for each pair of starts: the
// entry at `[from][to]` is for the lines of `before` from `from` on and those of `after` from `to`
// on. One more row and column, all zero, stand for the end of each text.
const measureSharedLines = (before: string[], after: string[]): number[][] => {
  const lengths = Array.from({ length: before.length + 1 }, () =>
    Array.from({ length: after.length + 1 }, () => 0),
  );

  for (let from = before.length - 1; from >= 0; from -= 1) {
    for (let to = after.length - 1; to >= 0; to -= 1) {
      const sharedHere = 1 + (lengths[from + 1]?.[to + 1] ?? 0);
      const sharedLater = Math.max(lengths[from + 1]?.[to] ?? 0, lengths[from]?.[to + 1] ?? 0);
      const row = lengths[from];

      if (row !== undefined) {
        row[to] = before[from] === after[to] ? sharedHere : sharedLater;
      }
    }
  }

  return lengths;
};

// Lists every line of both texts once: a shared line after a space, a line only in `from` after
// `-`, and a line only in `to` after `+`. It marks as few lines as the texts differ by.
export const diffLines = (from: string, to: string): string[] => {
  const before = from.split('\n');
  const after = to.split('\n');
  const lengths = measureSharedLines(before, after);
  const lines: string[] = [];
  let fromIndex = 0;
  let toIndex = 0;

  while (fromIndex < before.length || toIndex < after.length) {
    const removed = before[fromIndex];
    const added = after[toIndex];
    const sharedAfterRemoval = lengths[fromIndex + 1]?.[toIndex] ?? 0;
    const sharedAfterAddition = lengths[fromIndex]?.[toIndex + 1] ?? 0;
    const isShared = removed !== undefined && removed === added;
    const removesNext = added === undefined || sharedAfterRemoval >= sharedAfterAddition;

    if (isShared) {
      lines.push(` ${removed}`);
      fromIndex += 1;
      toIndex += 1;
    } else if (removed !== undefined && removesNext) {
      lines.push(`-${removed}`);
      fromIndex += 1;
    } else {
      lines.push(`+${String(added)}`);
      toIndex += 1;
    }
  }

  return lines;
};
