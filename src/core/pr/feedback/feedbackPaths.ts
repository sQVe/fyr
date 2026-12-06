// The kinds of file that change what a check runs or what code a build pulls in. A validated plan
// may not push a commit that touches one, so such a change always reaches the owner's preview.
type GuardedKind =
  | 'a workflow'
  | 'a lockfile'
  | 'a dependency manifest'
  | 'a check script or its config';

const lockfileNames: ReadonlySet<string> = new Set([
  'Package.resolved',
  'go.sum',
  'gradle.lockfile',
  'npm-shrinkwrap.json',
  'packages.lock.json',
]);

const lockfilePattern = /(?:\.lockb?|-lock\.json|-lock\.yaml)$/u;

const manifestNames: ReadonlySet<string> = new Set([
  '.node-version',
  '.npmrc',
  '.python-version',
  '.tool-versions',
  'Cargo.toml',
  'Directory.Packages.props',
  'Gemfile',
  'Pipfile',
  'build.gradle',
  'build.gradle.kts',
  'composer.json',
  'deno.json',
  'deno.jsonc',
  'go.mod',
  'mise.toml',
  'package.json',
  'pnpm-workspace.yaml',
  'pom.xml',
  'pyproject.toml',
  'renovate.json',
  'settings.gradle',
  'settings.gradle.kts',
  'setup.cfg',
  'setup.py',
]);

const manifestNamePattern = /(?:^requirements[^/]*\.txt|\.[cf]sproj)$/u;

const gradleCatalogPattern = /(?:^|\/)gradle\/libs\.versions\.toml$/u;

const checkFolders: ReadonlySet<string> = new Set(['scripts', '.husky', '.vite-hooks']);

const checkNames: ReadonlySet<string> = new Set([
  '.golangci.yml',
  '.pre-commit-config.yaml',
  'Makefile',
  'biome.json',
  'clippy.toml',
  'deny.toml',
  'justfile',
  'knip.json',
  'lefthook.yml',
  'rustfmt.toml',
  'stomme.toml',
]);

// A config file by its name: `vite.config.ts`, `tsconfig.build.json`, `.eslintrc` or
// `.oxlintrc.json`.
const checkConfigPattern = /(?:\.config\.[\s\S]+|^tsconfig[\s\S]*\.json|^\.[^.]+rc(?:\.[^.]+)?)$/u;

// Says what kind of guarded file a path of the repository names, if any.
export const findGuardedKind = (path: string): GuardedKind | undefined => {
  const folders = path.split('/').slice(0, -1);
  const name = path.slice(path.lastIndexOf('/') + 1);

  if (folders[0] === '.github') {
    return 'a workflow';
  }

  if (lockfileNames.has(name) || lockfilePattern.test(name)) {
    return 'a lockfile';
  }

  const isManifestName = manifestNames.has(name) || manifestNamePattern.test(name);

  if (isManifestName || gradleCatalogPattern.test(path)) {
    return 'a dependency manifest';
  }

  const isInCheckFolder = folders.some((folder) => checkFolders.has(folder));
  const isCheckConfig = checkNames.has(name) || checkConfigPattern.test(name);

  return isInCheckFolder || isCheckConfig ? 'a check script or its config' : undefined;
};
