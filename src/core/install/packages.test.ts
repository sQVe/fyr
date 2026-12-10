import { mkdirSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import * as NodeFileSystem from '@effect/platform-node/NodeFileSystem';
import { it } from '@effect/vitest';
import { Effect } from 'effect';
import { expect } from 'vitest';

import { makeTemporaryFolder } from '../../../tests/temporaryFolders.ts';
import { listPackageProblems } from './packages.ts';
import { InstallError } from './plan.ts';

it.effect.each(['package.json', 'node_modules/example/package.json'])(
  'rejects invalid UTF-8 in %s',
  (file) =>
    Effect.gen(function* () {
      const source = makeTemporaryFolder('fyr-install-');
      const manifest = '{"dependencies":{"example":"1.0.0"}}';
      const installedManifest = '{"version":"1.0.0"}';
      const installedFolder = join(source, 'node_modules/example');
      mkdirSync(installedFolder, { recursive: true });
      writeFileSync(join(source, 'package.json'), manifest);
      writeFileSync(join(installedFolder, 'package.json'), installedManifest);

      const path = join(source, file);
      const prefix = file === 'package.json' ? manifest : installedManifest;

      const bytes = Buffer.concat([
        Buffer.from(`${prefix.slice(0, -1)},"description":"`),
        Buffer.from([0xff]),
        Buffer.from('"}'),
      ]);

      writeFileSync(path, bytes);

      const failure = yield* Effect.flip(listPackageProblems(source));

      expect(failure).toEqual(new InstallError({ message: `${path} is not valid UTF-8` }));
    }).pipe(Effect.provide(NodeFileSystem.layer)),
);

it.effect('reports a dependency whose node_modules entry is a regular file as not installed', () =>
  Effect.gen(function* () {
    const source = makeTemporaryFolder('fyr-install-');
    mkdirSync(join(source, 'node_modules'), { recursive: true });

    writeFileSync(
      join(source, 'package.json'),
      JSON.stringify({ dependencies: { first: '1.0.0', second: '2.0.0' } }),
    );

    writeFileSync(join(source, 'node_modules/first'), 'not a folder\n');

    const problems = yield* listPackageProblems(source);

    expect(problems).toEqual([
      "the package 'first' is not installed",
      "the package 'second' is not installed",
    ]);
  }).pipe(Effect.provide(NodeFileSystem.layer)),
);

it.effect(
  'reports a dependency whose node_modules entry is a looping symlink as not installed',
  () =>
    Effect.gen(function* () {
      const source = makeTemporaryFolder('fyr-install-');
      mkdirSync(join(source, 'node_modules'), { recursive: true });

      writeFileSync(
        join(source, 'package.json'),
        JSON.stringify({ dependencies: { first: '1.0.0', second: '2.0.0' } }),
      );

      symlinkSync(join(source, 'node_modules/first'), join(source, 'node_modules/first'));

      const problems = yield* listPackageProblems(source);

      expect(problems).toEqual([
        "the package 'first' is not installed",
        "the package 'second' is not installed",
      ]);
    }).pipe(Effect.provide(NodeFileSystem.layer)),
);
