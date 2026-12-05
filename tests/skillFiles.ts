import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { dirname, join, relative, resolve, sep } from 'node:path';

import { parse } from 'yaml';

export interface SkillDocument {
  skillName: string;
  path: string;
  text: string;
  kind: 'skill' | 'brief' | 'other';
}

export const maximumSkillLines = 150;

export const maximumDescriptionWords = 40;

const fyrCommands = ['install', 'pr status'];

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

const parseFrontmatter = (text: string): Record<string, unknown> | undefined => {
  const frontmatter = /^---\n([\s\S]*?)\n---\n/.exec(text)?.[1] ?? '';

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

// A word such as `pr` only groups commands, so the word after it is part of the command name.
const readFyrCommandName = (command: string, subcommand: string | undefined): string => {
  const hasSubcommands = fyrCommands.some((known) => known.startsWith(`${command} `));

  return hasSubcommands && subcommand !== undefined ? `${command} ${subcommand}` : command;
};

const findFyrCommandProblems = (text: string): string[] => {
  const uses = [...text.matchAll(/`fyr ([a-z-]+)(?: ([a-z-]+))?/g)];

  const commandNames = uses.map(([, command = '', subcommand]) =>
    readFyrCommandName(command, subcommand),
  );

  return commandNames
    .filter((commandName) => !fyrCommands.includes(commandName))
    .map((commandName) => `names the fyr command "${commandName}", which does not exist`);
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

const briefHeader = /^`size: [SML](?:, role: ([a-z-]+))?`$/;

const isBodyLine = (line: string): boolean => line.trim() !== '' && !line.startsWith('#');

const findBriefHeaderProblems = (roleNames: ReadonlySet<string>, text: string): string[] => {
  const firstBodyLine = text.split(/\r?\n/).find((line) => isBodyLine(line)) ?? '';
  const header = briefHeader.exec(firstBodyLine);

  if (header === null) {
    return [
      'needs a header line `size: S`, `size: M` or `size: L`, optionally followed by `, role: <name>`',
    ];
  }

  const role = header[1];

  if (role !== undefined && !roleNames.has(role)) {
    return [`names the role "${role}", which rules/models.md does not list`];
  }

  return [];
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
