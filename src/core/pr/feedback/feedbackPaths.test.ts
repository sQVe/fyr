import { describe, expect, test } from 'vitest';

import { findGuardedKind } from './feedbackPaths.ts';

describe('findGuardedKind', () => {
  test.each([
    ['.github/workflows/ci.yml', 'a workflow'],
    ['.github/actions/setup/action.yml', 'a workflow'],
    ['.github/dependabot.yml', 'a workflow'],
    ['pnpm-lock.yaml', 'a lockfile'],
    ['package-lock.json', 'a lockfile'],
    ['npm-shrinkwrap.json', 'a lockfile'],
    ['Cargo.lock', 'a lockfile'],
    ['crates/core/Cargo.lock', 'a lockfile'],
    ['bun.lockb', 'a lockfile'],
    ['go.sum', 'a lockfile'],
    ['package.json', 'a dependency manifest'],
    ['packages/web/package.json', 'a dependency manifest'],
    ['pnpm-workspace.yaml', 'a dependency manifest'],
    ['Cargo.toml', 'a dependency manifest'],
    ['go.mod', 'a dependency manifest'],
    ['pyproject.toml', 'a dependency manifest'],
    ['requirements.txt', 'a dependency manifest'],
    ['requirements-dev.txt', 'a dependency manifest'],
    ['mise.toml', 'a dependency manifest'],
    ['.npmrc', 'a dependency manifest'],
    ['renovate.json', 'a dependency manifest'],
    ['scripts/syncGlobalRules.ts', 'a check script or its config'],
    ['packages/web/scripts/build.sh', 'a check script or its config'],
    ['.husky/pre-commit', 'a check script or its config'],
    ['.vite-hooks/pre-commit', 'a check script or its config'],
    ['Makefile', 'a check script or its config'],
    ['justfile', 'a check script or its config'],
    ['lefthook.yml', 'a check script or its config'],
    ['.pre-commit-config.yaml', 'a check script or its config'],
    ['vite.config.ts', 'a check script or its config'],
    ['stryker.vitest.config.ts', 'a check script or its config'],
    ['packages/web/eslint.config.js', 'a check script or its config'],
    ['tsconfig.json', 'a check script or its config'],
    ['tsconfig.build.json', 'a check script or its config'],
    ['knip.json', 'a check script or its config'],
    ['stomme.toml', 'a check script or its config'],
    ['biome.json', 'a check script or its config'],
    ['.eslintrc', 'a check script or its config'],
    ['.oxlintrc.json', 'a check script or its config'],
    ['.golangci.yml', 'a check script or its config'],
    ['clippy.toml', 'a check script or its config'],
    ['rustfmt.toml', 'a check script or its config'],
  ])('guards %s as %s', (path, kind) => {
    expect(findGuardedKind(path)).toBe(kind);
  });

  test('guards additional ecosystem lockfiles, manifests and tool versions', () => {
    const paths = {
      'gradle.lockfile': 'a lockfile',
      'packages.lock.json': 'a lockfile',
      'Package.resolved': 'a lockfile',
      Pipfile: 'a dependency manifest',
      'setup.py': 'a dependency manifest',
      'setup.cfg': 'a dependency manifest',
      'settings.gradle': 'a dependency manifest',
      'settings.gradle.kts': 'a dependency manifest',
      'gradle/libs.versions.toml': 'a dependency manifest',
      'apps/web/gradle/libs.versions.toml': 'a dependency manifest',
      'Directory.Packages.props': 'a dependency manifest',
      'deno.json': 'a dependency manifest',
      'deno.jsonc': 'a dependency manifest',
      'app/service.csproj': 'a dependency manifest',
      'shared/library.fsproj': 'a dependency manifest',
      '.node-version': 'a dependency manifest',
      '.python-version': 'a dependency manifest',
    };

    const kinds = Object.keys(paths).map((path) => [path, findGuardedKind(path)]);

    expect(Object.fromEntries(kinds)).toEqual(paths);
  });

  test('guards workflow, dependency and check files by their paths', () => {
    const paths = {
      '.gitlab-ci.yml': 'a workflow',
      '.circleci/config.yml': 'a workflow',
      'go.work.sum': 'a lockfile',
      'Package.swift': 'a dependency manifest',
      'go.work': 'a dependency manifest',
      Podfile: 'a dependency manifest',
      Brewfile: 'a dependency manifest',
      GNUmakefile: 'a check script or its config',
      makefile: 'a check script or its config',
      'pytest.ini': 'a check script or its config',
      'tox.ini': 'a check script or its config',
      'ruff.toml': 'a check script or its config',
      '.flake8': 'a check script or its config',
      '.prettierignore': 'a check script or its config',
    };

    const kinds = Object.keys(paths).map((path) => [path, findGuardedKind(path)]);

    expect(Object.fromEntries(kinds)).toEqual(paths);
  });

  test('guards other CI definitions as workflows', () => {
    const paths = [
      '.travis.yml',
      'azure-pipelines.yml',
      'Jenkinsfile',
      '.buildkite/pipeline.yml',
      '.drone.yml',
      'appveyor.yml',
      'cloudbuild.yaml',
      'action.yml',
      'action.yaml',
      '.circleci/continue.yml',
      'actions/setup/action.yml',
      'ci/Jenkinsfile',
    ];

    expect(paths.map(findGuardedKind)).toEqual(paths.map(() => 'a workflow'));
  });

  test('guards tool versions and check configs with other extensions', () => {
    const paths = {
      'global.json': 'a dependency manifest',
      'rust-toolchain.toml': 'a dependency manifest',
      'rust-toolchain': 'a dependency manifest',
      '.ruby-version': 'a dependency manifest',
      'nuget.config': 'a dependency manifest',
      'NuGet.Config': 'a dependency manifest',
      'gradle/wrapper/gradle-wrapper.properties': 'a dependency manifest',
      '.golangci.yaml': 'a check script or its config',
      '.golangci.toml': 'a check script or its config',
      'biome.jsonc': 'a check script or its config',
      'lefthook.yaml': 'a check script or its config',
      '.ruff.toml': 'a check script or its config',
      '.golangci.json': 'a check script or its config',
      'lefthook.toml': 'a check script or its config',
      'lefthook.json': 'a check script or its config',
      '.lefthook.yml': 'a check script or its config',
      '.biome.json': 'a check script or its config',
    };

    const kinds = Object.keys(paths).map((path) => [path, findGuardedKind(path)]);

    expect(Object.fromEntries(kinds)).toEqual(paths);
  });

  test('guards config names with multiple suffix segments', () => {
    const paths = [
      'webpack.config.dev.js',
      'jest.config.base.js',
      'eslint.config.d.ts',
      'tsconfig.app.build.json',
      'tsconfig-web.json',
    ];

    expect(paths.map(findGuardedKind)).toEqual(paths.map(() => 'a check script or its config'));
  });

  test.each([
    'src/cli.ts',
    'src/core/pr/lock.ts',
    'docs/github/workflows.md',
    'src/.github',
    'docs/package.json.md',
    'src/packageJson.ts',
    'src/lockfile.ts',
    'src/config.ts',
    'src/app.configuration.ts',
    'docs/scripts.md',
    'docs/scripts',
    '.github',
    'src/scriptsRunner/run.ts',
    'README.md',
    'requirements.md',
    'src/tsconfig.ts',
    'src/rc.ts',
    'notes.txt',
    'vendor-gradle/libs.versions.toml',
    'app/service.csproj.bak',
  ])('lets %s pass', (path) => {
    expect(findGuardedKind(path)).toBeUndefined();
  });
});
