import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { describe, expect, test } from 'vitest';

import {
  findSkillDocumentProblems,
  joinUsageEntries,
  maximumDescriptionWords,
  maximumSkillLines,
  readRoleNames,
  readSkillDocuments,
} from './skillFiles.ts';
import type { SkillDocument } from './skillFiles.ts';
import { makeTemporaryFolder } from './temporaryFolders.ts';

const skillsDirectory = fileURLToPath(new URL('../skills', import.meta.url));
const modelsRulePath = fileURLToPath(new URL('../rules/models.md', import.meta.url));

const roleNames: ReadonlySet<string> = new Set([
  'review-finder',
  'huddle-member-claude',
  'huddle-member-openai',
]);

const skillNames: ReadonlySet<string> = new Set(['example', 'review']);

const skillWithBody = (
  body: string,
  overrides: Partial<SkillDocument> = {},
  frontmatter = 'name: example\ndescription: Does one thing.',
): SkillDocument => {
  return {
    skillName: 'example',
    path: `${skillsDirectory}/example/SKILL.md`,
    text: `---\n${frontmatter}\n---\n\n${body}\n`,
    kind: 'skill',
    ...overrides,
  };
};

const procedureBody = (procedure: string) => `# Example\n\n## Procedure\n\n${procedure}`;

const skillWithFrontmatter = (frontmatter: string) =>
  skillWithBody(procedureBody('Body.'), {}, frontmatter);

const skillDocument = (procedure: string, overrides?: Partial<SkillDocument>) =>
  skillWithBody(procedureBody(procedure), overrides);

const brief = (header: string): SkillDocument => ({
  skillName: 'example',
  path: `${skillsDirectory}/example/briefs/helper.md`,
  text: `# Helper brief\n\n${header}\n\nYou do one thing.\n`,
  kind: 'brief',
});

const checkSkillBody = (body: string) =>
  findSkillDocumentProblems(roleNames, skillNames, skillWithBody(body));

