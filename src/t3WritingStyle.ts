import { readFileSync, realpathSync, renameSync, statSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';

// T3 Code uses one custom instruction string for both commit messages and PRs, and its PR writer
// cannot run checks or capture media.
const t3Preamble = `Commit messages: use Conventional Commits. Choose the narrowest accurate type, add a scope only when the diff makes it obvious, and start the description with a lowercase word.

Pull requests: follow the PR writing rules below, with these changes:
- Use a repository PR template only when one is supplied. Otherwise use the shape in the rules below, not "## Summary" and "## Testing" headings.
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
      ...(isRecord(current) ? current : {}),
      mode: 'custom',
      customInstructions: instructions,
      followChangeRequestTemplates,
    },
  };
};

export const findT3SettingsPath = (t3Home: string = join(homedir(), '.t3')): string => {
  return join(t3Home, 'userdata', 'settings.json');
};

const permissionBits = 0o777;

const prWritingRulesPath = new URL('../skills/pr/templates/writing.md', import.meta.url);

export const syncT3WritingStyle = (settingsPath: string): void => {
  const settings: unknown = JSON.parse(readFileSync(settingsPath, 'utf8'));

  if (!isRecord(settings)) {
    throw new Error(`${settingsPath} does not hold a JSON object`);
  }

  const instructions = buildT3WritingInstructions(readFileSync(prWritingRulesPath, 'utf8'));
  const updated = applyT3WritingStyle(settings, instructions);

  // Replace the real file by a rename, so T3 Code never reads half-written JSON and a symlinked
  // settings file stays a symlink. A setting T3 saves between the read and the rename is lost, so
  // run the sync while T3 is idle.
  const targetPath = realpathSync(settingsPath);
  const temporaryPath = `${targetPath}.${process.pid}.tmp`;

  writeFileSync(temporaryPath, `${JSON.stringify(updated, null, 2)}\n`, {
    mode: statSync(targetPath).mode & permissionBits,
  });

  renameSync(temporaryPath, targetPath);
};
