import { readFileSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';

// T3 Code uses one custom instruction string for both commit messages and PRs, and its PR writer
// cannot run checks or capture media.
const t3Preamble = `Commit messages: use Conventional Commits. Choose the narrowest accurate type, add a scope only when the diff makes it obvious, and start the description with a lowercase word.

Pull requests: follow the PR writing rules below, with these changes:
- The rules below replace the rule to use "## Summary" and "## Testing" headings.
- You cannot run checks or capture media. Take proof only from checks that the thread shows ran on the head commit. Put every other check under "Not verified".
- Leave out the Artifacts section.
- Take ticket IDs from the branch name, the commits and the thread.`;

export const buildT3WritingInstructions = (prWritingRules: string): string => {
  return `${t3Preamble}\n\n${prWritingRules.trim()}`;
};

const isRecord = (value: unknown): value is Record<string, unknown> => {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
};

export const applyT3WritingStyle = (
  settings: Record<string, unknown>,
  instructions: string,
): Record<string, unknown> => {
  const current = settings['sourceControlWritingStyle'];

  const followChangeRequestTemplates =
    isRecord(current) && typeof current['followChangeRequestTemplates'] === 'boolean'
      ? current['followChangeRequestTemplates']
      : true;

  return {
    ...settings,
    sourceControlWritingStyle: {
      mode: 'custom',
      customInstructions: instructions,
      followChangeRequestTemplates,
    },
  };
};

export const findT3SettingsPath = (t3Home: string = join(homedir(), '.t3')): string => {
  return join(t3Home, 'userdata', 'settings.json');
};

const prWritingRulesPath = new URL('../skills/pr/templates/writing.md', import.meta.url);

export const syncT3WritingStyle = (settingsPath: string): void => {
  const settings: unknown = JSON.parse(readFileSync(settingsPath, 'utf8'));

  if (!isRecord(settings)) {
    throw new Error(`${settingsPath} does not hold a JSON object`);
  }

  const instructions = buildT3WritingInstructions(readFileSync(prWritingRulesPath, 'utf8'));
  const updated = applyT3WritingStyle(settings, instructions);

  // Write in place, so a symlinked settings file stays a symlink. T3 Code reloads the file on change.
  writeFileSync(settingsPath, `${JSON.stringify(updated, null, 2)}\n`);
};
