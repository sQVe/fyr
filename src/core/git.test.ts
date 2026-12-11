import { spawnSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import * as NodeServices from '@effect/platform-node/NodeServices';
import { it } from '@effect/vitest';
import { Effect, Exit, FileSystem, Result } from 'effect';
import type { PlatformError, Scope } from 'effect';
import { describe, expect, test } from 'vitest';

import { withGit } from '../../tests/gitService.ts';
import { makeRebase } from '../../tests/rebaseRepository.ts';
import { makeTemporaryFolder } from '../../tests/temporaryFolders.ts';
import {
  findStateFolder,
  Git,
  GitCommandError,
  ignoreReplacements,
  isAncestor,
  isBranchName,
  readCurrentBranch,
  runGitProcess,
  runGitWith,
} from './git.ts';
import type { RunGit } from './git.ts';
import { CommandFailureError } from './process.ts';

const makeGitThatEndsBySignal = Effect.fn('makeGitThatEndsBySignal')(function* (): Effect.fn.Return<
  string,
  PlatformError.PlatformError,
  FileSystem.FileSystem | Scope.Scope
> {
  const fileSystem = yield* FileSystem.FileSystem;
  const folder = yield* fileSystem.makeTempDirectoryScoped();
  const executable = join(folder, 'git');

  yield* fileSystem.writeFileString(executable, '#!/bin/sh\necho stopped >&2\nkill -TERM "$$"\n');
  yield* fileSystem.chmod(executable, 0o700);

  return folder;
});

describe('readCurrentBranch', () => {
  it.effect('reads the branch that is checked out', () =>
    Effect.gen(function* () {
      const calls: string[][] = [];

      const branch = yield* readCurrentBranch.pipe(
        withGit((gitArguments) => {
          calls.push(gitArguments);

          return gitArguments[0] === 'rev-parse' ? 'false\n' : 'feat/pr-stack\n';
        }),
      );

      expect(calls).toEqual([
        ['rev-parse', '--is-bare-repository'],
        ['branch', '--show-current'],
      ]);

      expect(branch).toBe('feat/pr-stack');
    }),
  );

  it.effect('keeps trailing whitespace that is part of the branch name', () =>
    Effect.gen(function* () {
      expect(yield* readCurrentBranch.pipe(withGit(() => 'topic\u00A0\n'))).toBe('topic\u00A0');
      expect(yield* readCurrentBranch.pipe(withGit(() => 'topic'))).toBe('topic');
    }),
  );

  it.effect('reads a bare repository as no branch, whatever its HEAD names', () =>
    Effect.gen(function* () {
      const branch = yield* readCurrentBranch.pipe(
        withGit((gitArguments) => (gitArguments[0] === 'rev-parse' ? 'true\n' : 'topic\n')),
      );

      expect(branch).toBeUndefined();
    }),
  );

  it.effect('reads a detached head as no branch', () =>
    Effect.gen(function* () {
      expect(yield* readCurrentBranch.pipe(withGit(() => '\n'))).toBeUndefined();
    }),
  );
});

describe('runGitProcess', () => {
  test('runs git and returns its output', () => {
    expect(runGitProcess(['--version'])).toMatch(/^git version /u);
  });

  it.effect('throws a plain error when a signal ends git', () =>
    Effect.gen(function* () {
      const folder = yield* makeGitThatEndsBySignal();

      expect(() => runGitProcess(['--version'], { PATH: folder })).toThrow(
        expect.objectContaining({ name: 'Error', message: 'stopped' }),
      );
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );
});

describe('Git', () => {
  test('fails with GitCommandError when Node denies starting git', () => {
    const reportFailure = [
      'const { Effect } = await import(process.argv[1]);',
      'const { Git } = await import(process.argv[2]);',
      'const run = Effect.flatMap(Git, (git) => git.run(["--version"]));',
      'const failure = await Effect.runPromise(Effect.flip(run).pipe(Effect.provide(Git.layer)));',
      'process.stdout.write(failure._tag);',
    ].join('\n');

    const effectModule = import.meta.resolve('effect');
    const gitModule = import.meta.resolve('./git.ts');

    const nodeArguments = [
      '--permission',
      '--allow-fs-read=*',
      '--input-type=module',
      '--eval',
      reportFailure,
      effectModule,
      gitModule,
    ];

    const result = spawnSync(process.execPath, nodeArguments, {
      encoding: 'utf8',
      env: { ...process.env, NODE_OPTIONS: '' },
    });

    expect({ status: result.status, stdout: result.stdout }).toEqual({
      status: 0,
      stdout: 'GitCommandError',
    });
  });

  it.effect('runs git and returns its output', () =>
    Effect.gen(function* () {
      const git = yield* Git;
      const output = yield* git.run(['--version']);

      expect(output).toMatch(/^git version /u);
    }).pipe(Effect.provide(Git.layer)),
  );

  it.effect('fails with the message and the exit status of git', () =>
    Effect.gen(function* () {
      const folder = makeTemporaryFolder('fyr-git-');
      const git = yield* Git;
      const failure = yield* Effect.flip(git.run(['rev-parse', '--git-dir'], { GIT_DIR: folder }));

      expect({
        namesTheRepository: failure.message.includes('not a git repository'),
        exitStatus: failure.exitStatus,
      }).toEqual({ namesTheRepository: true, exitStatus: 128 });
    }).pipe(Effect.provide(Git.layer)),
  );

  it.effect('names the exit status when git prints no message', () =>
    Effect.gen(function* () {
      const git = yield* Git;
      const failure = yield* Effect.flip(git.run(['config', '--file', '/dev/null', 'fyr.none']));

      expect(failure).toEqual(
        new GitCommandError({
          message: 'git exited with status 1',
          exitStatus: 1,
          isToolMissing: false,
        }),
      );
    }).pipe(Effect.provide(Git.layer)),
  );

  it.effect('fails with no exit status when git cannot start', () =>
    Effect.gen(function* () {
      const git = yield* Git;
      const failure = yield* Effect.flip(git.run(['--version'], { PATH: '/nonexistent' }));

      expect({
        saysItCouldNotStart: failure.message.startsWith('git could not start: '),
        exitStatus: failure.exitStatus,
        isToolMissing: failure.isToolMissing,
      }).toEqual({ saysItCouldNotStart: true, exitStatus: null, isToolMissing: true });
    }).pipe(Effect.provide(Git.layer)),
  );

  it.effect('fails with no exit status when a signal ends git', () =>
    Effect.gen(function* () {
      const folder = yield* makeGitThatEndsBySignal();
      const git = yield* Git;
      const failure = yield* Effect.flip(git.run(['--version'], { PATH: folder }));

      expect(failure).toEqual(
        new GitCommandError({ message: 'stopped', exitStatus: null, isToolMissing: false }),
      );
    }).pipe(Effect.scoped, Effect.provide([Git.layer, NodeServices.layer])),
  );

  it.effect('keeps a thrown bug in the defect channel', () =>
    Effect.gen(function* () {
      const bug = new Error('cannot read the Git environment');

      const environment = {
        get GIT_DIR(): string {
          throw bug;
        },
      };

      const git = yield* Git;
      const exit = yield* Effect.exit(git.run(['--version'], environment));

      expect(Exit.findDefect(exit)).toEqual(Result.succeed(bug));
    }).pipe(Effect.provide(Git.layer)),
  );

  it.effect('keeps invalid spawn arguments in the defect channel', () =>
    Effect.gen(function* () {
      const git = yield* Git;
      const exit = yield* Effect.exit(git.run(['invalid\u0000argument']));
      const defect = Result.getOrThrow(Exit.findDefect(exit));

      expect(defect).toMatchObject({ code: 'ERR_INVALID_ARG_VALUE' });
    }).pipe(Effect.provide(Git.layer)),
  );
});

describe('findStateFolder', () => {
  it.effect('names a folder under fyr in the git folder that all worktrees share', () =>
    Effect.gen(function* () {
      const calls: (readonly string[])[] = [];

      const git = Git.of({
        run: (gitArguments) => {
          calls.push(gitArguments);

          return Effect.succeed('/tmp/odd\nname/.git\n');
        },
      });

      const folder = yield* findStateFolder('grants').pipe(Effect.provideService(Git, git));

      expect(calls).toEqual([['rev-parse', '--path-format=absolute', '--git-common-dir']]);
      expect(folder).toBe('/tmp/odd\nname/.git/fyr/grants');
    }),
  );
});

describe('ignoreReplacements', () => {
  it.effect('reads the original history when the repository has a graft', () =>
    Effect.gen(function* () {
      const { repository, oldHead, newBase } = makeRebase();
      const gitFolder = join(repository.folder, '.git');

      const runGit: RunGit = (gitArguments, environment) =>
        runGitProcess([`--git-dir=${gitFolder}`, ...gitArguments], environment);

      mkdirSync(join(gitFolder, 'info'), { recursive: true });
      writeFileSync(join(gitFolder, 'info/grafts'), `${newBase} ${oldHead}\n`);

      const grafted = yield* isAncestor(oldHead, newBase).pipe(withGit(runGit));

      const original = yield* isAncestor(oldHead, newBase).pipe(
        ignoreReplacements,
        withGit(runGit),
      );

      expect([grafted, original]).toEqual([true, false]);
    }),
  );
});

const failWith =
  (status: number): RunGit =>
  () => {
    throw new CommandFailureError('git failed', status);
  };

describe('isBranchName', () => {
  it.effect.each<[string, string, RunGit, boolean]>([
    ['a name that git prints as given', 'feat/read', () => 'feat/read\n', true],
    ['a name that git refuses', 'two words', failWith(128), false],
    ['a name that git expands', '@{-1}', () => 'feat/read\n', false],
  ])('answers for %s', ([_name, branch, runGit, expected]) =>
    Effect.gen(function* () {
      expect(yield* isBranchName(branch).pipe(withGit(runGit))).toBe(expected);
    }),
  );

  it.effect('passes on a failure of git that is no answer', () =>
    Effect.gen(function* () {
      const failure = yield* isBranchName('feat/read').pipe(withGit(failWith(129)), Effect.flip);

      expect(failure.exitStatus).toBe(129);
    }),
  );
});

describe('runGitWith', () => {
  it.effect('maps CommandFailureError and missing-command throws to GitCommandError', () =>
    Effect.gen(function* () {
      const runFailing = runGitWith(() => {
        throw new CommandFailureError('fatal: bad revision', 128);
      });

      const exitFailure = yield* Effect.flip(runFailing(['rev-parse', 'bad']));
      const runMissing = runGitWith(runGitProcess);

      const missingFailure = yield* Effect.flip(
        runMissing(['--version'], { PATH: '/nonexistent' }),
      );

      expect(exitFailure).toEqual(
        new GitCommandError({
          message: 'fatal: bad revision',
          exitStatus: 128,
          isToolMissing: false,
        }),
      );

      expect({
        saysItCouldNotStart: missingFailure.message.startsWith('git could not start: '),
        exitStatus: missingFailure.exitStatus,
        isToolMissing: missingFailure.isToolMissing,
      }).toEqual({ saysItCouldNotStart: true, exitStatus: null, isToolMissing: true });
    }),
  );

  it.effect('keeps unexpected throws in the defect channel', () =>
    Effect.gen(function* () {
      const bug = new Error('this command must not run git');

      const runBug = runGitWith(() => {
        throw bug;
      });

      const exit = yield* Effect.exit(runBug(['status']));

      expect(Exit.findDefect(exit)).toEqual(Result.succeed(bug));
    }),
  );

  it.effect('maps a signal-ended runGitProcess call to GitCommandError like Git.layer', () =>
    Effect.gen(function* () {
      const folder = yield* makeGitThatEndsBySignal();
      const runSignal = runGitWith(runGitProcess);
      const failure = yield* Effect.flip(runSignal(['--version'], { PATH: folder }));

      expect(failure).toEqual(
        new GitCommandError({ message: 'stopped', exitStatus: null, isToolMissing: false }),
      );
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );
});
