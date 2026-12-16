import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { dirname, join, relative, resolve, sep } from 'node:path';

import type { Nodes } from 'mdast';
import { fromMarkdown } from 'mdast-util-from-markdown';
import { parse } from 'yaml';

import { usage } from '../src/cli/cli.ts';

export interface SkillDocument {
  skillName: string;
  path: string;
  text: string;
  kind: 'skill' | 'brief' | 'other';
}

interface FyrInvocation {
  // The words before the first argument, such as `pr feedback publish`.
  commandWords: string[];
  flags: string[];
}

export const maximumSkillLines = 150;

export const maximumDescriptionWords = 40;

const groupCloses = new Map([
  ['[', ']'],
  ['(', ')'],
  ['<', '>'],
]);

const quotes = new Set(["'", '"']);

const isShellOperator = (token: string): boolean => /^[\n;&|>]/.test(token);

// The index after the quote that closes the one at `start`, or the end of the text. Inside double
// quotes a backslash escapes the next character, as in a shell.
const skipQuoted = (text: string, start: number): number => {
  const quote = text.charAt(start);
  let index = start + 1;

  while (index < text.length) {
    const character = text.charAt(index);

    if (quote === '"' && character === '\\') {
      index += 2;

      continue;
    }

    if (character === quote) {
      return index + 1;
    }

    index += 1;
  }

  return text.length;
};

// The index after the bracket that closes the one at `start`, or the end of the text. A group of
// the same bracket nests, and quoted text inside a group is skipped.
const skipGroup = (text: string, start: number): number => {
  const open = text.charAt(start);
  const close = groupCloses.get(open);
  let depth = 0;
  let index = start;

  while (index < text.length) {
    const character = text.charAt(index);

    if (quotes.has(character)) {
      index = skipQuoted(text, index);

      continue;
    }

    if (character === open) {
      depth += 1;
    } else if (character === close) {
      depth -= 1;
    }

    index += 1;

    if (depth === 0) {
      return index;
    }
  }

  return text.length;
};

// A square-bracket or round-bracket group, or a placeholder such as `<pr>`, is one token, so a `|`
// or `>` inside it is usage notation. Quoted text belongs to its word, so nothing inside it is read
// as a command. Anywhere else a newline, `;`, `&`, `|` and `>` end a shell command.
const readTokens = (text: string): string[] => {
  const tokens: string[] = [];
  let word = '';
  let index = 0;

  const endWord = (): void => {
    if (word !== '') {
      tokens.push(word);
      word = '';
    }
  };

  while (index < text.length) {
    const character = text.charAt(index);
    const startsGroup = word === '' && groupCloses.has(character);
    let end = index + 1;

    if (isShellOperator(character)) {
      endWord();
      tokens.push(character);
    } else if (/\s/.test(character)) {
      endWord();
    } else if (startsGroup) {
      end = skipGroup(text, index);
      tokens.push(text.slice(index, end));
    } else if (quotes.has(character)) {
      end = skipQuoted(text, index);
      word += text.slice(index, end);
    } else {
      word += character;
    }

    index = end;
  }

  endWord();

  return tokens;
};

// A round-bracket group is also a subshell, as in `(cd x; fyr pr status)`, so the commands inside
// it are read too.
const readShellCommands = (text: string): string[][] => {
  const commands: string[][] = [];
  let command: string[] = [];

  for (const token of readTokens(text)) {
    if (isShellOperator(token)) {
      commands.push(command);
      command = [];
    } else {
      command.push(token);
    }

    if (token.startsWith('(') && token.endsWith(')')) {
      commands.push(...readShellCommands(token.slice(1, -1)));
    }
  }

  commands.push(command);

  return commands;
};

