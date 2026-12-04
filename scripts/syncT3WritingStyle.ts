import { findT3SettingsPath, syncT3WritingStyle } from './t3WritingStyle.ts';

// Pass a T3 Code home folder when T3 does not use ~/.t3.
const settingsPath = findT3SettingsPath(process.argv[2]);

syncT3WritingStyle(settingsPath);
process.stdout.write(`Wrote the PR writing rules to ${settingsPath}.\n`);