describe('findSkillDocumentProblems', () => {
  test('checks the skill body for a title followed directly by its sections', () => {
    const procedure = '## Procedure\n\n1. Read issue #12. Leave # alone.';
    const rules = '## Hard rules\n\n- Never edit.';
    const title = '# Example';

    expect(checkSkillBody(`${title}\n\n${procedure}`)).toEqual([]);
    expect(checkSkillBody(`${title}\n\n${rules}\n\n${procedure}`)).toEqual([]);

    expect(checkSkillBody(`${title}\n   \n${procedure}`)).toEqual([]);

    for (const body of [
      '',
      title,
      procedure,
      `## Wrong level\n${procedure}`,
      `${title}\n${rules}\n## Other`,
      `${title}\n${rules}\n${procedure}\n## Other`,
      `${title}\n${procedure}\n#`,
      '#   \n' + procedure,
      `Intro\n${title}\n${procedure}`,
      `${title}\nIntro\n${procedure}`,
      `${title}\nIntro\n${rules}\n${procedure}`,
      `${title}\n## When to use\n${procedure}`,
      `${title}\n${rules}`,
      `${title}\n${procedure}\n${title}`,
      `${title}\n${procedure}\n${rules}`,
      `${title}\n${rules}\n${rules}\n${procedure}`,
      `${title}\n${procedure}\n${procedure}`,
      `${title}\n${procedure}\n## Other`,
    ]) {
      expect(checkSkillBody(body), body).toEqual([
        'use one # Title followed directly by optional ## Hard rules and required ## Procedure',
      ]);
    }
  });

  test('checks rendered headings and ignores examples in code', () => {
    const body = '# Example\n\n## Procedure';

    expect(
      checkSkillBody(`${body} ##\n\n~~~sh\n# literal\n<h2>Example</h2>\n~~~\n\n    # comment`),
    ).toEqual([]);

    for (const invalid of [
      '    # Title\n    ## Procedure',
      '# #\n## Procedure',
      '# Title\n\n    ## Procedure',
      `${body}\n\nExtra\n-----`,
      `${body}\n\n<h2>Extra</h2>`,
      `${body}\n\n### Extra`,
      '# Title\n### Procedure',
      '# Title\n##',
      '# Title\n## `Procedure`',
      '# Title\n## Procedure**extra**',
      '# Title\n## Procedure and more',
    ]) {
      expect(checkSkillBody(invalid), invalid).toEqual([
        'use one # Title followed directly by optional ## Hard rules and required ## Procedure',
      ]);
    }
  });

  test('checks nested headings but ignores comments and code', () => {
    const body = '# Example\n\n## Procedure\n\n';

    expect(checkSkillBody(body + '<!-- <h2>Example</h2> -->')).toEqual([]);
    expect(checkSkillBody(body + '> ~~~\n> # comment\n> ~~~')).toEqual([]);

    for (const extra of [
      '1. Step\n\n   ## Extra',
      '> ## Extra',
      '> Extra\n> ---',
      '- <h2>Other</h2>',
      '<div><!-- example --><h2>Extra</h2></div>',
    ]) {
      expect(checkSkillBody(body + extra), extra).toEqual([
        'use one # Title followed directly by optional ## Hard rules and required ## Procedure',
      ]);
    }
  });

  test('accepts a skill that names actions', () => {
    expect(
      findSkillDocumentProblems(
        roleNames,
        skillNames,
        skillDocument('Read the file, then ask the owner.'),
      ),
    ).toEqual([]);
  });

  test('reports missing frontmatter without losing the body check', () => {
    const document = skillDocument('', { text: '# Example\n\n## Procedure\n' });

    expect(findSkillDocumentProblems(roleNames, skillNames, document)).toEqual([
      'name must be "example", the directory name',
      'description must be a non-empty string',
    ]);
  });

  test('rejects a name that differs from the directory', () => {
    const document = skillDocument('Body.', { skillName: 'other' });

    expect(findSkillDocumentProblems(roleNames, skillNames, document)).toEqual([
      'name must be "other", the directory name',
    ]);
  });

  test('accepts a quoted name that matches the directory', () => {
    const document = skillWithFrontmatter('name: "example"\ndescription: Does one thing.');

    expect(findSkillDocumentProblems(roleNames, skillNames, document)).toEqual([]);
  });

  test('rejects frontmatter that is not valid YAML', () => {
    const document = skillWithFrontmatter(
      'name: example\ndescription:\n  Fix the findings on PR #12. To open or\n  describe a PR, use `pr`.',
    );

    expect(findSkillDocumentProblems(roleNames, skillNames, document)).toEqual([
      'frontmatter is not valid YAML',
    ]);
  });

  test('rejects a description that is not a string', () => {
    const document = skillWithFrontmatter('name: example\ndescription:\n  - one');

    expect(findSkillDocumentProblems(roleNames, skillNames, document)).toEqual([
      'description must be a non-empty string',
    ]);
  });

  test('rejects a description that contains only whitespace', () => {
    const document = skillWithFrontmatter('name: example\ndescription: "   "');

    expect(findSkillDocumentProblems(roleNames, skillNames, document)).toEqual([
      'description must be a non-empty string',
    ]);
  });

  test('rejects a description over the word budget', () => {
    const description = 'word '.repeat(maximumDescriptionWords + 1).trim();

    const document = skillWithFrontmatter(`name: example\ndescription: ${description}`);

    expect(findSkillDocumentProblems(roleNames, skillNames, document)).toEqual([
      `description has ${maximumDescriptionWords + 1} words; keep it to ${maximumDescriptionWords}`,
    ]);
  });

  test('counts words in a description across extra spaces', () => {
    const description = 'word  '.repeat(maximumDescriptionWords);

    const document = skillWithFrontmatter(`name: example\ndescription: "  ${description}"`);

    expect(findSkillDocumentProblems(roleNames, skillNames, document)).toEqual([]);
  });

  test('rejects a description that points to a skill that does not exist', () => {
    const document = skillWithFrontmatter(
      'name: example\ndescription: Find bugs. To fix them, use `triage` or `review`.',
    );

    expect(findSkillDocumentProblems(roleNames, skillNames, document)).toEqual([
      'description names `triage`, which is not a skill',
    ]);
  });

  test('rejects a harness tool name', () => {
    expect(
      findSkillDocumentProblems(roleNames, skillNames, skillDocument('Ask with AskUserQuestion.')),
    ).toEqual(['names the harness tool AskUserQuestion; name the action instead']);
  });

  test('rejects a generic tool name only in a code span', () => {
    expect(
      findSkillDocumentProblems(roleNames, skillNames, skillDocument('Use `Read` on it.')),
    ).toEqual(['names the harness tool Read; name the action instead']);
  });

  test('accepts the fyr install command', () => {
    expect(
      findSkillDocumentProblems(roleNames, skillNames, skillDocument('Run `fyr install --check`.')),
    ).toEqual([]);
  });

  test('accepts the fyr pr wait command', () => {
    expect(
      findSkillDocumentProblems(
        roleNames,
        skillNames,
        skillDocument('Run `fyr pr wait 30 --until green`.'),
      ),
    ).toEqual([]);
  });

  test('accepts the fyr pr status command', () => {
    expect(
      findSkillDocumentProblems(roleNames, skillNames, skillDocument('Run `fyr pr status 30`.')),
    ).toEqual([]);
  });

  test('accepts the fyr pr stack command', () => {
    expect(
      findSkillDocumentProblems(
        roleNames,
        skillNames,
        skillDocument('Run `fyr pr stack --only 89 90`.'),
      ),
    ).toEqual([]);
  });

  test('accepts the fyr pr rebased command', () => {
    expect(
      findSkillDocumentProblems(
        roleNames,
        skillNames,
        skillDocument('Run `fyr pr rebased main layer main rebased`.'),
      ),
    ).toEqual([]);
  });

  test('accepts the fyr pr feedback command', () => {
    expect(
      findSkillDocumentProblems(
        roleNames,
        skillNames,
        skillDocument('Run `fyr pr feedback 30 --json`.'),
      ),
    ).toEqual([]);
  });

  test('accepts the flags of fyr pr feedback publish', () => {
    expect(
      findSkillDocumentProblems(
        roleNames,
        skillNames,
        skillDocument(
          'Run `fyr pr feedback publish <plan> --dry-run`, then ' +
            '`fyr pr feedback publish <plan> --sha256 <digest>`.',
        ),
      ),
    ).toEqual([]);
  });

  test('accepts wrapped flags of fyr review record and fyr grant start', () => {
    expect(
      findSkillDocumentProblems(
        roleNames,
        skillNames,
        skillDocument(
          'Run `fyr review record --report <file> --base <base> --head <head> --from <from> --status complete --findings <file>`, ' +
            '`fyr grant start full-stop --branch b --task t --words w --source owner --dry-run`, ' +
            'and `fyr grant start full-stop --branch b --task t --words w --source owner --sha256 <digest>`.',
        ),
      ),
    ).toEqual([]);
  });

  test('ignores prose notes when joining wrapped usage entries', () => {
    const entries = joinUsageEntries(
      [
        'Usage: fyr pr parent <base> [--json]',
        '         --sha256 <digest>',
        '         exits 4 when --check is unavailable',
        '       fyr pr status [<pr>]',
        '         - See --json in the example below',
        '       fyr pr stack [<pr>...]',
        '',
        '         --json',
        '       fyr grant start full-stop (--dry-run',
        '         | --sha256 <digest>)',
      ].join('\n'),
    );

    expect(entries).toEqual([
      'fyr pr parent <base> [--json] --sha256 <digest>',
      'fyr pr status [<pr>]',
      'fyr pr stack [<pr>...]',
      'fyr grant start full-stop (--dry-run | --sha256 <digest>)',
    ]);
  });

  test('rejects a flag that fyr pr feedback publish does not take', () => {
    expect(
      findSkillDocumentProblems(
        roleNames,
        skillNames,
        skillDocument('Run `fyr pr feedback publish <plan> --json`.'),
      ),
    ).toEqual([
      'names the flag "--json" for "fyr pr feedback publish", which the command does not take',
    ]);
  });

  test('rejects a fyr pr subcommand that does not exist', () => {
    expect(
      findSkillDocumentProblems(roleNames, skillNames, skillDocument('Run `fyr pr stats 30`.')),
    ).toEqual(['names the fyr command "pr stats", which does not exist']);
  });

  test.each([
    { use: 'fyr pr status2 30', name: 'pr status2' },
    { use: 'fyr install2', name: 'install2' },
    { use: 'fyr pr status_all', name: 'pr status_all' },
  ])('rejects `$use`, which only starts with a command name', ({ use, name }) => {
    expect(
      findSkillDocumentProblems(roleNames, skillNames, skillDocument(`Run \`${use}\`.`)),
    ).toEqual([`names the fyr command "${name}", which does not exist`]);
  });

  test('accepts a fyr command followed by a shell operator', () => {
    expect(
      findSkillDocumentProblems(
        roleNames,
        skillNames,
        skillDocument('Run `fyr pr status>status.txt`.'),
      ),
    ).toEqual([]);
  });

  test('rejects a flag of a fyr command inside a subshell', () => {
    expect(
      findSkillDocumentProblems(
        roleNames,
        skillNames,
        skillDocument('Run `(true; fyr pr feedback publish <plan> --json)`.'),
      ),
    ).toEqual([
      'names the flag "--json" for "fyr pr feedback publish", which the command does not take',
    ]);
  });

  test('rejects a flag of a fyr command inside nested subshells', () => {
    expect(
      findSkillDocumentProblems(
        roleNames,
        skillNames,
        skillDocument('Run `( (fyr pr feedback publish <plan> --json) )`.'),
      ),
    ).toEqual([
      'names the flag "--json" for "fyr pr feedback publish", which the command does not take',
    ]);
  });

  test.each([
    ["printf '%s\\n' 'Example (fyr pr stats)'"],
    ['echo "Run (fyr launch; fyr pr stats)"'],
  ])('reads no fyr command in quoted text: `%s`', (use) => {
    expect(
      findSkillDocumentProblems(roleNames, skillNames, skillDocument(`Run \`${use}\`.`)),
    ).toEqual([]);
  });

  test('reads the fyr command after a double-quoted text with an escaped quote', () => {
    expect(
      findSkillDocumentProblems(
        roleNames,
        skillNames,
        skillDocument('Run `echo "a \\" b" && fyr pr stats`.'),
      ),
    ).toEqual(['names the fyr command "pr stats", which does not exist']);
  });

  test('rejects an unknown fyr pr subcommand after extra spaces', () => {
    expect(
      findSkillDocumentProblems(roleNames, skillNames, skillDocument('Run `fyr  pr  stats`.')),
    ).toEqual(['names the fyr command "pr stats", which does not exist']);
  });

  test('rejects fyr pr without a subcommand', () => {
    expect(
      findSkillDocumentProblems(roleNames, skillNames, skillDocument('Run `fyr pr`.')),
    ).toEqual(['names the fyr command "pr", which does not exist']);
  });

  test('names only the first word of an unknown command that has no subcommands', () => {
    expect(
      findSkillDocumentProblems(roleNames, skillNames, skillDocument('Run `fyr launch status`.')),
    ).toEqual(['names the fyr command "launch", which does not exist']);
  });

  test('rejects a fyr command that does not exist', () => {
    expect(
      findSkillDocumentProblems(roleNames, skillNames, skillDocument('Run `fyr launch`.')),
    ).toEqual(['names the fyr command "launch", which does not exist']);
  });

  test('accepts the flags that a fyr command takes', () => {
    expect(
      findSkillDocumentProblems(
        roleNames,
        skillNames,
        skillDocument('Run `fyr pr wait 30 --until green --timeout 10`.'),
      ),
    ).toEqual([]);
  });

  test('rejects a flag that a fyr command does not take', () => {
    expect(
      findSkillDocumentProblems(
        roleNames,
        skillNames,
        skillDocument('Run `fyr pr stack --onyl 12`.'),
      ),
    ).toEqual(['names the flag "--onyl" for "fyr pr stack", which the command does not take']);
  });

  test('rejects a flag that only another fyr command takes', () => {
    expect(
      findSkillDocumentProblems(
        roleNames,
        skillNames,
        skillDocument('Run `fyr pr status --json`.'),
      ),
    ).toEqual(['names the flag "--json" for "fyr pr status", which the command does not take']);
  });

  test('rejects a flag with a value that a fyr command does not take', () => {
    expect(
      findSkillDocumentProblems(
        roleNames,
        skillNames,
        skillDocument('Run `fyr pr wait 30 --untill=green`.'),
      ),
    ).toEqual([
      'names the flag "--untill=green" for "fyr pr wait", which the command does not take',
    ]);
  });

  test('rejects a flag that the fyr program does not take', () => {
    expect(
      findSkillDocumentProblems(roleNames, skillNames, skillDocument('Run `fyr --bogus`.')),
    ).toEqual(['names the flag "--bogus" for "fyr", which the command does not take']);
  });

  test('reads each line of a code block as its own fyr command', () => {
    expect(
      findSkillDocumentProblems(
        roleNames,
        skillNames,
        skillDocument('```\nfyr pr stack --only 12\nfyr pr wait 30 --until green\n```'),
      ),
    ).toEqual([]);
  });

  test('rejects a flag in a code block with a language tag', () => {
    expect(
      findSkillDocumentProblems(
        roleNames,
        skillNames,
        skillDocument('```bash\nfyr pr stack --only 12\nfyr pr wait 30 --onyl\n```'),
      ),
    ).toEqual(['names the flag "--onyl" for "fyr pr wait", which the command does not take']);
  });

  test('rejects an optional flag that a fyr command does not take', () => {
    expect(
      findSkillDocumentProblems(
        roleNames,
        skillNames,
        skillDocument('Run `fyr pr wait [<pr>] [--untill green]`.'),
      ),
    ).toEqual(['names the flag "--untill" for "fyr pr wait", which the command does not take']);
  });

  test('ignores a flag after a shell operator in a fyr command', () => {
    expect(
      findSkillDocumentProblems(
        roleNames,
        skillNames,
        skillDocument('Run `fyr pr feedback 30 --json | jq --raw-output`.'),
      ),
    ).toEqual([]);
  });

  test('rejects a flag after a spaced alternative in square brackets', () => {
    expect(
      findSkillDocumentProblems(
        roleNames,
        skillNames,
        skillDocument('Run `fyr install [--dry-run | --chekc]`.'),
      ),
    ).toEqual(['names the flag "--chekc" for "fyr install", which the command does not take']);
  });

  test('rejects a short flag that a fyr command does not take', () => {
    expect(
      findSkillDocumentProblems(roleNames, skillNames, skillDocument('Run `fyr pr stack -h`.')),
    ).toEqual(['names the flag "-h" for "fyr pr stack", which the command does not take']);
  });

  test('rejects a flag of a fyr command in a padded code span', () => {
    expect(
      findSkillDocumentProblems(
        roleNames,
        skillNames,
        skillDocument('Run ` fyr pr stack --onyl 12 `.'),
      ),
    ).toEqual(['names the flag "--onyl" for "fyr pr stack", which the command does not take']);
  });

  test('rejects a fyr command name followed by punctuation', () => {
    expect(
      findSkillDocumentProblems(roleNames, skillNames, skillDocument('Run `fyr pr status.json`.')),
    ).toEqual(['names the fyr command "pr status.json", which does not exist']);
  });

  test('rejects a flag of a second fyr command in one code span', () => {
    expect(
      findSkillDocumentProblems(
        roleNames,
        skillNames,
        skillDocument('Run `fyr pr feedback 30 --json && fyr pr wait 30 --untill green`.'),
      ),
    ).toEqual(['names the flag "--untill" for "fyr pr wait", which the command does not take']);
  });

  test('accepts an argument with a double dash inside it', () => {
    expect(
      findSkillDocumentProblems(
        roleNames,
        skillNames,
        skillDocument('Run `fyr pr rebased main feature/release--candidate main rebased`.'),
      ),
    ).toEqual([]);
  });

  test('ignores a flag of a command piped from fyr with no space', () => {
    expect(
      findSkillDocumentProblems(
        roleNames,
        skillNames,
        skillDocument('Run `fyr pr feedback 30 --json|jq --raw-output`.'),
      ),
    ).toEqual([]);
  });

  test.each(['fyr --help', 'fyr install --help'])('accepts `%s`', (use) => {
    expect(
      findSkillDocumentProblems(roleNames, skillNames, skillDocument(`Run \`${use}\`.`)),
    ).toEqual([]);
  });

  test('rejects a flag after a placeholder in a fyr command', () => {
    expect(
      findSkillDocumentProblems(
        roleNames,
        skillNames,
        skillDocument('Run `fyr pr feedback <pr> --jsn`.'),
      ),
    ).toEqual(['names the flag "--jsn" for "fyr pr feedback", which the command does not take']);
  });

  test('rejects a fyr command name with a hyphen in it', () => {
    expect(
      findSkillDocumentProblems(roleNames, skillNames, skillDocument('Run `fyr pr status-all`.')),
    ).toEqual(['names the fyr command "pr status-all", which does not exist']);
  });

  test('rejects a flag of a fyr command before a shell operator', () => {
    expect(
      findSkillDocumentProblems(
        roleNames,
        skillNames,
        skillDocument('Run `fyr pr stack --onyl 12 && echo done`.'),
      ),
    ).toEqual(['names the flag "--onyl" for "fyr pr stack", which the command does not take']);
  });

  test('rejects a link to a missing file', () => {
    expect(
      findSkillDocumentProblems(roleNames, skillNames, skillDocument('See [it](missing.md).')),
    ).toEqual(['links to missing.md, which does not exist']);
  });

  test('rejects a skill over the line budget', () => {
    const body = 'Line.\n'.repeat(maximumSkillLines);

    expect(findSkillDocumentProblems(roleNames, skillNames, skillDocument(body))).toEqual([
      `has ${maximumSkillLines + 11} lines; keep a skill under ${maximumSkillLines}`,
    ]);
  });

  test('holds a file next to a skill to every rule but the budget and frontmatter', () => {
    const document = skillDocument('Line.\n'.repeat(maximumSkillLines), {
      text: 'Ask with AskUserQuestion.',
      kind: 'other',
    });

    expect(findSkillDocumentProblems(roleNames, skillNames, document)).toEqual([
      'names the harness tool AskUserQuestion; name the action instead',
    ]);
  });
});

