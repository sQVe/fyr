import {
  chmodSync,
  lstatSync,
  mkdtempSync,
  readFileSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { describe, expect, test } from 'vitest';

import {
  applyT3WritingStyle,
  buildT3WritingInstructions,
  findT3SettingsPath,
  syncT3WritingStyle,
} from './t3WritingStyle.ts';

describe('buildT3WritingInstructions', () => {
  test('puts the T3 changes before the PR writing rules', () => {
    const instructions = buildT3WritingInstructions('# PR writing rules\n\nBody.\n');

    expect(instructions).toMatch(/^Commit messages: /);

    expect(instructions).toMatch(/the commits and the thread\.\n\n# PR writing rules\n\nBody\.$/);
  });
});

describe('applyT3WritingStyle', () => {
  test('sets custom mode and keeps the other settings', () => {
    const settings = { pullRequestMergeMethod: 'squash' };

    expect(applyT3WritingStyle(settings, 'Rules.')).toEqual({
      pullRequestMergeMethod: 'squash',
      sourceControlWritingStyle: {
        mode: 'custom',
        customInstructions: 'Rules.',
        followChangeRequestTemplates: true,
      },
    });
  });

  test('keeps writing style fields it does not set', () => {
    const settings = { sourceControlWritingStyle: { mode: 'repo_conventions', future: 1 } };

    expect(applyT3WritingStyle(settings, 'Rules.')['sourceControlWritingStyle']).toEqual({
      mode: 'custom',
      customInstructions: 'Rules.',
      followChangeRequestTemplates: true,
      future: 1,
    });
  });

  test('keeps the choice to follow PR templates', () => {
    const settings = {
      sourceControlWritingStyle: {
        mode: 'conventional_commits',
        followChangeRequestTemplates: false,
      },
    };

    expect(applyT3WritingStyle(settings, 'Rules.')['sourceControlWritingStyle']).toEqual({
      mode: 'custom',
      customInstructions: 'Rules.',
      followChangeRequestTemplates: false,
    });
  });
});

describe('findT3SettingsPath', () => {
  test('uses the T3 Code home folder it gets', () => {
    expect(findT3SettingsPath('/t3')).toBe('/t3/userdata/settings.json');
  });
});

describe('syncT3WritingStyle', () => {
  test('writes the PR writing rules into the settings file', () => {
    const settingsPath = join(mkdtempSync(join(tmpdir(), 'fyr-t3-')), 'settings.json');
    writeFileSync(settingsPath, '{ "pullRequestMergeMethod": "squash" }\n');

    syncT3WritingStyle(settingsPath);

    const settings: unknown = JSON.parse(readFileSync(settingsPath, 'utf8'));

    expect(settings).toMatchObject({
      pullRequestMergeMethod: 'squash',
      sourceControlWritingStyle: { mode: 'custom' },
    });

    expect(JSON.stringify(settings)).toContain('# PR writing rules');
  });

  test('replaces the target of a symlink and keeps its permissions', () => {
    const directory = mkdtempSync(join(tmpdir(), 'fyr-t3-'));
    const targetPath = join(directory, 'real-settings.json');
    const settingsPath = join(directory, 'settings.json');
    writeFileSync(targetPath, '{}\n');
    chmodSync(targetPath, 0o600);
    symlinkSync(targetPath, settingsPath);

    syncT3WritingStyle(settingsPath);

    const permissions = statSync(targetPath).mode & 0o777;
    const isSymbolicLink = lstatSync(settingsPath).isSymbolicLink();

    expect(isSymbolicLink).toBe(true);
    expect(permissions).toBe(0o600);
    expect(readFileSync(targetPath, 'utf8')).toContain('# PR writing rules');
  });

  test('rejects a settings file that is not a JSON object', () => {
    const settingsPath = join(mkdtempSync(join(tmpdir(), 'fyr-t3-')), 'settings.json');
    writeFileSync(settingsPath, '[]\n');

    expect(() => {
      syncT3WritingStyle(settingsPath);
    }).toThrow('does not hold a JSON object');
  });
});
