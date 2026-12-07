import { readFileSync, realpathSync, renameSync, statSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';

// T3 Code uses one custom instruction string for both commit messages and PRs, and its PR writer
// cannot run checks or capture media.
const t3Preamble = `Commit messages: use Conventional Commits. Choose the narrowest accurate type, add a scope only when the diff makes it obvious, and start the description with a lowercase word.

Pull requests: follow the PR writing rules below, with these changes:
- Use a repository PR template only when one is supplied. Otherwise use the shape in the rules below, not "## Summary" and "## Testing" headings.
- You cannot run checks or capture media. Take proof only from checks that the thread shows ran on the head commit. Leave out every check the thread does not show, because the PR shows CI checks itself.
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

// Matches T3 Code's lenient settings parser: it drops comments and trailing commas, and leaves a
// comma right after an opener for JSON.parse to reject.
const parseLenientJson = (text: string): unknown => {
  const withoutComments = text.replace(
    /("(?:[^"\\]|\\.)*")|\/\/[^\r\n]*|\/\*[\s\S]*?\*\//g,
    (match, stringLiteral: string | undefined) => (stringLiteral === undefined ? ' ' : match),
  );

  const withoutTrailingCommas = withoutComments.replace(
    /("(?:[^"\\]|\\.)*")|([[{]\s*,)|,(\s*[}\]])/g,
    (
      match,
      stringLiteral: string | undefined,
      leadingComma: string | undefined,
      bracket: string | undefined,
    ) => (stringLiteral !== undefined || leadingComma !== undefined ? match : (bracket ?? '')),
  );

  return JSON.parse(withoutTrailingCommas);
};

const readSettings = (settingsPath: string): unknown => {
  let text: string;

  try {
    text = readFileSync(settingsPath, 'utf8');
  } catch (error) {
    if (error instanceof Error && 'code' in error && error.code === 'ENOENT') {
      throw new Error(
        `${settingsPath} does not exist. Start T3 Code once so it creates the file, or pass its home folder.`,
        { cause: error },
      );
    }

    const reason = error instanceof Error ? error.message : String(error);

    throw new Error(`${settingsPath} cannot be read: ${reason}`, { cause: error });
  }

  try {
    return parseLenientJson(text);
  } catch (error) {
    throw new Error(`${settingsPath} does not hold valid JSON`, { cause: error });
  }
};

export const syncT3WritingStyle = (settingsPath: string): void => {
  const settings = readSettings(settingsPath);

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