describe('brief headers', () => {
  test('accepts a size with a known role', () => {
    expect(
      findSkillDocumentProblems(roleNames, skillNames, brief('`size: L, role: review-finder`')),
    ).toEqual([]);
  });

  test('accepts a size without a role', () => {
    expect(findSkillDocumentProblems(roleNames, skillNames, brief('`size: S`'))).toEqual([]);
  });

  test('accepts a brief with both council roles', () => {
    const document = brief('`size: L, role: huddle-member-claude, huddle-member-openai`');

    expect(findSkillDocumentProblems(roleNames, skillNames, document)).toEqual([]);
  });

  test('rejects an unlisted role after a listed role', () => {
    const document = brief('`size: L, role: huddle-member-claude, huddle-member-other`');

    expect(findSkillDocumentProblems(roleNames, skillNames, document)).toEqual([
      'names the role "huddle-member-other", which rules/models.md does not list',
    ]);
  });

  test('rejects an unlisted role before a listed role', () => {
    const document = brief('`size: L, role: huddle-member-other, huddle-member-claude`');

    expect(findSkillDocumentProblems(roleNames, skillNames, document)).toEqual([
      'names the role "huddle-member-other", which rules/models.md does not list',
    ]);
  });

  test('rejects a brief without a size header', () => {
    expect(
      findSkillDocumentProblems(roleNames, skillNames, brief('`role: review-finder`')),
    ).toEqual([
      'needs a header line `size: S`, `size: M` or `size: L`, optionally followed by `, role: <name>` with a comma and space between role names',
    ]);
  });

  test('rejects a role the models rule does not list', () => {
    expect(
      findSkillDocumentProblems(roleNames, skillNames, brief('`size: M, role: review-judge`')),
    ).toEqual(['names the role "review-judge", which rules/models.md does not list']);
  });

  test('skips a blank line that holds only spaces before the header', () => {
    expect(findSkillDocumentProblems(roleNames, skillNames, brief('  \n`size: S`'))).toEqual([]);
  });

  test('reads the header only from the first line after the title', () => {
    const document = brief('`role: review-finder`\n\n```markdown\n`size: S`\n```');

    expect(findSkillDocumentProblems(roleNames, skillNames, document)).toEqual([
      'needs a header line `size: S`, `size: M` or `size: L`, optionally followed by `, role: <name>` with a comma and space between role names',
    ]);
  });
});

