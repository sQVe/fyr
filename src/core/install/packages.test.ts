import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import { expect, test } from 'vitest';

import { makeTemporaryFolder } from '../../../tests/temporaryFolders.ts';
import { runInstallFailure } from './fixtures/scenario.ts';
import { listPackageProblems } from './packages.ts';
import { InstallError } from './plan.ts';

test.each(['package.json', 'node_modules/example/package.json'])(
  'rejects invalid UTF-8 in %s',
  async (file) => {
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

    const failure = await runInstallFailure(listPackageProblems(source));

    expect(failure).toEqual(new InstallError({ message: `${path} is not valid UTF-8` }));
  },
);
