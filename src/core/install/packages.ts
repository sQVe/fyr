import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

import { Schema } from 'effect';

const manifestSchema = Schema.Struct({
  dependencies: Schema.optionalKey(Schema.Record(Schema.String, Schema.String)),
});

const installedManifestSchema = Schema.Struct({ version: Schema.String });

const decodeManifest = Schema.decodeUnknownSync(Schema.fromJsonString(manifestSchema));

const decodeInstalledManifest = Schema.decodeUnknownSync(
  Schema.fromJsonString(installedManifestSchema),
);

const readInstalledVersion = (source: string, name: string): string | undefined => {
  const manifestPath = join(source, 'node_modules', name, 'package.json');

  if (!existsSync(manifestPath)) {
    return undefined;
  }

  return decodeInstalledManifest(readFileSync(manifestPath, 'utf8')).version;
};

// The runtime packages that `package.json` pins in `source` and that `pnpm install` has not
// installed there at that version. A pin is an exact version, so a range never matches.
export const listPackageProblems = (source: string): string[] => {
  const manifest = decodeManifest(readFileSync(join(source, 'package.json'), 'utf8'));
  const pins = Object.entries(manifest.dependencies ?? {});

  return pins.flatMap(([name, pin]) => {
    const installed = readInstalledVersion(source, name);

    if (installed === undefined) {
      return [`the package '${name}' is not installed`];
    }

    return installed === pin ? [] : [`the package '${name}' is ${installed}, not ${pin}`];
  });
};
