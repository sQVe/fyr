import { existsSync } from 'node:fs';
import { join } from 'node:path';

import { Schema } from 'effect';

import { readUtf8Text } from './utf8.ts';

const manifestSchema = Schema.Struct({
  dependencies: Schema.optionalKey(Schema.Record(Schema.String, Schema.String)),
});

const installedManifestSchema = Schema.Struct({ version: Schema.String });

const decodeManifest = Schema.decodeUnknownSync(Schema.fromJsonString(manifestSchema));

const decodeInstalledManifest = Schema.decodeUnknownSync(
  Schema.fromJsonString(installedManifestSchema),
);

const readManifestText = (path: string): string => {
  const text = readUtf8Text(path);

  if (text === undefined) {
    throw new Error(`${path} is not valid UTF-8`);
  }

  return text;
};

const readInstalledVersion = (source: string, name: string): string | undefined => {
  const manifestPath = join(source, 'node_modules', name, 'package.json');

  if (!existsSync(manifestPath)) {
    return undefined;
  }

  const manifest = decodeInstalledManifest(readManifestText(manifestPath));

  return manifest.version;
};

// The runtime packages that `package.json` pins in `source` and that `pnpm install` has not
// installed there at that version. A pin is an exact version, so a range never matches.
export const listPackageProblems = (source: string): string[] => {
  const manifestPath = join(source, 'package.json');
  const manifest = decodeManifest(readManifestText(manifestPath));
  const pins = Object.entries(manifest.dependencies ?? {});

  return pins.flatMap(([name, pin]) => {
    const installed = readInstalledVersion(source, name);

    if (installed === undefined) {
      return [`the package '${name}' is not installed`];
    }

    return installed === pin ? [] : [`the package '${name}' is ${installed}, not ${pin}`];
  });
};