const isArgument = (token: string): boolean => /^[-[(<]/.test(token);

const readCommandWords = (words: string[]): string[] => {
  const argumentIndex = words.findIndex(isArgument);

  return argumentIndex === -1 ? words : words.slice(0, argumentIndex);
};

const readFlags = (words: string[]): string[] =>
  words
    .flatMap((word) => (/^[[(]/.test(word) ? word.slice(1, -1).split(/[\s|]/) : [word]))
    .filter((word) => word.startsWith('-'));

const readFyrInvocations = (text: string): FyrInvocation[] =>
  readShellCommands(text)
    .filter(([program]) => program === 'fyr')
    .map(([, ...words]) => ({
      commandWords: readCommandWords(words),
      flags: readFlags(words),
    }));

const isUsageContinuation = (line: string): boolean => /^(?:-[^\s]|[[(<|])/.test(line);

// Wrapped usage entries put extra flags on indented lines that follow the `fyr` line. Blank lines
// and prose notes such as `exits 4 when...` or `- See ...` end the entry instead of joining it.
export const joinUsageEntries = (usageText: string): string[] => {
  const entries: string[] = [];
  let open = false;

  for (const rawLine of usageText.split('\n')) {
    const line = rawLine.replace(/^Usage:/, '').trim();

    if (line === '') {
      open = false;

      continue;
    }

    if (/^fyr(?:\s|$)/.test(line)) {
      entries.push(line);
      open = true;
    } else if (open && isUsageContinuation(line)) {
      entries[entries.length - 1] = `${entries[entries.length - 1]} ${line}`;
    } else {
      open = false;
    }
  }

  return entries;
};

const readFyrCommandFlags = (usageText: string): ReadonlyMap<string, ReadonlySet<string>> => {
  const commandFlags = new Map<string, Set<string>>();

  for (const entry of joinUsageEntries(usageText)) {
    for (const { commandWords, flags } of readFyrInvocations(entry)) {
      const commandName = commandWords.join(' ');
      const knownFlags = commandFlags.get(commandName) ?? new Set<string>();

      flags.forEach((flag) => knownFlags.add(flag));
      commandFlags.set(commandName, knownFlags);
    }
  }

  return commandFlags;
};

const fyrCommandFlags = readFyrCommandFlags(usage);

// A skill writes a value where the usage text writes a placeholder, as in `fyr pr feedback 30`, so
// the longest run of leading words that names a command wins. `pr` only groups commands, so an
// unknown command keeps the word after it.
const findCommandName = (commandWords: string[]): string => {
  for (let length = commandWords.length; length > 0; length -= 1) {
    const commandName = commandWords.slice(0, length).join(' ');

    if (fyrCommandFlags.has(commandName)) {
      return commandName;
    }
  }

  const [first = '', second = ''] = commandWords;

  return first === 'pr' ? `pr ${second}`.trim() : first;
};

// Names that only ever mean a harness tool, so any mention is a mistake.
const distinctiveToolNames = [
  'AskUserQuestion',
  'TodoWrite',
  'NotebookEdit',
  'WebFetch',
  'WebSearch',
  'ask_user_question',
  'apply_patch',
  'update_plan',
  'spawn_agent',
  'delegate_task',
  'codemode',
  'view_file',
  'run_command',
  'create_file',
  'edit_file',
];

// Names that are also plain words, so only a code span counts as a tool name.
const genericToolNames = [
  'read',
  'write',
  'edit',
  'bash',
  'shell',
  'grep',
  'find',
  'ls',
  'Read',
  'Write',
  'Edit',
  'Bash',
  'Grep',
  'Glob',
  'Agent',
  'Task',
  'Skill',
];

const frontmatterPattern = /^---\n([\s\S]*?)\n---\n/;

const containsHeading = (node: Nodes): boolean => {
  if (node.type === 'heading') {
    return true;
  }

  if (node.type === 'html') {
    const fragments = node.value.split(/<!--[\s\S]*?-->/);

    return fragments.some((fragment) => /<h[1-6]\b/i.test(fragment));
  }

  return 'children' in node && node.children.some(containsHeading);
};

const hasSkillStructure = (text: string) => {
  const body = text.replace(frontmatterPattern, '');
  const [title, firstSection, ...rest] = fromMarkdown(body).children;

  if (title?.type !== 'heading' || title.depth !== 1 || title.children.length === 0) {
    return false;
  }

  if (firstSection?.type !== 'heading') {
    return false;
  }

  const sections: string[] = [];

  for (const block of [firstSection, ...rest]) {
    if (block.type !== 'heading') {
      if (containsHeading(block)) {
        return false;
      }

      continue;
    }

    const [label] = block.children;

    if (block.depth !== 2 || label?.type !== 'text' || block.children.length !== 1) {
      return false;
    }

    sections.push(label.value);
  }

  const layout = sections.join('\n');

  return layout === 'Procedure' || layout === 'Hard rules\nProcedure';
};

export const parseFrontmatter = (text: string): Record<string, unknown> | undefined => {
  const frontmatter = frontmatterPattern.exec(text)?.[1];

  if (frontmatter === undefined) {
    return {};
  }

  try {
    const parsed: unknown = parse(frontmatter);

    return typeof parsed === 'object' && parsed !== null ? { ...parsed } : {};
  } catch {
    return undefined;
  }
};

const findDescriptionProblems = (
  skillNames: ReadonlySet<string>,
  description: string,
): string[] => {
  const problems: string[] = [];
  const wordCount = description.trim().split(/\s+/).length;

  if (wordCount > maximumDescriptionWords) {
    problems.push(`description has ${wordCount} words; keep it to ${maximumDescriptionWords}`);
  }

  const namedSkills = [...description.matchAll(/`[^`]+`/g)].map(([codeSpan]) =>
    codeSpan.slice(1, -1),
  );

  for (const name of namedSkills.filter((namedSkill) => !skillNames.has(namedSkill))) {
    problems.push(`description names \`${name}\`, which is not a skill`);
  }

  return problems;
};

const findFrontmatterProblems = (
  skillNames: ReadonlySet<string>,
  document: SkillDocument,
): string[] => {
  const frontmatter = parseFrontmatter(document.text);

  if (frontmatter === undefined) {
    return ['frontmatter is not valid YAML'];
  }

  const problems: string[] = [];
  const description = frontmatter['description'];

  if (frontmatter['name'] !== document.skillName) {
    problems.push(`name must be "${document.skillName}", the directory name`);
  }

  if (typeof description !== 'string' || description.trim() === '') {
    problems.push('description must be a non-empty string');
  } else {
    problems.push(...findDescriptionProblems(skillNames, description));
  }

  return problems;
};

const findToolNameProblems = (text: string): string[] => {
  const problems: string[] = [];

  for (const toolName of distinctiveToolNames) {
    if (new RegExp(`\\b${toolName}\\b`).test(text)) {
      problems.push(`names the harness tool ${toolName}; name the action instead`);
    }
  }

  for (const toolName of genericToolNames) {
    if (text.includes(`\`${toolName}\``)) {
      problems.push(`names the harness tool ${toolName}; name the action instead`);
    }
  }

  return problems;
};

const findFyrCommandProblems = (text: string): string[] => {
  const problems: string[] = [];
  const codeSpans = [...text.matchAll(/`([^`]+)`/g)].map((match) => match[1] ?? '');

  for (const { commandWords, flags } of codeSpans.flatMap(readFyrInvocations)) {
    const commandName = findCommandName(commandWords);
    const knownFlags = fyrCommandFlags.get(commandName);

    if (knownFlags === undefined) {
      problems.push(`names the fyr command "${commandName}", which does not exist`);

      continue;
    }

    const commandLabel = commandName === '' ? 'fyr' : `fyr ${commandName}`;

    for (const flag of flags.filter((namedFlag) => !knownFlags.has(namedFlag))) {
      problems.push(
        `names the flag "${flag}" for "${commandLabel}", which the command does not take`,
      );
    }
  }

  return problems;
};

const findBrokenLinkProblems = (document: SkillDocument): string[] => {
  const targets = [...document.text.matchAll(/\]\(([^)\s]+)\)/g)].map((match) => match[1] ?? '');

  const localTargets = targets.filter(
    (target) => !/^[a-z]+:/.test(target) && !target.startsWith('#'),
  );

  return localTargets
    .filter((target) => !existsSync(resolve(dirname(document.path), target.split('#')[0] ?? '')))
    .map((target) => `links to ${target}, which does not exist`);
};

const findTableSection = (modelsRuleText: string): string => {
  const afterHeading = modelsRuleText.split(/^## Table$/m)[1] ?? '';

  return afterHeading.split(/^## /m)[0] ?? '';
};

export const readRoleNames = (modelsRuleText: string): ReadonlySet<string> => {
  const rows = [...findTableSection(modelsRuleText).matchAll(/^\| `([a-z-]+)`\s*\|/gm)];

  if (rows.length === 0) {
    throw new Error(
      'rules/models.md needs a `## Table` section whose first column holds each role name in a code span',
    );
  }

  return new Set(rows.flatMap((row) => row.slice(1)));
};

const briefHeader = /^`size: [SML](?:, role: ([a-z-]+(?:, [a-z-]+)*))?`$/;

const isBodyLine = (line: string): boolean => line.trim() !== '' && !line.startsWith('#');

const findBriefHeaderProblems = (roleNames: ReadonlySet<string>, text: string): string[] => {
  const firstBodyLine = text.split(/\r?\n/).find((line) => isBodyLine(line)) ?? '';
  const header = briefHeader.exec(firstBodyLine);

  if (header === null) {
    return [
      'needs a header line `size: S`, `size: M` or `size: L`, optionally followed by `, role: <name>` with a comma and space between role names',
    ];
  }

  const roles = header[1]?.split(', ') ?? [];

  return roles
    .filter((role) => !roleNames.has(role))
    .map((role) => `names the role "${role}", which rules/models.md does not list`);
};

export const findSkillDocumentProblems = (
  roleNames: ReadonlySet<string>,
  skillNames: ReadonlySet<string>,
  document: SkillDocument,
): string[] => {
  const problems = [
    ...findToolNameProblems(document.text),
    ...findFyrCommandProblems(document.text),
    ...findBrokenLinkProblems(document),
  ];

  if (document.kind === 'brief') {
    problems.push(...findBriefHeaderProblems(roleNames, document.text));
  }

  if (document.kind !== 'skill') {
    return problems;
  }

  if (!hasSkillStructure(document.text)) {
    problems.push(
      'use one # Title followed directly by optional ## Hard rules and required ## Procedure',
    );
  }

  const lineCount = document.text.split('\n').length;

  if (lineCount > maximumSkillLines) {
    problems.push(`has ${lineCount} lines; keep a skill under ${maximumSkillLines}`);
  }

  return [...findFrontmatterProblems(skillNames, document), ...problems];
};

const listMarkdownFiles = (directory: string): string[] => {
  return readdirSync(directory, { withFileTypes: true, recursive: true })
    .filter((entry) => entry.isFile() && entry.name.endsWith('.md'))
    .map((entry) => join(entry.parentPath, entry.name));
};

const findDocumentKind = (
  skillsDirectory: string,
  skillName: string,
  path: string,
): SkillDocument['kind'] => {
  if (path === join(skillsDirectory, skillName, 'SKILL.md')) {
    return 'skill';
  }

  const [topFolder] = relative(join(skillsDirectory, skillName), path).split(sep);

  return topFolder === 'briefs' ? 'brief' : 'other';
};

export const readSkillDocuments = (skillsDirectory: string): SkillDocument[] => {
  const skillNames = readdirSync(skillsDirectory, { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .map((entry) => entry.name);

  return skillNames.flatMap((skillName) =>
    listMarkdownFiles(join(skillsDirectory, skillName)).map((path) => ({
      skillName,
      path,
      text: readFileSync(path, 'utf8'),
      kind: findDocumentKind(skillsDirectory, skillName, path),
    })),
  );
};
