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

  const header = `<!-- Generated from stomme v${version} by \`pnpm run rules:sync\`. Do not edit. -->`;

  const precedence =
    "These are global defaults. A repository's own rules, including its stomme block, win over them.";

  return `${header}\n\n${precedence}\n\n${body}`;
};

export const stommeFolder = fileURLToPath(new URL('../docs/stomme/', import.meta.url));

const rulesFolder = fileURLToPath(new URL('../rules/', import.meta.url));

const ruleSources = [
  { name: 'coding.md', source: 'shared/coding.md' },
  { name: 'typescript.md', source: 'languages/typescript/guide.md' },
];

export const readStommeVersion = (recordText: string): string => {
  const version = /^version = "([^"]+)"/m.exec(recordText)?.[1];

  if (version === undefined) {
    throw new Error('The stomme sync record names no version');
  }

  return version;
};

export const buildGlobalRules = (folder: string): GlobalRule[] => {
  const version = readStommeVersion(readFileSync(join(folder, '.sync-record.toml'), 'utf8'));

  return ruleSources.map(({ name, source }) => {
    const text = readFileSync(join(folder, source), 'utf8');

    return { path: join(rulesFolder, name), text: renderGlobalRule(text, source, version) };
  });
};
