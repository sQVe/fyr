// The kinds of file that change what a check runs or what code a build pulls in. A validated plan
// may not push a commit that touches one, so such a change always reaches the owner's preview.
type GuardedKind =
  | 'a workflow'
  | 'a lockfile'
  | 'a dependency manifest'
  | 'a check script or its config';

const workflowFolders: ReadonlySet<string> = new Set(['.github', '.circleci', '.buildkite']);

const workflowNames: ReadonlySet<string> = new Set([
  '.drone.yml',
  '.gitlab-ci.yml',
  '.travis.yml',
  'Jenkinsfile',
  'action.yaml',
  'action.yml',
  'appveyor.yml',
  'azure-pipelines.yaml',
  'azure-pipelines.yml',
  'cloudbuild.yaml',
  'cloudbuild.yml',
]);

const lockfileNames: ReadonlySet<string> = new Set([
  'Package.resolved',
  'go.sum',
  'go.work.sum',
  'gradle.lockfile',
  'npm-shrinkwrap.json',
  'packages.lock.json',
]);

const lockfilePattern = /(?:\.lockb?|-lock\.json|-lock\.yaml)$/u;

const manifestNames: ReadonlySet<string> = new Set([
  '.node-version',
  '.npmrc',
  '.python-version',
  '.ruby-version',
  '.tool-versions',
  'Brewfile',
  'Cargo.toml',
  'Directory.Packages.props',
  'Gemfile',
  'Package.swift',
  'Pipfile',
  'Podfile',
  'build.gradle',
  'build.gradle.kts',
  'composer.json',
  'deno.json',
  'deno.jsonc',
  'global.json',
  'go.mod',
  'go.work',
  'mise.toml',
  'package.json',
  'pnpm-workspace.yaml',
  'pom.xml',
  'pyproject.toml',
  'renovate.json',
  'rust-toolchain',
  'rust-toolchain.toml',
  'settings.gradle',
  'settings.gradle.kts',
  'setup.cfg',
  'setup.py',
]);

const manifestNamePattern = /(?:^requirements[^/]*\.txt|\.[cf]sproj|^nuget\.config)$/iu;

const gradlePattern =
  /(?:^|\/)gradle\/(?:libs\.versions\.toml|wrapper\/gradle-wrapper\.properties)$/u;

const checkFolders: ReadonlySet<string> = new Set(['scripts', '.husky', '.vite-hooks']);

const checkNames: ReadonlySet<string> = new Set([
  '.flake8',
  '.pre-commit-config.yaml',
  '.prettierignore',
  '.ruff.toml',
  'GNUmakefile',
  'Makefile',
  'clippy.toml',
  'deny.toml',
  'justfile',
  'knip.json',
  'makefile',
  'pytest.ini',
  'ruff.toml',
  'rustfmt.toml',
  'stomme.toml',
  'tox.ini',
]);

const checkToolConfigPattern = /^\.?(?:biome|golangci|lefthook)\.(?:jsonc?|toml|ya?ml)$/u;

// A config file by its name: `vite.config.ts`, `tsconfig.build.json`, `.eslintrc` or
// `.oxlintrc.json`.
const checkConfigPattern = /(?:\.config\.[\s\S]+|^tsconfig[\s\S]*\.json|^\.[^.]+rc(?:\.[^.]+)?)$/u;

const isWorkflow = (folders: string[], name: string): boolean => {
  const topFolder = folders[0];
  const isWorkflowFolder = topFolder !== undefined && workflowFolders.has(topFolder);

  return isWorkflowFolder || workflowNames.has(name);
};

const isCheckFile = (folders: string[], name: string): boolean => {
  const isInCheckFolder = folders.some((folder) => checkFolders.has(folder));
  const isCheckConfig = checkToolConfigPattern.test(name) || checkConfigPattern.test(name);

  return isInCheckFolder || checkNames.has(name) || isCheckConfig;
};

// Says what kind of guarded file a path of the repository names, if any.
export const findGuardedKind = (path: string): GuardedKind | undefined => {
  const folders = path.split('/').slice(0, -1);
  const name = path.slice(path.lastIndexOf('/') + 1);

  if (isWorkflow(folders, name)) {
    return 'a workflow';
  }

  if (lockfileNames.has(name) || lockfilePattern.test(name)) {
    return 'a lockfile';
  }

  const isManifestName = manifestNames.has(name) || manifestNamePattern.test(name);

  if (isManifestName || gradlePattern.test(path)) {
    return 'a dependency manifest';
  }

  return isCheckFile(folders, name) ? 'a check script or its config' : undefined;
};
