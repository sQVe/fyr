import { readFileSync } from 'node:fs';
import { join, posix } from 'node:path';
import { fileURLToPath } from 'node:url';

interface GlobalRule {
  path: string;
  text: string;
}

const linkTarget = /\]\(([^)\s]+)\)/g;

const isRelativeLink = (target: string): boolean => {
  return !/^(?:[a-z]+:|#|\/)/i.test(target);
};

export const renderGlobalRule = (text: string, sourcePath: string, version: string): string => {
  const releaseUrl = `https://github.com/sQVe/stomme/blob/v${version}/foundation`;
  const sourceFolder = posix.dirname(sourcePath);

  const body = text.replace(linkTarget, (match, target: string) => {
    if (!isRelativeLink(target)) {
      return match;
    }

    return `](${releaseUrl}/${posix.join(sourceFolder, target)})`;
  });

  const frontmatter = '---\ntrigger: always_on\n---';
  const precedence = "These are global defaults. A repository's own rules win over them.";

  return `${frontmatter}\n\n${precedence}\n\n${body}`;
};

export const stommeFolder = fileURLToPath(new URL('../docs/stomme/', import.meta.url));

const rulesFolder = fileURLToPath(new URL('../rules/', import.meta.url));

const ruleSources = [
  { name: 'coding.md', source: 'shared/coding.md' },
  { name: 'typescript.md', source: 'languages/typescript/guide.md' },
];

export const readStommeVersion = (recordText: string, recordPath: string): string => {
  const version = /^version = "([^"]+)"/m.exec(recordText)?.[1];

  if (version === undefined) {
    throw new Error(`${recordPath} names no stomme version`);
  }

  return version;
};

const readSyncedFile = (path: string): string => {
  try {
    return readFileSync(path, 'utf8');
  } catch (error) {
    throw new Error(
      `${path} cannot be read. Run \`pnpm exec stomme sync\` to restore the synced guides.`,
      {
        cause: error,
      },
    );
  }
};

export const buildGlobalRules = (folder: string): GlobalRule[] => {
  const recordPath = join(folder, '.sync-record.toml');
  const version = readStommeVersion(readSyncedFile(recordPath), recordPath);

  return ruleSources.map(({ name, source }) => {
    const text = readSyncedFile(join(folder, source));

    return { path: join(rulesFolder, name), text: renderGlobalRule(text, source, version) };
  });
};
