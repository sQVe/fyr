import { fileURLToPath } from 'node:url';

import { describe, expect, test } from 'vitest';

import { findSkillDocumentProblems, maximumSkillLines, readSkillDocuments } from './skillFiles.ts';
import type { SkillDocument } from './skillFiles.ts';

const skillsDirectory = fileURLToPath(new URL('../skills', import.meta.url));

const skillDocument = (body: string, overrides: Partial<SkillDocument> = {}): SkillDocument => {
  return {
    skillName: 'example',
    path: `${skillsDirectory}/example/SKILL.md`,
    text: `---\nname: example\ndescription: Does one thing.\n---\n\n${body}\n`,
    isSkillFile: true,
    ...overrides,
  };
};

describe('findSkillDocumentProblems', () => {
  test('accepts a skill that names actions', () => {
    expect(findSkillDocumentProblems(skillDocument('Read the file, then ask the owner.'))).toEqual(
      [],
    );
  });

  test('rejects a name that differs from the directory', () => {
    const document = skillDocument('Body.', { skillName: 'other' });

    expect(findSkillDocumentProblems(document)).toEqual([
      'name must be "other", the directory name',
    ]);
  });

  test('rejects a harness tool name', () => {
    expect(findSkillDocumentProblems(skillDocument('Ask with AskUserQuestion.'))).toEqual([
      'names the harness tool AskUserQuestion; name the action instead',
    ]);
  });

  test('rejects a generic tool name only in a code span', () => {
    expect(findSkillDocumentProblems(skillDocument('Use `Read` on it.'))).toEqual([
      'names the harness tool Read; name the action instead',
    ]);
  });

  test('accepts the fyr install command', () => {
    expect(findSkillDocumentProblems(skillDocument('Run `fyr install --check`.'))).toEqual([]);
  });

  test('rejects a fyr command that does not exist', () => {
    expect(findSkillDocumentProblems(skillDocument('Run `fyr launch`.'))).toEqual([
      'names the fyr command "launch", which does not exist',
    ]);
  });

  test('rejects a link to a missing file', () => {
    expect(findSkillDocumentProblems(skillDocument('See [it](missing.md).'))).toEqual([
      'links to missing.md, which does not exist',
    ]);
  });

  test('rejects a skill over the line budget', () => {
    const body = 'Line.\n'.repeat(maximumSkillLines);

    expect(findSkillDocumentProblems(skillDocument(body))).toEqual([
      `has ${maximumSkillLines + 7} lines; keep a skill under ${maximumSkillLines}`,
    ]);
  });

  test('holds a file next to a skill to every rule but the budget and frontmatter', () => {
    const document = skillDocument('Line.\n'.repeat(maximumSkillLines), {
      text: 'Ask with AskUserQuestion.',
      isSkillFile: false,
    });

    expect(findSkillDocumentProblems(document)).toEqual([
      'names the harness tool AskUserQuestion; name the action instead',
    ]);
  });
});

test('every skill in the repository follows the skill rules', () => {
  const problems = readSkillDocuments(skillsDirectory).flatMap((document) =>
    findSkillDocumentProblems(document).map((problem) => `${document.path}: ${problem}`),
  );

  expect(problems).toEqual([]);
});