describe('readRoleNames', () => {
  test('reads the role keys from the table and skips size rows', () => {
    const text = [
      '## Table',
      '',
      '| Key | Model |',
      '| --- | --- |',
      '| `review-finder`  | Sol |',
      '| `review-checker` | Opus |',
      '| size `L` | Sol |',
      '| Effort | `high` |',
      '',
      '## Examples',
      '',
      '| `review-judge` | Sol |',
    ].join('\n');

    expect(readRoleNames(text)).toEqual(new Set(['review-finder', 'review-checker']));
  });

  test('rejects a models rule whose table lists no role', () => {
    const text = '## Models\n\n| `review-finder` | Sol |\n';

    expect(() => readRoleNames(text)).toThrow(
      'rules/models.md needs a `## Table` section whose first column holds each role name in a code span',
    );
  });
});

test('readSkillDocuments tells a skill file, a brief and another file apart', () => {
  const pathsAndKinds = readSkillDocuments(skillsDirectory).map(
    (document) => [document.path, document.kind] as const,
  );

  const kinds = new Map(pathsAndKinds);

  expect([
    kinds.get(join(skillsDirectory, 'review', 'SKILL.md')),
    kinds.get(join(skillsDirectory, 'review', 'briefs', 'finder.md')),
    kinds.get(join(skillsDirectory, 'review', 'templates', 'report.md')),
  ]).toEqual(['skill', 'brief', 'other']);
});

test('readSkillDocuments treats a file in a folder under briefs as a brief', () => {
  const skills = makeTemporaryFolder('fyr-skills-');
  const nestedBriefs = join(skills, 'example', 'briefs', 'nested');

  mkdirSync(nestedBriefs, { recursive: true });
  writeFileSync(join(nestedBriefs, 'helper.md'), '# Helper brief\n');

  const kinds = readSkillDocuments(skills).map((document) => document.kind);

  expect(kinds).toEqual(['brief']);
});

test('every skill in the repository follows the skill rules', () => {
  const repositoryRoles = readRoleNames(readFileSync(modelsRulePath, 'utf8'));

  const documents = readSkillDocuments(skillsDirectory);
  const skillFiles = documents.filter((document) => document.kind === 'skill');

  const repositorySkills = new Set(skillFiles.map((document) => document.skillName));

  const problems = documents.flatMap((document) =>
    findSkillDocumentProblems(repositoryRoles, repositorySkills, document).map(
      (problem) => `${document.path}: ${problem}`,
    ),
  );

  expect(problems).toEqual([]);
});
